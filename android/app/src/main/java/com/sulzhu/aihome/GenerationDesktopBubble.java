package com.sulzhu.aihome;

import android.app.KeyguardManager;
import android.content.Context;
import android.content.Intent;
import android.graphics.PixelFormat;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.PowerManager;
import android.os.Handler;
import android.os.Looper;
import android.text.InputFilter;
import android.text.InputType;
import android.view.inputmethod.InputMethodManager;
import android.widget.EditText;
import android.widget.Button;
import android.webkit.ValueCallback;
import java.lang.ref.WeakReference;
import org.json.JSONArray;
import org.json.JSONObject;
import android.provider.Settings;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewConfiguration;
import android.view.WindowManager;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

/** A lightweight desktop view into the same main-WebView conversation. */
final class GenerationDesktopBubble {
    private final Context context;
    private final WindowManager windows;
    private LinearLayout bubble;
    private TextView label;
    private ImageView icon;
    private View completedBadge;
    private Intent target;
    private static WeakReference<MainActivity> chatActivity = new WeakReference<>(null);
    static void bindChatActivity(MainActivity activity) { chatActivity = new WeakReference<>(activity); }
    private String owner = "", title = "", stageText = "", assistantId = "", conversationId = "", dismissedOwner = "";
    private boolean complete;
    private LinearLayout panel, messages;
    private ScrollView history;
    private TextView panelStage;
    private EditText composer;
    private Button sendButton;
    private AppLockPalette palette;
    private String lastRows = "", draft = "", sendNotice = "";
    private boolean submitting, openingFullChat;
    private final MiniChatStickers stickers = new MiniChatStickers();
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Runnable refresh = this::readConversation;
    private final Runnable onExpanded;
    private int x = -1, y = -1;

    GenerationDesktopBubble(Context context, Runnable onExpanded) {
        this.context = context;
        this.onExpanded = onExpanded;
        windows = context.getSystemService(WindowManager.class);
    }

    private int dp(float size) { return Math.round(size * context.getResources().getDisplayMetrics().density); }
    private boolean canShow() {
        if (Build.VERSION.SDK_INT < 26 || windows == null || !Settings.canDrawOverlays(context)) return false;
        KeyguardManager lock = context.getSystemService(KeyguardManager.class);
        PowerManager power = context.getSystemService(PowerManager.class);
        return (lock == null || !lock.isKeyguardLocked()) && (power == null || power.isInteractive());
    }

    boolean show(String owner, String title, String stage, Intent openConversation, String assistantId, String conversationId) {
        try {
            if (!canShow()) { hide(); return false; }
            if (assistantId == null || assistantId.isEmpty() || conversationId == null || conversationId.isEmpty()
                    || owner.equals(dismissedOwner)) return false;
            if (!this.assistantId.equals(assistantId) || !this.conversationId.equals(conversationId)) {closePanel();draft="";}
            this.assistantId = assistantId;
            this.conversationId = conversationId;
            this.owner = owner;
            this.title = title;
            stageText = stage;
            complete = false;
            target = openConversation;
            if (bubble == null) attach();
            if (bubble == null) return false;
            completedBadge.setVisibility(View.INVISIBLE);
            label.setVisibility(View.VISIBLE);
            label.setText(stage);
            icon.setImageResource(ThemeNotificationIcons.desktopBubble(context));
            bubble.setContentDescription("栖间" + stage + "，点击打开聊天小窗");
            renderPanel();
            return true;
        } catch (RuntimeException permissionRevokedOrWindowUnavailable) { hide(); return false; }
    }

    boolean complete() {
        try {
            if (bubble == null || !canShow()) { hide(); return false; }
            complete = true;
            stageText = "回复完成";
            label.setVisibility(View.INVISIBLE);
            completedBadge.setVisibility(View.VISIBLE);
            bubble.setContentDescription("栖间回复完成，点击打开聊天小窗");
            renderPanel();
            return true;
        } catch (RuntimeException permissionRevokedOrWindowUnavailable) { hide(); return false; }
    }

