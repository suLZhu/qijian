package com.sulzhu.aihome;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import androidx.core.content.ContextCompat;

/**
 * 保活档 1 的开关真相（原生侧一份）：JS 设置页写、开机广播读，
 * 进程被杀/重启后不用等 WebView 起来就知道该不该恢复。
 *
 * 两道闸都开才跑：他亲手开的保活开关 + 自主生活总开关（任一位开着）。
 * 总开关关保活真停；解锁永远不拦（这里不碰应用锁任何路径）。
 */
final class KeepAliveStore {
    private static final String PREFS = "qijian.keepAlive";
    private static final String K_ENABLED = "enabled";
    private static final String K_MASTER_ON = "masterOn";
    private static final String K_LAST_ERROR = "lastError";
    private static final String K_LAST_ERROR_AT = "lastErrorAt";

    private KeepAliveStore() { }

    private static SharedPreferences prefs(Context c) {
        return c.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    static boolean enabled(Context c) { return prefs(c).getBoolean(K_ENABLED, false); }
    static boolean masterOn(Context c) { return prefs(c).getBoolean(K_MASTER_ON, false); }
    static boolean desired(Context c) { return enabled(c) && masterOn(c); }
    static String lastError(Context c) { return prefs(c).getString(K_LAST_ERROR, ""); }
    static long lastErrorAt(Context c) { return prefs(c).getLong(K_LAST_ERROR_AT, 0L); }

    /** 设置页写入：enabled/masterOn 任一可缺省（null=不改这一道闸），写完立刻按新状态启停。 */
    static void configure(Context c, Boolean enabled, Boolean masterOn) {
        SharedPreferences.Editor edit = prefs(c).edit();
        if (enabled != null) edit.putBoolean(K_ENABLED, enabled);
        if (masterOn != null) edit.putBoolean(K_MASTER_ON, masterOn);
        edit.apply();
        apply(c);
    }

    /** 通知栏「关掉保活」：与设置页关开关同一口径，真相只落这一处。 */
    static void disableFromNotification(Context c) {
        prefs(c).edit().putBoolean(K_ENABLED, false).apply();
    }

    /**
     * 按当前两道闸对齐服务：该跑没跑就起，不该跑就真停。
     * 开机/更新广播、打开栖间（MainActivity onResume）、设置页改开关都走这里。
     * 起不来（后台启动被系统拦等）记 lastError 明示，不假装在跑，
     * 下次打开栖间还会再试。
     */
    static void apply(Context c) {
        Context app = c.getApplicationContext();
        if (!desired(app)) {
            KeepAliveService.stopNow(app);
            return;
        }
        if (KeepAliveService.isRunning()) return;
        try {
            ContextCompat.startForegroundService(app, new Intent(app, KeepAliveService.class));
            prefs(app).edit().remove(K_LAST_ERROR).remove(K_LAST_ERROR_AT).apply();
        } catch (RuntimeException rejected) {
            prefs(app).edit()
                .putString(K_LAST_ERROR, "系统拦下了保活启动，打开栖间会自动再试。")
                .putLong(K_LAST_ERROR_AT, System.currentTimeMillis())
                .apply();
        }
    }
}
