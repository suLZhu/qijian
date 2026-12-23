package com.sulzhu.aihome;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import androidx.core.content.ContextCompat;

/** 闹钟到点 / 开机：开机只重排；到点起短时前台服务执行唤醒。 */
public class AutonomyWakeReceiver extends BroadcastReceiver {
    @Override public void onReceive(Context context, Intent intent) {
        String action = intent == null ? "" : intent.getAction();
        if (Intent.ACTION_BOOT_COMPLETED.equals(action)
                || "android.intent.action.QUICKBOOT_POWERON".equals(action)) {
            AutonomyWakeStore.rearm(context);
            AutonomyWakeWorker.enqueue(context);
            return;
        }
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