    private void attach() {
        LinearLayout card = new LinearLayout(context);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setGravity(Gravity.CENTER);
        card.setPadding(dp(4),dp(4),dp(4),dp(4));
        ImageView mark = new ImageView(context);
        mark.setScaleType(ImageView.ScaleType.FIT_CENTER);
        FrameLayout art = new FrameLayout(context);
        card.addView(art, new LinearLayout.LayoutParams(-1, dp(40)));
        art.addView(mark, new FrameLayout.LayoutParams(dp(40), dp(40), Gravity.CENTER));
        View check = new View(context) {
            final android.graphics.Paint paint = new android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG);
            @Override protected void onDraw(android.graphics.Canvas canvas) {
                float center = getWidth() / 2f;
                paint.setStyle(android.graphics.Paint.Style.FILL);
                paint.setColor(0xffffffff);
                canvas.drawCircle(center, center, center, paint);
                paint.setColor(0xff397663);
                canvas.drawCircle(center, center, center - dp(1.5f), paint);
                paint.setColor(0xffffffff);
                paint.setStrokeWidth(dp(1.5f));
                paint.setStrokeCap(android.graphics.Paint.Cap.ROUND);
                canvas.drawLine(center - dp(4), center, center - dp(1), center + dp(3), paint);
                canvas.drawLine(center - dp(1), center + dp(3), center + dp(4), center - dp(3), paint);
            }
        };
        check.setVisibility(View.INVISIBLE);
        art.addView(check, new FrameLayout.LayoutParams(dp(19), dp(19), Gravity.TOP | Gravity.END));
        TextView status = new TextView(context);
        status.setGravity(Gravity.CENTER);
        status.setTextSize(10);
        status.setTextColor(0xffffffff);
        status.setSingleLine();
        status.setEllipsize(android.text.TextUtils.TruncateAt.END);
        status.setPadding(dp(4),dp(2),dp(4),dp(2));
        GradientDrawable tag = new GradientDrawable();
        tag.setCornerRadius(dp(10));
        tag.setColor(0xcc252429);
        status.setBackground(tag);
        card.addView(status,new LinearLayout.LayoutParams(-1,-2));

        WindowManager.LayoutParams layout = new WindowManager.LayoutParams(dp(68), dp(68),
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL,
            PixelFormat.TRANSLUCENT);
        layout.gravity = Gravity.TOP | Gravity.LEFT;
        int width = context.getResources().getDisplayMetrics().widthPixels;
        int height = context.getResources().getDisplayMetrics().heightPixels;
        layout.x = bounded(x < 0 ? width - dp(78) : x, 0, width - layout.width);
        layout.y = bounded(y < 0 ? dp(188) : y, dp(28), height - layout.height - dp(28));
        card.setOnClickListener(view -> openPanel());
        int slop = ViewConfiguration.get(context).getScaledTouchSlop();
        card.setOnTouchListener(new View.OnTouchListener() {
            float firstX, firstY;
            int offsetX, offsetY;
            boolean dragged;
            @Override public boolean onTouch(View view, MotionEvent event) {
                switch (event.getActionMasked()) {
                    case MotionEvent.ACTION_DOWN:
                        firstX=event.getRawX();firstY=event.getRawY();
                        offsetX=layout.x;offsetY=layout.y;dragged=false;return true;
                    case MotionEvent.ACTION_MOVE:
                        int dx=Math.round(event.getRawX()-firstX),dy=Math.round(event.getRawY()-firstY);
                        if (dragged || Math.abs(dx)+Math.abs(dy)>slop) {
                            dragged=true;
                            layout.x=bounded(offsetX+dx,0,width-layout.width);
                            layout.y=bounded(offsetY+dy,dp(28),height-layout.height-dp(28));
                            x=layout.x;y=layout.y;
                            try { windows.updateViewLayout(view,layout); } catch (RuntimeException e) { hide(); }
                        }
                        return true;
                    case MotionEvent.ACTION_UP: if (!dragged) view.performClick(); return true;
                    case MotionEvent.ACTION_CANCEL: return true;
                    default: return false;
                }
            }
        });

