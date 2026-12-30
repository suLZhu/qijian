package com.sulzhu.aihome;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import androidx.core.app.NotificationCompat;

/**
 * 保活档 1：常驻前台服务，只把进程优先级抬高，让 JS 跟着活，
 * 工作流/追问/查岗到点真跑而不是只留一条通知等点开。
 *
 * 克制口径（顾惟拍板档 1）：
 * - specialUse 型，不用 dataSync（Android 15 起 dataSync 24 小时
 *   上限 6 小时、开机不许起；specialUse 无此上限、开机可起）。
 * - 不持 WakeLock、不轮询、不做任何周期工作，耗电只剩常驻本身。
 * - 通知栏常驻一条、低重要性可收起，文案大白话；带「关掉保活」
 *   动作，关了服务真停、开关真相同步落 KeepAliveStore。
 * - START_NOT_STICKY：万一仍被系统/厂商杀掉，不靠粘性重启冒充
 *   复活（服务回来 WebView 不回来是假活）；状态如实报「被杀了」，
 *   现有「点开栖间他就醒」口径保留，打开栖间时按开关恢复。
 * - 档 2 悬浮窗不做。
 */
public class KeepAliveService extends Service {
    static final String ACTION_STOP = "com.sulzhu.aihome.keepalive.STOP";
    private static final int ID = 74103;
    private static final String CHANNEL = "keep-alive";
    private static volatile boolean running = false;
    private static volatile long startedAt = 0L;

    static boolean isRunning() { return running; }
    static long startedAt() { return startedAt; }

    /** 真停：停服务并撤常驻通知。开关关/总开关关都走这里。 */
    static void stopNow(Context context) {
        try { context.stopService(new Intent(context, KeepAliveService.class)); }
        catch (RuntimeException ignored) { }
        NotificationManager nm = context.getSystemService(NotificationManager.class);
        if (nm != null) nm.cancel(ID);
        running = false;
        startedAt = 0L;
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
        return new NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_aihome)
            .setContentTitle("栖间保活开着")
            .setContentText("他们到点能醒来找你。点开栖间，或在这里关掉。")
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

    /**
     * 先升前台再停。经 startForegroundService 拉起的服务（正常启动、
     * 迟到启动、通知「关掉保活」的 getForegroundService 都是），
     * Android 12+ 要求时限内必须 startForeground，否则抛
     * ForegroundServiceDidNotStartInTimeException 直接崩 app——
     * 哪怕本意是立刻停，也得先升再 stopForeground+stopSelf。
     * 升前台本身抛错时已尽力尝试过，仍照常停，不把异常抛出去。
     */
    private int stopAfterPromoting() {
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
            // 升前台被拒：再走一遍先升后停（里面会重试升前台），
            // 不直接 stopSelf 留下未升前台的时限雷。
            return stopAfterPromoting();
        }
        running = true;
        if (startedAt == 0L) startedAt = System.currentTimeMillis();
        return START_NOT_STICKY;
    }

    @Override public void onDestroy() {
        running = false;
        startedAt = 0L;
        super.onDestroy();
    }

    @Override public IBinder onBind(Intent intent) { return null; }
}
