package com.sulzhu.aihome;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import androidx.core.content.ContextCompat;

/**
 * 保活档 2 的开关真相（原生侧一份）：JS 设置页写、开机广播读，
 * 进程被杀/重启后不用等 WebView 起来就知道该不该恢复。
 *
 * 两道闸都开才跑：他亲手开的保活开关 + 自主生活总开关（任一位开着）。
 * 悬浮小窗是第三道独立闸（默认开，顾惟选的档 2）：单独关只留档 1
 * 常驻服务；保活开关或总开关关，服务与小窗全停（他说不想耗电就关掉，
 * 关入口在设置与通知栏）。总开关关保活真停；解锁永远不拦
 * （这里不碰应用锁任何路径）。
 *
 * 闸门写入用 commit 不用 apply：刚拨完开关就断电/被杀，重启后读到的
 * 必须是他拨的那个值，不能丢在异步落盘里。
 */
final class KeepAliveStore {
    private static final String PREFS = "qijian.keepAlive";
    private static final String K_ENABLED = "enabled";
    private static final String K_MASTER_ON = "masterOn";
    private static final String K_OVERLAY = "overlay";
    private static final String K_OVERLAY_X = "overlayX";
    private static final String K_OVERLAY_Y = "overlayY";
    private static final String K_LAST_ERROR = "lastError";
    private static final String K_LAST_ERROR_AT = "lastErrorAt";

    private KeepAliveStore() { }

    private static SharedPreferences prefs(Context c) {
        return c.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    static boolean enabled(Context c) { return prefs(c).getBoolean(K_ENABLED, false); }
    static boolean masterOn(Context c) { return prefs(c).getBoolean(K_MASTER_ON, false); }
    static boolean overlayEnabled(Context c) { return prefs(c).getBoolean(K_OVERLAY, true); }
    static boolean desired(Context c) { return enabled(c) && masterOn(c); }
    static String lastError(Context c) { return prefs(c).getString(K_LAST_ERROR, ""); }
    static long lastErrorAt(Context c) { return prefs(c).getLong(K_LAST_ERROR_AT, 0L); }
    static int overlayX(Context c) { return prefs(c).getInt(K_OVERLAY_X, -1); }
    static int overlayY(Context c) { return prefs(c).getInt(K_OVERLAY_Y, -1); }

    static void saveOverlayPosition(Context c, int x, int y) {
        prefs(c).edit().putInt(K_OVERLAY_X, x).putInt(K_OVERLAY_Y, y).apply();
    }

    /** 设置页写入：任一闸可缺省（null=不改这一道闸），写完立刻按新状态启停。 */
    static void configure(Context c, Boolean enabled, Boolean masterOn, Boolean overlay) {
        SharedPreferences.Editor edit = prefs(c).edit();
        if (enabled != null) edit.putBoolean(K_ENABLED, enabled);
        if (masterOn != null) edit.putBoolean(K_MASTER_ON, masterOn);
        if (overlay != null) edit.putBoolean(K_OVERLAY, overlay);
        edit.commit();
        apply(c);
    }

    /** 通知栏「关掉保活」：与设置页关开关同一口径，真相只落这一处。 */
    static void disableFromNotification(Context c) {
        prefs(c).edit().putBoolean(K_ENABLED, false)
            .remove(K_LAST_ERROR).remove(K_LAST_ERROR_AT).commit();
    }

    /** 启动/升前台失败明示记账，设置页状态读它，不假装在跑。 */
    static void recordError(Context c, String message) {
        prefs(c).edit()
            .putString(K_LAST_ERROR, message)
            .putLong(K_LAST_ERROR_AT, System.currentTimeMillis())
            .commit();
    }

    static void clearError(Context c) {
        if (lastErrorAt(c) != 0L) {
            prefs(c).edit().remove(K_LAST_ERROR).remove(K_LAST_ERROR_AT).apply();
        }
    }

    /**
     * 按当前闸门对齐服务：该跑没跑就起，不该跑就真停（小窗随服务停）。
     * 开机/更新广播、打开栖间（MainActivity onResume）、设置页改开关都走这里。
     * 已在跑也重挂一遍（reassert）：Android 14+ 常驻通知可被划掉、悬浮窗
     * 权限可能刚给/刚收回，重挂把通知与小窗对齐到当前真相；后台重挂被
     * 系统拦下也无妨——服务本身还在跑，不记假错误。
     * 起不来（后台启动被系统拦等）记 lastError 明示，不假装在跑，
     * 下次打开栖间还会再试。
     */
    static void apply(Context c) {
        Context app = c.getApplicationContext();
        if (!desired(app)) {
            clearError(app);
            KeepAliveService.stopNow(app);
            return;
        }
        if (KeepAliveService.isRunning()) {
            KeepAliveService.reassert(app);
            return;
        }
        try {
            ContextCompat.startForegroundService(app, new Intent(app, KeepAliveService.class));
            clearError(app);
        } catch (RuntimeException rejected) {
            recordError(app, "系统拦下了保活启动，打开栖间会自动再试。");
        }
    }
}
