package com.sulzhu.aihome;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.Color;
import android.graphics.PixelFormat;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.IBinder;
import android.provider.Settings;
import android.util.DisplayMetrics;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.WindowManager;
import android.widget.TextView;
import androidx.core.app.NotificationCompat;
import java.lang.ref.WeakReference;

/**
 * 保活档 2：常驻前台服务 + 常驻悬浮小窗，只把进程优先级抬高、
 * 让厂商少杀一点，JS 跟着活，工作流/追问/查岗到点真跑而不是
 * 只留一条通知等点开。
 *
 * 克制口径（顾惟拍板档 2，耗电不想就关）：
 * - specialUse 型，不用 dataSync（Android 15 起 dataSync 24 小时
 *   上限 6 小时、开机不许起；specialUse 无此上限、开机可起）。
 * - 不持 WakeLock、不轮询、不做任何周期工作；悬浮小窗静态一块，
 *   不动画不刷新，耗电只剩常驻本身。关入口两处：通知栏
 *   「关掉保活」与设置页开关，关了服务与小窗全停；小窗可单独关
 *   只留档 1。悬浮权限没给就只有档 1，状态明示，不反复弹窗。
 * - 通知栏常驻一条、低重要性可收起，文案大白话。
 * - START_NOT_STICKY：万一仍被系统/厂商杀掉，不靠粘性重启冒充
 *   复活（服务回来 WebView 不回来是假活）；状态如实报「被杀了」，
 *   现有「点开栖间他就醒」口径保留，打开栖间时按开关恢复。
 *   开机/更新后服务先于页面起来时 uiSeen=false，文案明说要打开
 *   一次栖间才真保活，不拿空壳服务冒充他们醒得来。
 */
public class KeepAliveService extends Service {
    static final String ACTION_STOP = "com.sulzhu.aihome.keepalive.STOP";
    private static final int ID = 74103;
    private static final String CHANNEL = "keep-alive";
    private static volatile boolean running = false;
    private static volatile long startedAt = 0L;
    private static volatile boolean uiSeen = false;
    private static volatile boolean overlayShowing = false;
    private static WeakReference<KeepAliveService> current = new WeakReference<>(null);

    private View overlayView;
    private WindowManager windowManager;

    static boolean isRunning() { return running; }
    static long startedAt() { return startedAt; }
    static boolean uiSeen() { return uiSeen; }
    static boolean overlayShowing() { return overlayShowing; }

    /** 页面真打开过（MainActivity onResume / 设置桥调用）：JS 活着的证据。 */
    static void markUiSeen() { uiSeen = true; }

    /** 真停：停服务、摘小窗并撤常驻通知。开关关/总开关关都走这里。 */
    static void stopNow(Context context) {
        KeepAliveService service = current.get();
        if (service != null) service.removeOverlay();
        try { context.stopService(new Intent(context, KeepAliveService.class)); }
        catch (RuntimeException ignored) { }
        NotificationManager nm = context.getSystemService(NotificationManager.class);
        if (nm != null) nm.cancel(ID);
        running = false;
        startedAt = 0L;
        overlayShowing = false;
    }

    /**
     * 已在跑时重挂：Android 14+ 常驻通知能被划掉、悬浮权限可能刚给
     * 或刚收回，重发一次 start 让 onStartCommand 把通知与小窗对齐。
     * 用普通 startService（服务已是前台）；后台被拦就放弃，服务本身
     * 还在跑，不记假错误，下次打开栖间再对齐。
     */
    static void reassert(Context context) {
        try { context.startService(new Intent(context, KeepAliveService.class)); }
        catch (RuntimeException ignored) { }
    }

