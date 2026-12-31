package com.sulzhu.aihome;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import androidx.core.content.ContextCompat;

/**
 * 闹钟到点 / 系统重排事件：到点起短时前台服务执行唤醒；开机、时区或
 * 系统时间变化、应用升级替换、精确闹钟授权变化后重排闹钟，并补跑
 * 错过的唤醒（24 小时内），不让唤醒无声丢失或按旧时区时刻触发。
 */
public class AutonomyWakeReceiver extends BroadcastReceiver {
    @Override public void onReceive(Context context, Intent intent) {
        String action = intent == null ? "" : intent.getAction();
        if (Intent.ACTION_BOOT_COMPLETED.equals(action)
                || "android.intent.action.QUICKBOOT_POWERON".equals(action)
                || Intent.ACTION_TIMEZONE_CHANGED.equals(action)
                || "android.intent.action.TIME_SET".equals(action)
                || Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)
                || "android.app.action.SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED".equals(action)) {
            boolean missed = AutonomyWakeStore.consumeMissedWake(context);
            AutonomyWakeStore.rearm(context);
            AutonomyWakeWorker.enqueue(context);
            if (missed) startWakeService(context);
            return;
        }
        AutonomyWakeStore.markDueMissed(context);
        startWakeService(context);
    }

    private void startWakeService(Context context) {
        // 总开关真关不唤醒（条目保留，恢复后重排补跑窗口内错过的）。
        if (KeepAliveStore.masterKnown(context) && !KeepAliveStore.masterOn(context)) return;
        try {
            ContextCompat.startForegroundService(context,
                new Intent(context, AutonomyWakeService.class));
        } catch (RuntimeException rejected) {
            // 无精确闹钟授权时普通闹钟不豁免后台 FGS 限制，启动会被系统
            // 拒绝抛 ForegroundServiceStartNotAllowedException：不崩接收器，
            // 留一条可点开的通知并重排下一次，唤醒不无声丢失。
            AutonomyWakeService.postFallbackNotification(context);
            AutonomyWakeStore.rearm(context);
            AutonomyWakeWorker.enqueue(context);
        }
    }
}
