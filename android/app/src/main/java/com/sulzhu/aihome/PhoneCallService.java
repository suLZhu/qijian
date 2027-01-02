package com.sulzhu.aihome;

import android.annotation.SuppressLint;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Color;
import android.graphics.PixelFormat;
import android.graphics.drawable.GradientDrawable;
import android.media.AudioAttributes;
import android.media.AudioDeviceInfo;
import android.media.AudioFocusRequest;
import android.media.AudioFormat;
import android.media.AudioManager;
import android.media.AudioRecord;
import android.media.MediaPlayer;
import android.media.MediaDataSource;
import android.media.MediaRecorder;
import android.media.audiofx.AcousticEchoCanceler;
import android.media.audiofx.NoiseSuppressor;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;
import android.provider.Settings;
import android.util.Base64;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.WindowManager;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;

import java.util.Locale;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/** User-started call. Native capture, output and timer; web app owns the existing assistant turn. */
public class PhoneCallService extends Service {
    private static final String RETURN = "com.sulzhu.aihome.CALL_RETURN";
    private static final String END = "com.sulzhu.aihome.CALL_END";
    private static final String CHANNEL = "qijian.live-call";
    private static final int NOTICE = 17203;
    private static final int MAX_REPLY_B64 = 8 * 1024 * 1024;
    private static final long MAX_CALL_MS = 3L * 60 * 60_000;
    private static PhoneCallService active;
    private static PhoneCallPlugin bridge;
    private static String bound;
    private static boolean appVisible;

    // All entry points are on the main thread. A session ID prevents late events across calls.
    static void bind(String key, PhoneCallPlugin plugin) {
        if (bound != null || active != null) throw new IllegalStateException();
        bound=key; bridge=plugin;
    }
    static void unbind(String key) { if (key.equals(bound)) { bound=null; bridge=null; } }
    static PhoneCallService match(String key) {return active!=null && key.equals(active.id) && !active.closed ? active : null;}
    static void hangup(String key) {
        PhoneCallService service=match(key);
        if (service!=null) service.end("ended","");
        else unbind(key); // A late service start cannot turn the microphone on.
    }
    static void setAppVisible(boolean visible) {
        appVisible=visible;
        if(active!=null) active.updateOverlay();
    }
    static void onReturnIntent(Intent intent) {
        if(intent!=null && RETURN.equals(intent.getAction()) && active!=null && active.id.equals(intent.getStringExtra("id")))
            active.emit("restore","");
    }

    private final Handler main=new Handler(Looper.getMainLooper());
    private final ExecutorService io=Executors.newSingleThreadExecutor();
    private final ExecutorService capture=Executors.newSingleThreadExecutor();
    private final AudioAttributes attrs=new AudioAttributes.Builder()
        .setUsage(AudioAttributes.USAGE_VOICE_COMMUNICATION).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build();
    private volatile boolean closed, muted, manual, waiting, playingAudio;
    private volatile int captureEpoch;
    private boolean capturing, preparing, routingOwned, focused;
    private volatile int turn;
    private int priorMode;
    private boolean priorSpeaker;
    private String id="", name="栖间助手";
    private int surface, ink, border;
    private long started=0;
    private AudioManager audio;
    private AudioFocusRequest focus;
    private MediaPlayer player;
    private PowerManager.WakeLock wake;
    private WindowManager wm;
    private LinearLayout bubble;
    private TextView timer;
    private Bitmap image;
    private int bubbleX, bubbleY;
    private boolean bubblePositioned;

    private final Runnable timeout=()->end("error","等待助手的通话回复超时。");
    private final Runnable startTimeout=()->end("error","麦克风没有及时启动，请重试通话。");
    private final Runnable maxCall=()->end("ended","通话已达到三小时上限。");
    private final AudioManager.OnAudioFocusChangeListener focusChange=change->{
        if (change==AudioManager.AUDIOFOCUS_LOSS || change==AudioManager.AUDIOFOCUS_LOSS_TRANSIENT)
            main.post(()->end("error","音频被系统通话或其他应用占用，栖间通话已结束。"));
    };

