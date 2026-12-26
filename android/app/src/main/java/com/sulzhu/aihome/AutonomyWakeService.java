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
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import androidx.core.app.NotificationCompat;

/**
 * 短时前台服务：闹钟唤醒后保活并轻推 JS 走自主决策链，干完即停。
 * 绝不 startActivity 拉界面——用户正用别的 App 时栖间自动跳出来就是它干的。
 * 进程活着时后台静默跑完发通知；进程已被杀时通知留驻，点开补跑。
 */
public class AutonomyWakeService extends Service {
    private static final int ID = 74102;
    private final Handler main = new Handler(Looper.getMainLooper());
    private Runnable stopTask;
    private PowerManager.WakeLock wakeLock;

    private static Notification buildNotification(Context context, String text, boolean ongoing) {
        NotificationManager nm = context.getSystemService(NotificationManager.class);
        if (nm != null && nm.getNotificationChannel("autonomy-wake") == null) {
            nm.createNotificationChannel(new NotificationChannel(
                "autonomy-wake", "自主生活", NotificationManager.IMPORTANCE_LOW));
        }
        Intent open = new Intent(context, MainActivity.class)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP)
            .putExtra("autonomyWake", true);
        PendingIntent tap = PendingIntent.getActivity(context, ID, open,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        return new NotificationCompat.Builder(context, "autonomy-wake")
            .setSmallIcon(android.R.drawable.ic_dialog_info)
            .setContentTitle("栖间")
            .setContentText(text)
            .setContentIntent(tap)
            .setOngoing(ongoing)
            .setAutoCancel(!ongoing)
            .build();
    }

    /** 前台服务被系统拒绝启动（无精确闹钟授权等）时的兜底：留一条可点开的通知，不崩、不丢唤醒。 */
    static void postFallbackNotification(Context context) {
        NotificationManager nm = context.getSystemService(NotificationManager.class);
        if (nm != null) nm.notify(ID, buildNotification(context, "到点了，点开栖间他就醒。", false));
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        try {
            if (Build.VERSION.SDK_INT >= 29) {
                startForeground(ID, buildNotification(this, "他醒了，正在想你。", true),
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
            } else {
                startForeground(ID, buildNotification(this, "他醒了，正在想你。", true));
            }
        } catch (RuntimeException rejected) {
            // Android 12+ 后台启动前台服务被拒：退化为留驻通知，点开补跑。
            postFallbackNotification(this);
            AutonomyWakeStore.rearm(this);
            stopSelf();
            return START_NOT_STICKY;
        }
        // 带超时 WakeLock（残留 P1）：锁屏后决策链不被 CPU 休眠打断，
        // 40 分钟停机时释放，漏释放系统超时自动收。进程被杀仍只留通知（已知上限，不宣称后台准点）。
        try {
            PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
            if (pm != null) {
                if (wakeLock == null) {
                    wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "aihome:autonomy-wake");
                    wakeLock.setReferenceCounted(false);
                }
                if (wakeLock.isHeld()) wakeLock.release();
                wakeLock.acquire(41L * 60_000L); // 与认领租约 45 分钟/脉冲租约 40 分钟同量级，长活动不被系统性 abort
            }
        } catch (Exception ignored) {}
        // 只轻推 JS，不拉界面。通知点按才打开栖间。
        long nudgeToken = MainActivity.nudgeAutonomyWake();
        AutonomyWakeStore.rearm(this);
        // 给决策链留出时间后自停，不常驻耗电；重复唤醒只顺延同一次停机，
        // 不让先排的停机砍掉后一次唤醒的窗口。进程已死轻推不到 JS 时，
        // 通知改留驻（detach 不删），点开栖间即补跑，不再 90 秒后无声消失。
        if (stopTask != null) main.removeCallbacks(stopTask);
        // 15 秒等不到 JS ack：activity 在但 JS 没收到，提前留驻
        // 通知，不等 90 秒停机才发现唤醒丢了。
        main.postDelayed(() -> {
            if (!MainActivity.autonomyWakeAcked(nudgeToken)) postFallbackNotification(this);
        }, 15_000L);
        stopTask = () -> {
            try { if (wakeLock != null && wakeLock.isHeld()) wakeLock.release(); } catch (Exception ignored) {}
            if (MainActivity.autonomyWakeAcked(nudgeToken)) {
                stopForeground(STOP_FOREGROUND_REMOVE);
            } else {
                NotificationManager nm = getSystemService(NotificationManager.class);
                if (nm != null) nm.notify(ID, buildNotification(this, "到点了，点开栖间他就醒。", false));
                stopForeground(STOP_FOREGROUND_DETACH);
            }
            stopSelf();
        };
        main.postDelayed(stopTask, 40L * 60_000L);
        return START_NOT_STICKY;
    }

    @Override public IBinder onBind(Intent intent) { return null; }
}
