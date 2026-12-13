package com.sulzhu.aihome;

import android.content.Context;
import androidx.annotation.NonNull;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;
import androidx.work.Worker;
import androidx.work.WorkerParameters;
import java.util.concurrent.TimeUnit;

/** WorkManager 兜底心跳：15 分钟查漏，闹钟丢了就重排，状态不卡死。 */
public class AutonomyWakeWorker extends Worker {
    public AutonomyWakeWorker(@NonNull Context context, @NonNull WorkerParameters params) {
        super(context, params);
    }

    @NonNull @Override public Result doWork() {
        AutonomyWakeStore.rearm(getApplicationContext());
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