    @Override public IBinder onBind(Intent i) {return null;}
    @Override public int onStartCommand(Intent i,int flags,int startId) {
        if(i==null){stopSelf();return START_NOT_STICKY;}
        String key=i.getStringExtra("id");
        if(END.equals(i.getAction())){
            if(key!=null && key.equals(id)) end("ended","");
            else if(active!=this) stopSelf();
            return START_NOT_STICKY;
        }
        if(active==this)return START_NOT_STICKY;
        if(key==null || !key.equals(bound)){stopSelf();return START_NOT_STICKY;}
        id=key;active=this;
        String title=i.getStringExtra("name");
        if(title!=null&&!title.trim().isEmpty())name=title.substring(0,Math.min(title.length(),48));
        surface=parse(i.getStringExtra("surface"),0xfff7f3ec);
        ink=parse(i.getStringExtra("ink"),0xff46392e);
        border=parse(i.getStringExtra("line"),0xffd7cabb);
        try {
            NotificationManager notices=getSystemService(NotificationManager.class);
            if(Build.VERSION.SDK_INT>=26)notices.createNotificationChannel(new NotificationChannel(CHANNEL,"栖间通话",NotificationManager.IMPORTANCE_LOW));
            if(Build.VERSION.SDK_INT>=30)startForeground(NOTICE,notification(),ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE|ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK);
            else startForeground(NOTICE,notification());
            audio=getSystemService(AudioManager.class);
            priorMode=audio.getMode();priorSpeaker=audio.isSpeakerphoneOn();
            if(priorMode==AudioManager.MODE_IN_CALL){end("error","系统电话正在使用音频。");return START_NOT_STICKY;}
            audio.setMode(AudioManager.MODE_IN_COMMUNICATION);
            routingOwned=true;
            route(false);
            if (Build.VERSION.SDK_INT>=26) {
                focus=new AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)
                    .setAudioAttributes(attrs).setOnAudioFocusChangeListener(focusChange,main).build();
                focused=audio.requestAudioFocus(focus)==AudioManager.AUDIOFOCUS_REQUEST_GRANTED;
            } else focused=audio.requestAudioFocus(focusChange,AudioManager.STREAM_VOICE_CALL,AudioManager.AUDIOFOCUS_GAIN_TRANSIENT)==AudioManager.AUDIOFOCUS_REQUEST_GRANTED;
            if(!focused) {end("error","当前音频被占用，暂时无法通话。");return START_NOT_STICKY;}
            PowerManager pm=getSystemService(PowerManager.class);
            wake=pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK,"qijian:live-call");
            wake.acquire(MAX_CALL_MS);
            main.postDelayed(maxCall,MAX_CALL_MS);
            main.postDelayed(startTimeout,15_000);
            listen();
        } catch (RuntimeException e) {end("error","安卓未能打开通话音频，请检查麦克风权限后重试。");}
        return START_NOT_STICKY;
    }

    private static int parse(String color,int fallback){
        try {return Color.parseColor(color);} catch (RuntimeException ex){return fallback;}
    }
    private Intent returnIntent(){
        return new Intent(this,MainActivity.class).setAction(RETURN).putExtra("id",id)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK|Intent.FLAG_ACTIVITY_CLEAR_TOP|Intent.FLAG_ACTIVITY_SINGLE_TOP);
    }
    private Notification notification(){
        PendingIntent open=PendingIntent.getActivity(this,NOTICE,returnIntent(),PendingIntent.FLAG_UPDATE_CURRENT|PendingIntent.FLAG_IMMUTABLE);
        PendingIntent stop=PendingIntent.getService(this,NOTICE+1,new Intent(this,PhoneCallService.class)
            .setAction(END).putExtra("id",id),PendingIntent.FLAG_UPDATE_CURRENT|PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder n=Build.VERSION.SDK_INT>=26?new Notification.Builder(this,CHANNEL):new Notification.Builder(this);
        if(Build.VERSION.SDK_INT>=31)n.setForegroundServiceBehavior(Notification.FOREGROUND_SERVICE_IMMEDIATE);
        return n.setSmallIcon(android.R.drawable.stat_sys_phone_call)
            .setContentTitle("栖间 · 通话中").setContentText("点击返回通话")
            .setContentIntent(open).setCategory(Notification.CATEGORY_CALL).setVisibility(Notification.VISIBILITY_PRIVATE)
            .setOngoing(true).setShowWhen(started>0).setWhen(started>0?System.currentTimeMillis()-(SystemClock.elapsedRealtime()-started):0L)
            .setUsesChronometer(started>0).addAction(new Notification.Action.Builder(null,"挂断",stop).build()).build();
    }
    private void emit(String type,String value) {
        if(id.equals(bound) && bridge!=null) bridge.event(id,type,value,turn);
    }

    @SuppressWarnings("deprecation") boolean route(boolean enable) {
        if(audio==null || closed) return false;
        try {
            if(Build.VERSION.SDK_INT>=31){
                if(!enable) audio.clearCommunicationDevice(); // Android chooses earbud/headset or earpiece.
                else {
                    boolean routed=false;
                    for(AudioDeviceInfo dev:audio.getAvailableCommunicationDevices()) {
                        if(dev.getType()==AudioDeviceInfo.TYPE_BUILTIN_SPEAKER) {routed=audio.setCommunicationDevice(dev);break;}
                    }
                    if(!routed)return false;
                }
            }else audio.setSpeakerphoneOn(enable);
            return true;
        } catch(RuntimeException e){return false;}
    }

    void mute(boolean value) {
        if(value&&!muted)captureEpoch++;
        muted=value;
        if (!value) listen();
        else if(!waiting && !preparing && player==null)emit("muted","");
    }
    void finishTurn(){if(capturing && !muted && !waiting)manual=true;}
    void next(int token){
        if (waiting && !preparing && player==null && token==turn) {
            waiting=false;main.removeCallbacks(timeout);
            emit(muted?"muted":"listening","");
            listen();
        }
    }
    // Old reply callbacks carry the old token. Remove audio immediately and
    // abort the actual JS/model turn, not just its UI or volume.
    void interrupt(int token){
        if(closed||!waiting||token!=turn)return;
        waiting=false;preparing=false;
        main.removeCallbacks(timeout);
        releasePlayer();
        emit("interrupted","");
        emit(muted?"muted":"listening","");
        listen();
    }
    private void listen(){
        if(closed || capturing)return;
        if(muted){if(!waiting)emit("muted","");return;}
        manual=false;
        capturing=true;
        int epoch=captureEpoch;
        capture.execute(()->record(epoch));
    }
    private void submit(byte[] bytes,int epoch){
        if(closed||muted||epoch!=captureEpoch||waiting)return;
        waiting=true;turn++;
        main.removeCallbacks(timeout);main.postDelayed(timeout,300_000);
        emit("utterance",Base64.encodeToString(bytes,Base64.NO_WRAP));
    }
    @SuppressLint("MissingPermission") private void record(int epoch){
        AudioRecord mic=null;AcousticEchoCanceler echo=null;NoiseSuppressor noise=null;String failure=null;
        try{
            int min=AudioRecord.getMinBufferSize(CallAudioBuffer.RATE,AudioFormat.CHANNEL_IN_MONO,AudioFormat.ENCODING_PCM_16BIT);
            if(min<=0)throw new IllegalStateException();
            mic=new AudioRecord(MediaRecorder.AudioSource.VOICE_COMMUNICATION,CallAudioBuffer.RATE,AudioFormat.CHANNEL_IN_MONO,
                AudioFormat.ENCODING_PCM_16BIT,Math.max(min,3200));
            if(mic.getState()!=AudioRecord.STATE_INITIALIZED)throw new IllegalStateException();
            if(closed||muted||epoch!=captureEpoch)return;
            // Android may already apply these effects to VOICE_COMMUNICATION.
            // Failure to enable an optional effect must not kill the call.
            try{if(AcousticEchoCanceler.isAvailable()){echo=AcousticEchoCanceler.create(mic.getAudioSessionId());if(echo!=null)echo.setEnabled(true);}}catch(RuntimeException ignored){}
            try{if(NoiseSuppressor.isAvailable()){noise=NoiseSuppressor.create(mic.getAudioSessionId());if(noise!=null)noise.setEnabled(true);}}catch(RuntimeException ignored){}
            mic.startRecording();
            if(mic.getRecordingState()!=AudioRecord.RECORDSTATE_RECORDING)throw new IllegalStateException();
            main.post(()->{
                if(closed || muted || epoch!=captureEpoch)return;
                if(started==0){
                    main.removeCallbacks(startTimeout);
                    started=SystemClock.elapsedRealtime();
                    try{getSystemService(NotificationManager.class).notify(NOTICE,notification());}catch(RuntimeException ignored){}
                    emit("connected","");
                }
                if(!waiting)emit("listening","");
                updateOverlay();
            });
            CallAudioBuffer pcm=new CallAudioBuffer();
            short[] chunk=new short[320];
            boolean priorWaiting=waiting,bargeRequested=false,submitPending=false;
            int seenTurn=turn;
            while(!closed && !muted && epoch==captureEpoch){
                int n=mic.read(chunk,0,chunk.length);
                if(n<0)throw new IllegalStateException();
                if(n==0)continue;
                long now=SystemClock.elapsedRealtime();
                final boolean overReply=waiting;
                final int token=turn;
                if(overReply!=priorWaiting||token!=seenTurn){
                    // Preserve the interruption's pre-roll and first syllables
                    // when the main thread stops playback. Other transitions
                    // reset evidence so a finished turn cannot echo as a new one.
                    if(!(priorWaiting&&!overReply&&bargeRequested&&token==seenTurn))pcm.reset();
                    priorWaiting=overReply;seenTurn=token;bargeRequested=false;submitPending=false;
                }
                if(overReply){
                    pcm.appendOverReply(chunk,n,now,playingAudio);
                    if(!bargeRequested&&pcm.heardVoice()){
                        bargeRequested=true;main.post(()->{
                            if(!closed&&!muted&&epoch==captureEpoch)interrupt(token);
                        });
                    }
                    continue;
                }
                if(submitPending)continue;
                pcm.append(chunk,n,now);
                if(manual||pcm.ready(now)){
                    byte[] output=pcm.wav(manual,now);manual=false;pcm.reset();
                    if(output!=null){submitPending=true;main.post(()->submit(output,epoch));}
                }
            }
        }catch(RuntimeException e){failure="麦克风录音失败，请检查权限或是否被其他应用占用。";}
        finally {
            if(echo!=null)try{echo.release();}catch(RuntimeException ignored){}
            if(noise!=null)try{noise.release();}catch(RuntimeException ignored){}
            if(mic!=null){
                try{if(mic.getRecordingState()==AudioRecord.RECORDSTATE_RECORDING)mic.stop();}catch(RuntimeException ignored){}
                mic.release();
            }
            final String error=failure;
            main.post(()->{
                capturing=false;
                if(closed)return;
                if(muted){if(!waiting)emit("muted","");return;}
                if(epoch!=captureEpoch){listen();return;}
                if(error!=null){end("error",error);return;}
                listen();
            });
        }
    }
    void play(String data,int token,boolean stream){
        if(closed||!waiting||preparing||player!=null||token!=turn)return;
        if (data.isEmpty() || data.length()>MAX_REPLY_B64){end("error","助手已回复，但语音为空或太长。");return;}
        preparing=true;
        io.execute(()->{
            try{
                byte[] bytes=Base64.decode(data,Base64.NO_WRAP);
                main.post(()->{if(!closed&&waiting&&token==turn&&preparing&&player==null)playBytes(bytes,token,stream);});
            }catch(IllegalArgumentException error){
                main.post(()->{if(!closed&&waiting&&token==turn&&preparing)end("error","助手已回复，但音频无法读取。");});
            }
        });
    }
    private void playBytes(byte[] bytes,int token,boolean stream){
        main.removeCallbacks(timeout);
        main.postDelayed(timeout,180_000);
        try{
            player=new MediaPlayer();
            player.setAudioAttributes(attrs);
            // Keep generated voice in memory; a force stop cannot leave a temp audio file.
            player.setDataSource(new MediaDataSource(){
                @Override public int readAt(long position,byte[] buffer,int offset,int size){
                    if(position<0||position>=bytes.length)return -1;
                    int count=Math.min(bytes.length-(int)position,size);
                    System.arraycopy(bytes,(int)position,buffer,offset,count);
                    return count;
                }
                @Override public long getSize(){return bytes.length;}
                @Override public void close(){}
            });
            player.setOnPreparedListener(p->{
                if(closed||player!=p||!waiting||token!=turn)return;
                try{playingAudio=true;p.start();emit("playing","");}
                catch(RuntimeException e){end("error","助手已回复，但无法播放语音。");}
            });
            player.setOnErrorListener((p,w,e)->{
                if(!closed&&player==p&&waiting&&token==turn)end("error","助手已回复，但手机无法播放该音频。");
                return true;
            });
            player.setOnCompletionListener(p->{
                if(closed||player!=p||!waiting||token!=turn)return;
                releasePlayer();main.removeCallbacks(timeout);preparing=false;
                if(stream){main.postDelayed(timeout,300_000);emit("played","");}
                else next(token);
            });
            player.prepareAsync();
        }catch(Exception e){end("error","助手已回复，但无法播放语音。");}
    }
    private void releasePlayer(){
        playingAudio=false;
        MediaPlayer old=player;player=null;
        if(old!=null){try{old.release();}catch(RuntimeException ignored){}}
    }

    void avatar(String data){
        if(data.length()>130_000 || data.isEmpty())return;
        try{
            byte[] bytes=Base64.decode(data,Base64.NO_WRAP);
            BitmapFactory.Options opts=new BitmapFactory.Options();opts.inJustDecodeBounds=true;
            BitmapFactory.decodeByteArray(bytes,0,bytes.length,opts);
            if(opts.outWidth<1||opts.outHeight<1||opts.outWidth>192||opts.outHeight>192)return;
            image=BitmapFactory.decodeByteArray(bytes,0,bytes.length);
            if(bubble!=null){hideOverlay();updateOverlay();}
        }catch(RuntimeException ignored){}
    }
    private int dp(int n){return Math.round(n*getResources().getDisplayMetrics().density);}
    private GradientDrawable frame(int color,int radius,boolean stroke){
        GradientDrawable d=new GradientDrawable();
        d.setColor(color);d.setCornerRadius(dp(radius));
        if(stroke)d.setStroke(dp(1),border);
        return d;
    }
    private void updateOverlay(){
        if(closed||appVisible||started==0||!Settings.canDrawOverlays(this)||Build.VERSION.SDK_INT<26){hideOverlay();return;}
        if(bubble!=null)return;
        wm=getSystemService(WindowManager.class);
        LinearLayout card=new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);card.setGravity(Gravity.CENTER);
        card.setBackground(frame(surface,18,true));card.setElevation(dp(4));
        if(image!=null){
            ImageView face=new ImageView(this);face.setScaleType(ImageView.ScaleType.CENTER_CROP);
            face.setBackground(frame(border,12,false));face.setClipToOutline(true);face.setImageBitmap(image);
            card.addView(face,new LinearLayout.LayoutParams(dp(35),dp(35)));
        }else{
            TextView fallback=new TextView(this);fallback.setGravity(Gravity.CENTER);fallback.setTextColor(ink);
            fallback.setText(name.substring(0,name.offsetByCodePoints(0,1)));fallback.setTextSize(17);
            fallback.setBackground(frame(border,12,false));card.addView(fallback,new LinearLayout.LayoutParams(dp(35),dp(35)));
        }
        timer=new TextView(this);timer.setTextColor(ink);timer.setTextSize(13);timer.setGravity(Gravity.CENTER);
        LinearLayout.LayoutParams timeParams=new LinearLayout.LayoutParams(-1,dp(22));timeParams.topMargin=dp(4);
        card.addView(timer,timeParams);
        WindowManager.LayoutParams layout=new WindowManager.LayoutParams(dp(68),dp(78),
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE|WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL,PixelFormat.TRANSLUCENT);
        layout.gravity=Gravity.TOP|Gravity.LEFT;
        int width=getResources().getDisplayMetrics().widthPixels,height=getResources().getDisplayMetrics().heightPixels;
        layout.x=bubblePositioned?bubbleX:width-dp(80);
        layout.y=bubblePositioned?bubbleY:dp(112);
        card.setContentDescription("返回 "+name+" 的通话");card.setClickable(true);
        card.setOnClickListener(v->{try{startActivity(returnIntent());}catch(RuntimeException ignored){}});
        card.setOnTouchListener(new android.view.View.OnTouchListener(){
            float x,y;int startX,startY;boolean dragged;
            public boolean onTouch(android.view.View v,MotionEvent e){
                switch(e.getActionMasked()){
                    case MotionEvent.ACTION_DOWN:x=e.getRawX();y=e.getRawY();startX=layout.x;startY=layout.y;dragged=false;return true;
                    case MotionEvent.ACTION_MOVE:
                        int dx=(int)(e.getRawX()-x),dy=(int)(e.getRawY()-y);
                        if(dragged||Math.abs(dx)+Math.abs(dy)>dp(8)){
                            dragged=true;layout.x=Math.max(0,Math.min(width-dp(68),startX+dx));
                            layout.y=Math.max(dp(26),Math.min(height-dp(110),startY+dy));
                            bubbleX=layout.x;bubbleY=layout.y;bubblePositioned=true;
                            try{wm.updateViewLayout(card,layout);}catch(RuntimeException ignored){}
                        }
                        return true;
                    case MotionEvent.ACTION_UP:if(!dragged)v.performClick();return true;
                    case MotionEvent.ACTION_CANCEL:return true;
                    default:return false;
                }
            }
        });
        try{wm.addView(card,layout);bubble=card;tick.run();}catch(RuntimeException e){timer=null;}
    }
    private final Runnable tick=new Runnable(){
        public void run(){
            if(timer==null || closed)return;
            long secs=(SystemClock.elapsedRealtime()-started)/1000;
            timer.setText(String.format(Locale.ROOT,"%02d:%02d",secs/60,secs%60));
            main.postDelayed(this,1000);
        }
    };
    private void hideOverlay(){
        main.removeCallbacks(tick);
        if(wm!=null&&bubble!=null){try{wm.removeView(bubble);}catch(RuntimeException ignored){}}
        bubble=null;timer=null;
    }
    private void end(String type,String value){
        if(closed)return;
        dispose();
        emit(type,value);
        unbind(id);
        stopForeground(STOP_FOREGROUND_REMOVE);stopSelf();
    }
    private void dispose(){
        if(closed)return;
        closed=true;hideOverlay();main.removeCallbacksAndMessages(null);
        releasePlayer();capture.shutdown();io.shutdown();
        if(wake!=null&&wake.isHeld())wake.release();
        if(audio!=null){
            try{
                if(routingOwned){
                    if(Build.VERSION.SDK_INT>=31)audio.clearCommunicationDevice();
                    else audio.setSpeakerphoneOn(priorSpeaker);
                    if(audio.getMode()==AudioManager.MODE_IN_COMMUNICATION)audio.setMode(priorMode);
                }
                if(focused){
                    if(Build.VERSION.SDK_INT>=26)audio.abandonAudioFocusRequest(focus);
                    else audio.abandonAudioFocus(focusChange);
                }
            }catch(RuntimeException ignored){}
        }
    }
    @Override public void onTaskRemoved(Intent rootIntent){end("ended","");super.onTaskRemoved(rootIntent);}
    @Override public void onDestroy(){
        if(!closed){dispose();emit("ended","");unbind(id);}
        if(active==this)active=null;
        super.onDestroy();
    }
}
