package com.sulzhu.aihome;

import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import androidx.core.content.ContextCompat;

/**
 * 保活无球版的开关真相（原生侧一份）：JS 设置页写、开机广播读，
 * 进程被杀/重启后不用等 WebView 起来就知道该不该恢复。
 *
 * 两道闸都开才跑：他亲手开的保活开关 + 自主生活总开关（任一位
 * 开着）。没有悬浮小窗那道闸了（无球版整套删除，存量小窗键在
 * 首次对齐时清掉，不删任何用户数据）。保活开关或总开关关，服务
 * 真停、到点拉起执行撤掉；总开关都关时唤醒闹钟也全撤（条目
 * 保留，总开关再开 JS 重排/原生重挂）。解锁永远不拦。
 *
 * 串行化：闸门写入、启停对齐、服务生命周期共用同一把锁，每次
 * 开关动作代次 +1，启动意图带代次。快速连拨时过期启动送达只
 * 先升前台再停自己那一份，不崩、不误杀新服务。失败账只在真升
 * 前台成功后清，拨开关/投递启动都不清，不误报被杀。
 *
 * 闸门写入用 commit 不用 apply 并检查返回值：刚拨完开关就断电/
 * 被杀，重启后读到的必须是他拨的那个值；写失败如实回报，
 * 不假装保存上了。
 */
final class KeepAliveStore {
    static final Object LOCK = new Object();
    private static final String PREFS = "qijian.keepAlive";
    private static final String K_ENABLED = "enabled";
    private static final String K_MASTER_ON = "masterOn";
    private static final String K_MASTER_KNOWN = "masterKnown";
    private static final String K_LAST_ERROR = "lastError";
    private static final String K_LAST_ERROR_AT = "lastErrorAt";
    // 无球版删除的存量键：只清这三个小窗自己的键，不碰用户数据。
    private static final String[] LEGACY_OVERLAY_KEYS = { "overlay", "overlayX", "overlayY" };
    private static volatile long generation = 0L;

    private KeepAliveStore() { }

    private static SharedPreferences prefs(Context c) {
        return c.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    static boolean enabled(Context c) { return prefs(c).getBoolean(K_ENABLED, false); }
    static boolean masterOn(Context c) { return prefs(c).getBoolean(K_MASTER_ON, false); }
    /** 总开关聚合写过没有：没写过（升级前存量）不拿默认 false 当真关。 */
    static boolean masterKnown(Context c) { return prefs(c).getBoolean(K_MASTER_KNOWN, false); }
    static boolean desired(Context c) { return enabled(c) && masterOn(c); }
    static String lastError(Context c) { return prefs(c).getString(K_LAST_ERROR, ""); }
    static long lastErrorAt(Context c) { return prefs(c).getLong(K_LAST_ERROR_AT, 0L); }
    static long generation() { return generation; }

    private static void clearLegacyOverlayKeys(Context c) {
        SharedPreferences p = prefs(c);
        SharedPreferences.Editor edit = null;
        for (String key : LEGACY_OVERLAY_KEYS) {
            if (p.contains(key)) {
                if (edit == null) edit = p.edit();
                edit.remove(key);
            }
        }
        if (edit != null) edit.apply();
    }

    /**
     * 设置页写入：任一闸可缺省（null=不改这一道闸），写完立刻按
     * 新状态启停。返回 commit 是否真落盘，失败由调用方明示。
     */
    static boolean configure(Context c, Boolean enabled, Boolean masterOn) {
        synchronized (LOCK) {
            SharedPreferences.Editor edit = prefs(c).edit();
            if (enabled != null) edit.putBoolean(K_ENABLED, enabled);
            if (masterOn != null) {
                edit.putBoolean(K_MASTER_ON, masterOn);
                edit.putBoolean(K_MASTER_KNOWN, true);
            }
            boolean saved = edit.commit();
            generation++;
            applyLocked(c);
            return saved;
        }
    }

    /** 通知栏「关掉保活」：与设置页关开关同一口径，真相只落这一处。
     *  不清失败账（账只在真升前台成功后清），代次 +1 让在途启动过期。 */
    static void disableFromNotification(Context c) {
        synchronized (LOCK) {
            prefs(c).edit().putBoolean(K_ENABLED, false).commit();
            generation++;
        }
    }

    /** 启动/升前台/停机失败明示记账，设置页状态读它，不假装。 */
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
     * 按当前闸门对齐服务：该跑没跑就起，不该跑就真停。开机/更新
     * 广播、打开栖间（MainActivity onResume）、设置页改开关、到点
     * 唤醒拉起都走这里。已在跑也重挂一遍（reassert）：常驻通知
     * 被划掉、uiSeen 变化时把通知对齐到当前真相；后台重挂被系统
     * 拦下也无妨——服务本身还在跑，不记假错误。
     * 起不来（后台启动被系统拦等）记 lastError 明示，不假装在跑，
     * 下次打开栖间/到点唤醒还会再试。失败账不在投递时清。
     */
    static void apply(Context c) {
        synchronized (LOCK) {
            applyLocked(c);
        }
    }

    private static void applyLocked(Context c) {
        Context app = c.getApplicationContext();
        clearLegacyOverlayKeys(app);
        if (!desired(app)) {
            // 总开关真关（写过且为关）唤醒闹钟全撤，条目保留待恢复；
            // 保活单独关只撤拉起执行，闹钟退回留通知兜底（见
            // AutonomyWakeService），不连带掐掉自主生活本身。
            if (masterKnown(app) && !masterOn(app)) {
                AutonomyWakeStore.cancelAlarmOnly(app);
            }
            KeepAliveService.stopNow(app);
            return;
        }
        // 总开关恢复：之前撤掉的唤醒闹钟按保留条目重挂，不等 JS 同步。
        AutonomyWakeStore.rearm(app);
        if (KeepAliveService.isRunning()) {
            KeepAliveService.reassert(app);
            return;
        }
        if (KeepAliveService.pendingGeneration() == generation
                && generation != 0L) {
            return; // 同一代次启动已在途，等送达，不重复投递
        }
        long gen = ++generation;
        KeepAliveService.markPending(gen);
        try {
            Intent start = new Intent(app, KeepAliveService.class)
                .putExtra(KeepAliveService.EXTRA_GENERATION, gen);
            ContextCompat.startForegroundService(app, start);
        } catch (RuntimeException rejected) {
            KeepAliveService.clearPending(gen);
            recordError(app, "系统拦下了保活启动，打开栖间会自动再试。");
        }
    }
}