        windows.addView(card,layout);
        bubble=card;
        label=status;
        icon=mark;
        completedBadge=check;
    }

    boolean isExpanded() { return panel != null; }

    private TextView text(String value, int size, int color) {
        TextView view = new TextView(context);
        view.setText(value);
        view.setTextSize(size);
        view.setTextColor(color);
        return view;
    }

    private Button button(String label, String description, Runnable action) {
        Button button = new Button(context, null, android.R.attr.borderlessButtonStyle);
        button.setText(label);
        button.setContentDescription(description);
        button.setTextSize(13);
        button.setAllCaps(false);
        button.setMinWidth(dp(44));
        button.setMinimumWidth(dp(44));
        button.setMinHeight(dp(44));
        button.setTextColor(AppLockPalette.readable(palette.text, palette.panel));
        button.setOnClickListener(v -> action.run());
        return button;
    }

    private void openPanel() {
        if (!canShow() || target == null || bubble == null || panel != null) return;
        palette = AppLockPalette.load(context);
        final LinearLayout card = new LinearLayout(context);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setFocusableInTouchMode(true); // Do not raise the keyboard just by opening the chat.
        card.setPadding(dp(12),dp(4),dp(12),dp(8));
        card.setBackground(palette.panelOutline(dp(22),dp(1),false));
        card.setOutlineProvider(android.view.ViewOutlineProvider.BACKGROUND);
        card.setClipToOutline(true);

        LinearLayout header = new LinearLayout(context);
        header.setGravity(Gravity.CENTER_VERTICAL);
        TextView heading = text(title,16,AppLockPalette.readable(palette.text,palette.panel));
        heading.setSingleLine();
        heading.setEllipsize(android.text.TextUtils.TruncateAt.END);
        header.addView(heading,new LinearLayout.LayoutParams(0,-2,1));
        header.addView(button("全屏","打开完整聊天",()->{
            if (!canShow() || target == null || panel != card || openingFullChat) return;
            Intent click = new Intent(target).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            openingFullChat = true;
            sendNotice = "正在打开原聊天";
            panelStage.setText(sendNotice);
            onExpanded.run();
            // Keep the overlay visible through the launch request. Android/ROMs
            // can reject a background activity start without throwing.
            try {
                context.startActivity(click);
                main.postDelayed(() -> {
                    if (panel == card && openingFullChat) fullChatLaunchFailed();
                }, 2500);
            } catch (RuntimeException unavailable) {
                fullChatLaunchFailed();
            }
        }));
        header.addView(button("﹣","最小化聊天窗",()->{if(!submitting){closePanel();onExpanded.run();}}));
        header.addView(button("×","关闭聊天窗",()->{
            dismissedOwner = owner;
            hide();
        }));
        card.addView(header);
        TextView status = text("正在读取会话",11,AppLockPalette.readable(palette.muted,palette.panel));
        status.setPadding(dp(1),0,0,dp(6));
        status.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        card.addView(status);
        ScrollView scroll = new ScrollView(context);
        scroll.setFillViewport(false);
        LinearLayout transcript = new LinearLayout(context);
        transcript.setOrientation(LinearLayout.VERTICAL);
        scroll.addView(transcript);
        card.addView(scroll, new LinearLayout.LayoutParams(-1,0,1));

        LinearLayout controls = new LinearLayout(context);
        controls.setGravity(Gravity.BOTTOM);
        EditText input = new EditText(context);
        input.setTextSize(14);
        input.setHint("输入消息");
        input.setMinLines(1);
        input.setMaxLines(3);
        input.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE
            | InputType.TYPE_TEXT_FLAG_CAP_SENTENCES);
        input.setFilters(new InputFilter[]{new InputFilter.LengthFilter(4000)});
        input.setText(draft);
        input.setTextColor(AppLockPalette.readable(palette.text,palette.panel));
        input.setHintTextColor(AppLockPalette.readable(palette.muted,palette.panel));
        input.setBackground(palette.panelOutline(dp(12),dp(1),false));
        input.setPadding(dp(10),dp(9),dp(10),dp(9));
        input.addTextChangedListener(new android.text.TextWatcher() {
            @Override public void beforeTextChanged(CharSequence s,int start,int count,int after){}
            @Override public void onTextChanged(CharSequence s,int start,int before,int count){sendNotice="";onExpanded.run();}
            @Override public void afterTextChanged(android.text.Editable s){}
        });
        controls.addView(input,new LinearLayout.LayoutParams(0,-2,1));
        Button send = button("发送","发送聊天消息",this::submit);
        send.setEnabled(false);
        controls.addView(send);
        card.addView(controls);

        int vw = context.getResources().getDisplayMetrics().widthPixels;
        int vh = context.getResources().getDisplayMetrics().heightPixels;
        WindowManager.LayoutParams params = new WindowManager.LayoutParams(
            Math.min(dp(362),Math.max(dp(1),vw-dp(28))),Math.min(dp(548),Math.max(dp(1),vh-dp(90))),
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL | WindowManager.LayoutParams.FLAG_SECURE,
            PixelFormat.TRANSLUCENT);
        params.gravity = Gravity.CENTER;
        params.softInputMode = WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_HIDDEN | WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE;
        try {
            windows.addView(card, params);
            panel=card;panelStage=status;history=scroll;messages=transcript;composer=input;sendButton=send;
            bubble.setVisibility(View.INVISIBLE);
            card.requestFocus();
            readConversation();
            onExpanded.run();
        } catch (RuntimeException unavailable) {
            closePanel();
        }
    }

    private void fullChatLaunchFailed() {
        openingFullChat = false;
        sendNotice = "没能打开全屏，仍可在这里聊天";
        if (panelStage != null) panelStage.setText(sendNotice);
    }

    private void request(String action, String input, ValueCallback<String> callback) {
        MainActivity activity = chatActivity.get();
        if (activity == null || !canShow()) callback.onReceiveValue(null);
        else activity.desktopMiniChat(action,assistantId,conversationId,input,callback);
    }

    private void readConversation() {
        final LinearLayout card = panel;
        if(card == null) return;
        if(!canShow()) {hide();return;}
        main.removeCallbacks(refresh);
        try {
            request("read","",value -> {
                if(panel!=card||!canShow())return;
                JSONObject snapshot=parse(value);
                if(!snapshot.optBoolean("ok")){
                    messages.removeAllViews();
                    lastRows="";
                    sendButton.setEnabled(false);
                    panelStage.setText("暂时无法在小窗查看，请打开原聊天");
                } else {
                    boolean busy=snapshot.optBoolean("busy");
                    sendButton.setEnabled(!busy&&!submitting);
                    panelStage.setText(sendNotice.isEmpty()?(busy?stageText:""):sendNotice);
                    renderHistory(snapshot.optJSONArray("rows"));
                }
                main.postDelayed(refresh, 900);
            });
        } catch (RuntimeException unavailable) {
            if(panel==card) panelStage.setText("暂时无法读取会话");
        }
    }

    private static JSONObject parse(String value) {
        try { return new JSONObject(value == null ? "" : value); }
        catch (Exception invalid) { return new JSONObject(); }
    }

    private void renderHistory(JSONArray rows) {
        String serialized=rows==null?"":rows.toString();
        if(serialized.equals(lastRows))return;
        boolean follow=lastRows.isEmpty()||messages.getBottom()-history.getScrollY()-history.getHeight()<dp(36);
        int scrollY=history.getScrollY();
        lastRows=serialized;
        messages.removeAllViews();
        for(int i=0;rows!=null&&i<Math.min(rows.length(),16);i++){
            JSONObject row=rows.optJSONObject(i);
            if(row==null)continue;
            boolean user="user".equals(row.optString("role"));
            int max=Math.max(dp(76),(int)(panel.getWidth()*.76f));
            int fill=user?androidx.core.graphics.ColorUtils.blendARGB(palette.surface,palette.accent,.14f):palette.surface;
            LinearLayout message = new LinearLayout(context);
            message.setOrientation(LinearLayout.VERTICAL);
            int ink = AppLockPalette.readable(palette.text,fill);
            String body = row.optString("text");
            message.setPadding(dp(10),dp(7),dp(10),dp(7));
            if (!body.isEmpty()) {
                TextView bubbleText = text(body,14,ink);
                bubbleText.setMaxWidth(max-dp(20));
                message.addView(bubbleText,new LinearLayout.LayoutParams(-2,-2));
            }
            GradientDrawable background=new GradientDrawable();
            background.setColor(fill);
            background.setCornerRadius(dp(12));
            background.setStroke(dp(1),palette.line);
            message.setBackground(background);
            LinearLayout.LayoutParams attrs=new LinearLayout.LayoutParams(-2,-2);
            attrs.gravity=user?Gravity.END:Gravity.START;
            attrs.bottomMargin=dp(6);
            messages.addView(message,attrs);
            JSONArray images = row.optJSONArray("stickers");
            for (int j=0;images!=null&&j<Math.min(images.length(),6);j++) {
                JSONObject image = images.optJSONObject(j);
                if (image == null) continue;
                String alt = image.optString("alt","表情");
                FrameLayout preview = new FrameLayout(context);
                TextView fallback = text(alt,11,ink);
                fallback.setGravity(Gravity.CENTER);
                preview.addView(fallback,new FrameLayout.LayoutParams(-1,-1));
                ImageView graphic = new ImageView(context);
                graphic.setScaleType(ImageView.ScaleType.FIT_CENTER);
                graphic.setContentDescription(alt);
                preview.addView(graphic,new FrameLayout.LayoutParams(-1,-1));
                LinearLayout.LayoutParams shape = new LinearLayout.LayoutParams(dp(76),dp(76));
                if (!body.isEmpty()||j>0) shape.topMargin=dp(4);
                message.addView(preview,shape);
                stickers.load(image.optString("src"), dp(128), graphic, fallback);
            }
        }
        ScrollView scroller=history;
        scroller.post(()->{if(history==scroller){if(follow)scroller.scrollTo(0,Math.max(0,scroller.getChildAt(0).getHeight()-scroller.getHeight()));else scroller.scrollTo(0,scrollY);}});
    }

    private void submit() {
        final LinearLayout card=panel;
        if(card==null||submitting||!canShow())return;
        String input=composer.getText().toString().trim();
        if(input.isEmpty())return;
        submitting=true;
        sendNotice="";
        sendButton.setEnabled(false);
        onExpanded.run();
        try {
            request("send",input,value->{
                if(panel!=card)return;
                submitting=false;
                JSONObject response=parse(value);
                if(response.optBoolean("ok")){
                    if(composer.getText().toString().trim().equals(input))composer.setText("");
                    panelStage.setText("正在发送");
                }else{
                    sendNotice=response.optBoolean("busy")?"对方正在回复，文字已保留":"未发送，文字已保留";
                    panelStage.setText(sendNotice);
                    sendButton.setEnabled(!response.optBoolean("busy"));
                }
            });
        }catch(RuntimeException unavailable){
            submitting=false;
            sendNotice="未发送，文字已保留";
            panelStage.setText(sendNotice);
            sendButton.setEnabled(true);
        }
    }

    private void renderPanel() {
        if (panelStage != null) panelStage.setText(stageText);
    }

    private void closePanel() {
        main.removeCallbacks(refresh);
        LinearLayout card=panel;
        EditText input=composer;
        panel=null;panelStage=null;history=null;messages=null;composer=null;sendButton=null;
        if(input!=null)draft=input.getText().toString();
        lastRows="";sendNotice="";submitting=false;openingFullChat=false;
        if (windows != null && card != null) {
            try {
                InputMethodManager ime=context.getSystemService(InputMethodManager.class);
                if(ime!=null&&input!=null)ime.hideSoftInputFromWindow(input.getWindowToken(),0);
                windows.removeViewImmediate(card);
            } catch (RuntimeException ignored) { }
        }
        if (bubble != null) bubble.setVisibility(View.VISIBLE);
    }

    private static int bounded(int value, int min, int max) { return Math.max(min, Math.min(Math.max(min,max),value)); }

    void hide() {
        closePanel();
        owner="";title="";stageText="";assistantId="";conversationId="";draft="";complete=false;
        LinearLayout card=bubble;
        bubble=null;label=null;icon=null;completedBadge=null;target=null;
        if (windows!=null&&card!=null) { try { windows.removeViewImmediate(card); } catch (RuntimeException ignored) { } }
    }
}
