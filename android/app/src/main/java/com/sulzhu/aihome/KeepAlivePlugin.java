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
 * 保活设置桥：开关真相在 KeepAliveStore（原生），JS 只写闸门、
 * 读状态明示。状态如实：开着/被系统杀了/通知看不见/悬浮权限没给
 * 分得清，不拿「开关开着」冒充「服务在跑」。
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
            .put("overlayEnabled", KeepAliveStore.overlayEnabled(context))
            .put("overlayPermission", Settings.canDrawOverlays(context))
            .put("overlayShowing", KeepAliveService.overlayShowing())
            .put("running", KeepAliveService.isRunning())
            .put("uiSeen", KeepAliveService.uiSeen())
            .put("startedAt", KeepAliveService.startedAt())
            .put("notificationsEnabled", notificationsEnabled)
            .put("batteryUnrestricted", batteryUnrestricted)
            .put("lastError", KeepAliveStore.lastError(context))
            .put("lastErrorAt", KeepAliveStore.lastErrorAt(context));
    }

    /** enabled/masterOn/overlay 任一可缺省；写完立刻启停并回最新状态。 */
    @PluginMethod public void configure(PluginCall call) {
        KeepAliveService.markUiSeen();
        Boolean enabled = call.getBoolean("enabled");
        Boolean masterOn = call.getBoolean("masterOn");
        Boolean overlay = call.getBoolean("overlay");
        KeepAliveStore.configure(getContext(), enabled, masterOn, overlay);
        call.resolve(statusObject());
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

    /** 悬浮小窗权限直达系统页手动开；不给就降档 1，不反复催。 */
    @PluginMethod public void openOverlaySettings(PluginCall call) {
        boolean opened = false;
        try {
            Intent intent = new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                    Uri.parse("package:" + getContext().getPackageName()))
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(intent);
            opened = true;
        } catch (Exception ignored) { }
        call.resolve(statusObject().put("opened", opened));
    }
}
