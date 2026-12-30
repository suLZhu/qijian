package com.sulzhu.aihome;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.Context;
import android.content.Intent;
import android.os.PowerManager;
import android.provider.Settings;
import androidx.core.app.NotificationManagerCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * 保活设置桥：开关真相在 KeepAliveStore（原生），JS 只写闸门、
 * 读状态明示。状态如实：开着/被系统杀了/通知权限没给分得清，
 * 不拿「开关开着」冒充「服务在跑」。
 */
@CapacitorPlugin(name = "KeepAlive")
public class KeepAlivePlugin extends Plugin {

    private JSObject statusObject() {
        Context context = getContext();
        NotificationManager nm = context.getSystemService(NotificationManager.class);
        NotificationChannel channel = nm == null ? null : nm.getNotificationChannel("keep-alive");
        boolean notificationsEnabled = NotificationManagerCompat.from(context).areNotificationsEnabled()
            && (channel == null || channel.getImportance() != NotificationManager.IMPORTANCE_NONE);
        PowerManager pm = (PowerManager) context.getSystemService(Context.POWER_SERVICE);
        boolean batteryUnrestricted = pm != null
            && pm.isIgnoringBatteryOptimizations(context.getPackageName());
        return new JSObject()
            .put("enabled", KeepAliveStore.enabled(context))
            .put("masterOn", KeepAliveStore.masterOn(context))
            .put("running", KeepAliveService.isRunning())
            .put("startedAt", KeepAliveService.startedAt())
            .put("notificationsEnabled", notificationsEnabled)
            .put("batteryUnrestricted", batteryUnrestricted)
            .put("lastError", KeepAliveStore.lastError(context))
            .put("lastErrorAt", KeepAliveStore.lastErrorAt(context));
    }

    /** enabled/masterOn 任一可缺省；写完立刻启停并回最新状态。 */
    @PluginMethod public void configure(PluginCall call) {
        Boolean enabled = call.getBoolean("enabled");
        Boolean masterOn = call.getBoolean("masterOn");
        KeepAliveStore.configure(getContext(), enabled, masterOn);
        call.resolve(statusObject());
    }

    @PluginMethod public void status(PluginCall call) {
        call.resolve(statusObject());
    }

    /** 通知权限没给时直达系统通知设置，不让他自己翻。 */
    @PluginMethod public void openNotificationSettings(PluginCall call) {
        try {
            Intent intent = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                .putExtra(Settings.EXTRA_APP_PACKAGE, getContext().getPackageName())
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
        } catch (Exception ignored) { }
        call.resolve(statusObject());
    }
}