    private Notification buildNotification() {
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm != null && nm.getNotificationChannel(CHANNEL) == null) {
            NotificationChannel channel = new NotificationChannel(
                CHANNEL, "保活", NotificationManager.IMPORTANCE_LOW);
            channel.setDescription("保活开着时常驻一条，让他们到点能醒来找你。可以收起。");
            channel.setShowBadge(false);
            nm.createNotificationChannel(channel);
        }
        Intent open = new Intent(this, MainActivity.class)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent tap = PendingIntent.getActivity(this, ID, open,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Intent stop = new Intent(this, KeepAliveService.class).setAction(ACTION_STOP);
        // 后台点「关掉保活」时普通 getService 可能被系统拦下投递不到，
        // 用 getForegroundService（API 26+）保证送达；代价是这条路径
        // 同样受前台服务时限约束，onStartCommand 里必须先
        // startForeground 再停（见 stopAfterPromoting）。
        PendingIntent stopTap = Build.VERSION.SDK_INT >= 26
            ? PendingIntent.getForegroundService(this, ID + 1, stop,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE)
            : PendingIntent.getService(this, ID + 1, stop,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        String text = uiSeen
            ? "他们到点能醒来找你。点开栖间，或在这里关掉。"
            : "保活服务起来了，打开一次栖间他们才真醒得来。或在这里关掉。";
        return new NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_aihome)
            .setContentTitle("栖间保活开着")
            .setContentText(text)
            .setContentIntent(tap)
            .addAction(0, "关掉保活", stopTap)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setShowWhen(false)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .build();
    }

    /** 升前台：Android 14+ 带 specialUse 型，带型被拒时退回无型
     *  （按清单声明的类型）再试一次；13 及以下无此型，无型即可。 */
    private void promoteToForeground() {
        Notification notification = buildNotification();
        if (Build.VERSION.SDK_INT >= 34) {
            try {
                startForeground(ID, notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
            } catch (RuntimeException typedRejected) {
                startForeground(ID, notification);
            }
        } else {
            startForeground(ID, notification);
        }
    }

    // ---- 悬浮小窗（档 2）：小、素、静态，可拖动记位置，点开进栖间 ----

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    /** 按当前闸门与权限对齐小窗：该挂没挂就挂，不该挂/没权限就摘。 */
    private void syncOverlay() {
        boolean want = KeepAliveStore.desired(this)
            && KeepAliveStore.overlayEnabled(this)
            && Settings.canDrawOverlays(this);
        if (!want) {
            removeOverlay();
            return;
        }
        if (overlayView != null && overlayView.isAttachedToWindow()) return;
        overlayView = null;
        overlayShowing = false;
        try {
            windowManager = (WindowManager) getSystemService(WINDOW_SERVICE);
            if (windowManager == null) return;
            TextView view = new TextView(this);
            view.setText("栖");
            view.setTextSize(15);
            view.setTextColor(Color.WHITE);
            view.setGravity(Gravity.CENTER);
            GradientDrawable bg = new GradientDrawable();
            bg.setShape(GradientDrawable.OVAL);
            bg.setColor(Color.argb(200, 74, 74, 74));
            view.setBackground(bg);
            view.setContentDescription("栖间保活小窗，点开进栖间，可拖动");
            int size = dp(44);
            int type = Build.VERSION.SDK_INT >= 26
                ? WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
                : WindowManager.LayoutParams.TYPE_PHONE;
            WindowManager.LayoutParams params = new WindowManager.LayoutParams(
                size, size, type,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
                    | WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL
                    | WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
                PixelFormat.TRANSLUCENT);
            params.gravity = Gravity.TOP | Gravity.START;
            DisplayMetrics metrics = getResources().getDisplayMetrics();
            int x = KeepAliveStore.overlayX(this);
            int y = KeepAliveStore.overlayY(this);
            // 没记过位置贴右缘中上；记过的位置夹回屏内（旋转/换屏不丢窗）。
            params.x = x >= 0 ? Math.min(x, Math.max(0, metrics.widthPixels - size))
                              : Math.max(0, metrics.widthPixels - size - dp(8));
            params.y = y >= 0 ? Math.min(y, Math.max(0, metrics.heightPixels - size))
                              : metrics.heightPixels / 3;
            view.setOnTouchListener(new View.OnTouchListener() {
                private int startX, startY;
                private float touchX, touchY;
                private boolean moved;
                @Override public boolean onTouch(View v, MotionEvent event) {
                    switch (event.getAction()) {
                        case MotionEvent.ACTION_DOWN:
                            startX = params.x;
                            startY = params.y;
                            touchX = event.getRawX();
                            touchY = event.getRawY();
                            moved = false;
                            return true;
                        case MotionEvent.ACTION_MOVE:
                            int dx = Math.round(event.getRawX() - touchX);
                            int dy = Math.round(event.getRawY() - touchY);
                            if (Math.abs(dx) > dp(6) || Math.abs(dy) > dp(6)) moved = true;
                            if (moved) {
                                DisplayMetrics m = getResources().getDisplayMetrics();
                                params.x = Math.max(0, Math.min(startX + dx,
                                    Math.max(0, m.widthPixels - params.width)));
                                params.y = Math.max(0, Math.min(startY + dy,
                                    Math.max(0, m.heightPixels - params.height)));
                                try { windowManager.updateViewLayout(view, params); }
                                catch (RuntimeException ignored) { }
                            }
                            return true;
                        case MotionEvent.ACTION_UP:
                            if (moved) {
                                KeepAliveStore.saveOverlayPosition(
                                    KeepAliveService.this, params.x, params.y);
                            } else {
                                Intent open = new Intent(KeepAliveService.this, MainActivity.class)
                                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK
                                        | Intent.FLAG_ACTIVITY_SINGLE_TOP);
                                try { startActivity(open); }
                                catch (RuntimeException ignored) { }
                            }
                            return true;
                        default:
                            return false;
                    }
                }
            });
            windowManager.addView(view, params);
            overlayView = view;
            overlayShowing = true;
        } catch (RuntimeException rejected) {
            // 权限中途被收回等：小窗挂不上就明示降档 1，不崩、不重试骚扰。
            overlayView = null;
            overlayShowing = false;
        }
    }

