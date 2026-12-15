package com.sulzhu.aihome;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import androidx.core.app.NotificationCompat;

/**
 * 短时前台服务：闹钟唤醒后保活并轻推 JS 走自主决策链，干完即停。
 * 绝不 startActivity 拉界面——用户正用别的 App 时栖间自动跳出来就是它干的。
 * 进程活着时后台静默跑完发通知；进程已被杀时只留通知，点开或下次打开补跑。
 */
public class AutonomyWakeService extends Service {
    private static final int ID = 74102;
    private final Handler main = new Handler(Looper.getMainLooper());

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm != null && nm.getNotificationChannel("autonomy-wake") == null) {
            nm.createNotificationChannel(new NotificationChannel(
                "autonomy-wake", "自主生活", NotificationManager.IMPORTANCE_LOW));
        }
        Intent open = new Intent(this, MainActivity.class)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP)
            .putExtra("autonomyWake", true);
        PendingIntent tap = PendingIntent.getActivity(this, ID, open,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification notification = new NotificationCompat.Builder(this, "autonomy-wake")
            .setSmallIcon(android.R.drawable.ic_dialog_info)
            .setContentTitle("栖间")
            .setContentText("他醒了，正在想你。")
            .setContentIntent(tap)
            .setOngoing(true)
            .build();
        if (Build.VERSION.SDK_INT >= 29) {
            startForeground(ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
        } else {
            startForeground(ID, notification);
        }
        // 只轻推 JS，不拉界面。通知点按才打开栖间。
        MainActivity.nudgeAutonomyWake();
        AutonomyWakeStore.rearm(this);
        // 给决策链留出时间后自停，不常驻耗电。
        main.postDelayed(() -> { stopForeground(STOP_FOREGROUND_REMOVE); stopSelf(); }, 90_000L);
        return START_NOT_STICKY;
    }

    @Override public IBinder onBind(Intent intent) { return null; }
}
