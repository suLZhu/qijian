package com.sulzhu.aihome;

import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.PowerManager;
import android.provider.Settings;
import androidx.core.app.NotificationManagerCompat;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

/**
 * 保活无球版设置桥：开关真相在 KeepAliveStore（原生），JS 只写
 * 闸门、读状态明示。状态如实：开着在跑/正在起/没停下来/被系统
 * 杀了/通知看不见分得清，不拿「开关开着」冒充「服务在跑」，
 * 不拿「开关关了」冒充「服务已停」。没有悬浮窗任何入口。
 * 权限引导只在设置页点按钮时跳系统页，拒绝/没开不反复弹窗。
 */
@CapacitorPlugin(name = "KeepAlive")
public class KeepAlivePlugin extends Plugin {

    private JSObject statusObject() {
        Context context = getContext();
        NotificationManager nm = context.getSystemService(NotificationManager.class);
        NotificationChannel channel = nm == null ? null : nm.getNotificationChannel("keep-alive");
        // 渠道被用户收到最低档（MIN）时常驻条实际看不见，与没权限同等明示。
        boolean notificationsEnabled = NotificationManagerCompat.from(context).areNotificationsEnabled()
            && (channel == null || channel.getImportance() > NotificationManager.IMPORTANCE_MIN);
        PowerManager pm = (PowerManager) context.getSystemService(Context.POWER_SERVICE);
        boolean batteryUnrestricted = pm != null
            && pm.isIgnoringBatteryOptimizations(context.getPackageName());
        return new JSObject()
            .put("enabled", KeepAliveStore.enabled(context))
            .put("masterOn", KeepAliveStore.masterOn(context))
            .put("running", KeepAliveService.isRunning())
            .put("pendingStart", KeepAliveService.pendingGeneration() != 0L
                && !KeepAliveService.isRunning())
            .put("uiSeen", KeepAliveService.uiSeen())
            .put("startedAt", KeepAliveService.startedAt())
            .put("notificationsEnabled", notificationsEnabled)
            .put("batteryUnrestricted", batteryUnrestricted)
            .put("exactAlarm", AutonomyWakeStore.canExact(context))
            .put("lastError", KeepAliveStore.lastError(context))
            .put("lastErrorAt", KeepAliveStore.lastErrorAt(context));
    }

    /** enabled/masterOn 任一可缺省；写完立刻启停并回最新状态。
     *  saved=false 是 commit 没落盘，JS 明示不假装保存上了。 */
    @PluginMethod public void configure(PluginCall call) {
        KeepAliveService.markUiSeen();
        Boolean enabled = call.getBoolean("enabled");
        Boolean masterOn = call.getBoolean("masterOn");
        boolean saved = KeepAliveStore.configure(getContext(), enabled, masterOn);
        call.resolve(statusObject().put("saved", saved));
    }

    @PluginMethod public void status(PluginCall call) {
        KeepAliveService.markUiSeen();
        call.resolve(statusObject());
    }

    /** 通知看不见时直达系统通知设置，不让他自己翻。opened 如实回。 */
    @PluginMethod public void openNotificationSettings(PluginCall call) {
        boolean opened = false;
        try {
            Intent intent = new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                .putExtra(Settings.EXTRA_APP_PACKAGE, getContext().getPackageName())
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            opened = true;
        } catch (Exception ignored) { }
        call.resolve(statusObject().put("opened", opened));
    }

    /**
     * 电池优化还没放行时直达系统列表页让他自己选栖间放行；
     * 不弹强制申请框、不让他重做已设过的一加后台设置——文案与
     * 实际一致：放行只是少被杀一点，不保证永不被杀。opened 如实回。
     */
    @PluginMethod public void openBatterySettings(PluginCall call) {
        boolean opened = false;
        try {
            Intent intent = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            opened = true;
        } catch (Exception ignored) {
            try {
                Intent fallback = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                        Uri.parse("package:" + getContext().getPackageName()))
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(fallback);
                opened = true;
            } catch (Exception ignoredAgain) { }
        }
        call.resolve(statusObject().put("opened", opened));
    }
}