    private void removeOverlay() {
        if (overlayView != null && windowManager != null) {
            try { windowManager.removeView(overlayView); }
            catch (RuntimeException ignored) { }
        }
        overlayView = null;
        overlayShowing = false;
    }

    /**
     * 先升前台再停。经 startForegroundService 拉起的服务（正常启动、
     * 迟到启动、通知「关掉保活」的 getForegroundService 都是），
     * Android 12+ 要求时限内必须 startForeground，否则抛
     * ForegroundServiceDidNotStartInTimeException 直接崩 app——
     * 哪怕本意是立刻停，也得先升再 stopForeground+stopSelf。
     * 升前台本身抛错时已尽力尝试过，仍照常停，不把异常抛出去。
     */
    private int stopAfterPromoting() {
        removeOverlay();
        try { promoteToForeground(); }
        catch (RuntimeException ignored) { }
        try { stopForeground(STOP_FOREGROUND_REMOVE); }
        catch (RuntimeException ignored) { }
        running = false;
        startedAt = 0L;
        stopSelf();
        return START_NOT_STICKY;
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        current = new WeakReference<>(this);
        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            KeepAliveStore.disableFromNotification(this);
            return stopAfterPromoting();
        }
        // 迟到的启动（开关已关/总开关已关）不许把服务留下来，
        // 但仍须先升前台再停（见 stopAfterPromoting），通知只闪现即撤。
        if (!KeepAliveStore.desired(this)) {
            return stopAfterPromoting();
        }
        try {
            promoteToForeground();
        } catch (RuntimeException rejected) {
            // 升前台被拒：记明示错误（不然状态会误报「被杀」），
            // 再走先升后停，不直接 stopSelf 留下未升前台的时限雷。
            KeepAliveStore.recordError(this, "系统没让保活升到前台，打开栖间会自动再试。");
            return stopAfterPromoting();
        }
        running = true;
        if (startedAt == 0L) startedAt = System.currentTimeMillis();
        KeepAliveStore.clearError(this);
        syncOverlay();
        return START_NOT_STICKY;
    }

    @Override public void onDestroy() {
        removeOverlay();
        running = false;
        startedAt = 0L;
        if (current.get() == this) current = new WeakReference<>(null);
        super.onDestroy();
    }

    @Override public IBinder onBind(Intent intent) { return null; }
}
