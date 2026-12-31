package com.sulzhu.aihome;

import android.content.Context;
import android.content.Intent;
import androidx.annotation.NonNull;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;
import androidx.work.Worker;
import androidx.work.WorkerParameters;
import java.util.concurrent.TimeUnit;

/** WorkManager 兜底心跳：15 分钟查漏，闹钟丢了就重排，错过的唤醒补跑，状态不卡死。 */
public class AutonomyWakeWorker extends Worker {
    public AutonomyWakeWorker(@NonNull Context context, @NonNull WorkerParameters params) {
        super(context, params);
    }

    @NonNull @Override public Result doWork() {
        Context context = getApplicationContext();
        // 查漏不只重排：错过的唤醒（关机/Doze/被杀）补跑一次——能起
        // 前台服务就静默补跑，起不来留可点开通知，点开即补跑。
        if (KeepAliveStore.masterKnown(context) && !KeepAliveStore.masterOn(context)) {
            AutonomyWakeStore.cancelAlarmOnly(context);
            return Result.success();
        }
        if (AutonomyWakeStore.consumeMissedWake(context)) {
            try {
                androidx.core.content.ContextCompat.startForegroundService(context,
                    new Intent(context, AutonomyWakeService.class));
            } catch (RuntimeException rejected) {
                AutonomyWakeService.postFallbackNotification(context);
            }
        }
        AutonomyWakeStore.rearm(context);
        return Result.success();
    }

    static void enqueue(Context context) {
        try {
            WorkManager.getInstance(context).enqueueUniquePeriodicWork(
                "autonomy-wake-check", ExistingPeriodicWorkPolicy.KEEP,
                new PeriodicWorkRequest.Builder(AutonomyWakeWorker.class, 15, TimeUnit.MINUTES).build());
        } catch (Exception ignored) {}
    }
}
