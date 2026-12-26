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
import java.lang.ref.WeakReference;

/**
 * 短时前台服务：闹钟唤醒后保活并轻推 JS 走自主决策链，干完即停。
 * 绝不 startActivity 拉界面——用户正用别的 App 时栖间自动跳出来就是它干的。
 * 进程活着时后台静默跑完发通知；进程已被杀时通知留驻，点开补跑。
 *
 * 停机口径（复扫 P1）：JS 回合结束（或闸关/无事）经 finishWake(token)
 * 立刻停服务释放 WakeLock 与通知，不再硬撑满上限；长回合 JS 每几分钟
 * renewWake(token) 续期。硬上限只兜 JS 死了没 finish 的情况：
 * 已 ack 的回合 10 分钟无续期自停，未 ack（JS 没收到）60 秒留驻通知自停。
 */
public class AutonomyWakeService extends Service {
    private static final int ID = 74102;
    private static final long HARD_CAP_MS = 10L * 60_000L;
    private static final long ACK_TIMEOUT_MS = 60_000L;
    private static WeakReference<AutonomyWakeService> current = new WeakReference<>(null);
    private final Handler main = new Handler(Looper.getMainLooper());
    private Runnable stopTask;
    private Runnable ackTask;
    private PowerManager.WakeLock wakeLock;
    private long nudgeToken = 0L;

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

    /** JS 回合结束停服务：token 必须与本次轻推一致，不误停后一次唤醒。 */
    static boolean finishFromJs(long token) {
        AutonomyWakeService service = current.get();
        if (service == null || token == 0L || token != service.nudgeToken) return false;
        service.main.post(() -> {
            if (token == service.nudgeToken) service.stopNow(true);
        });
        return true;
    }

    /** JS 长回合续期：顺延硬上限并续 WakeLock，token 不符不续。 */
    static boolean renewFromJs(long token) {
        AutonomyWakeService service = current.get();
        if (service == null || token == 0L || token != service.nudgeToken) return false;
        service.main.post(() -> {
            if (token != service.nudgeToken) return;
            service.acquireWakeLock();
            service.armStop(HARD_CAP_MS);
        });
        return true;
    }

    private void acquireWakeLock() {
        try {
            PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
            if (pm != null) {
                if (wakeLock == null) {
                    wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "aihome:autonomy-wake");
                    wakeLock.setReferenceCounted(false);
                }
                if (wakeLock.isHeld()) wakeLock.release();
                // 只比硬上限多 1 分钟兜底，finish/停机时主动释放。
                wakeLock.acquire(HARD_CAP_MS + 60_000L);
            }
        } catch (Exception ignored) {}
    }

    private void releaseWakeLock() {
        try { if (wakeLock != null && wakeLock.isHeld()) wakeLock.release(); } catch (Exception ignored) {}
    }

    private void armStop(long delayMs) {
        if (stopTask != null) main.removeCallbacks(stopTask);
        final long nudgeToken = this.nudgeToken;
        stopTask = () -> stopNow(MainActivity.autonomyWakeAcked(nudgeToken));
        main.postDelayed(stopTask, delayMs);
    }

    /** acked=true 正常收尾删通知；false 留驻通知点开补跑。两种都释放 WakeLock 停服务。 */
    private void stopNow(boolean acked) {
        if (stopTask != null) main.removeCallbacks(stopTask);
        if (ackTask != null) main.removeCallbacks(ackTask);
        stopTask = null;
        ackTask = null;
        releaseWakeLock();
        if (acked) {
            stopForeground(STOP_FOREGROUND_REMOVE);
        } else {
            NotificationManager nm = getSystemService(NotificationManager.class);
            if (nm != null) nm.notify(ID, buildNotification(this, "到点了，点开栖间他就醒。", false));
            stopForeground(STOP_FOREGROUND_DETACH);
        }
        if (current.get() == this) current = new WeakReference<>(null);
        stopSelf();
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        current = new WeakReference<>(this);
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
        acquireWakeLock();
        // 只轻推 JS，不拉界面。通知点按才打开栖间。
        nudgeToken = MainActivity.nudgeAutonomyWake();
        AutonomyWakeStore.rearm(this);
        // 重复唤醒只顺延同一次停机，不让先排的停机砍掉后一次唤醒的窗口。
        if (ackTask != null) main.removeCallbacks(ackTask);
        final long token = nudgeToken;
        // 15 秒等不到 JS ack 先留驻通知；60 秒仍未 ack 就停服务释放
        // WakeLock（进程已死/JS 没收到时不硬撑），通知留驻点开补跑。
        ackTask = () -> {
            if (token != nudgeToken) return;
            if (!MainActivity.autonomyWakeAcked(token)) {
                postFallbackNotification(this);
                main.postDelayed(() -> {
                    if (token == nudgeToken && !MainActivity.autonomyWakeAcked(token)) stopNow(false);
                }, ACK_TIMEOUT_MS - 15_000L);
            }
        };
        main.postDelayed(ackTask, 15_000L);
        // 硬上限兜底：JS 正常 finish 会提前停，长回合 renew 顺延。
        armStop(HARD_CAP_MS);
        return START_NOT_STICKY;
    }

    @Override public void onDestroy() {
        if (stopTask != null) main.removeCallbacks(stopTask);
        if (ackTask != null) main.removeCallbacks(ackTask);
        releaseWakeLock();
        if (current.get() == this) current = new WeakReference<>(null);
        super.onDestroy();
    }

    @Override public IBinder onBind(Intent intent) { return null; }
}
