package com.sulzhu.aihome;

/**
 * 渲染进程死亡恢复的有界策略（纯逻辑，无 Android 依赖，可单测）。
 *
 * 旧口径只看「距上次自动恢复是否 <5s」：页面每次加载 6 秒才崩时
 * 永远自动 recreate、永不进恢复对话框，闪屏耗电且用户无从干预。
 * 新口径按计数窗：窗口内自动重建次数有上限，超限必须弹原生恢复
 * 对话框由用户决定；死亡记录由 MainActivity 持久化到
 * SharedPreferences，跨 Activity 重建与进程死亡都不清零，循环
 * 无法靠 recreate 本身把计数洗掉。窗口外的旧死亡自然过期，
 * 偶发一次崩溃仍是无感自动恢复。
 *
 * P2-4 区分死因：detail.didCrash()=false 是系统回收渲染进程
 * （后台切走被 OnePlus 等回收最常见），不是页面崩溃——不进
 * 崩溃计数窗，回前台无感重建，10 分钟内切后台被回收多少次
 * 都不弹恢复对话框。唯一例外是「重建没站住」：前台刚重建
 * 不久又被回收、连环发生，说明页面一加载就被系统杀掉，
 * 无感重建会变成闪屏循环；这类连环回收走独立连击计数
 * （不污染崩溃窗），连击与上次重建时刻由 MainActivity 同
 * 崩溃计数落 SharedPreferences，跨 recreate 与进程死亡都
 * 不清零（P1-1：实例字段会被 recreate 洗掉、实际无界），
 * 超限同样进对话框；健康运行满连环窗口后清零。
 */
final class RendererRecoveryPolicy {
    /** 计数窗：10 分钟内的死亡累计。 */
    static final long WINDOW_MS = 10L * 60L * 1000L;
    /** 窗口内最多自动重建次数（含本次）；再死就弹对话框。 */
    static final int MAX_AUTO_RECREATES = 3;
    /** 持久化记录上限，防异常写入把偏好撑大。 */
    static final int MAX_RECORDED_DEATHS = 16;
    /** 重建后多久内又被系统回收，算「重建没站住」的连环回收。 */
    static final long RECLAIM_STREAK_WINDOW_MS = 120L * 1000L;
    /** 连环回收最多无感重建次数（含本次）；再回收就弹对话框。 */
    static final int MAX_AUTO_RECLAIM_RECREATES = 5;

    // WebView 无回执探活：4 次以上连续、可见且活动的原生计时才允许
    // 自动重载。分屏/悬浮窗场景 Activity 可以仍是 RESUMED，却已失去
    // 焦点；主线程被系统暂停后也不能把跨暂停的时间算成 renderer 卡死。
    static final long WATCHDOG_TICK_MS = 5000L;
    static final long WATCHDOG_MAX_TICK_GAP_MS = 10000L;
    static final long WATCHDOG_TIMEOUT_MS = 20000L;
    static final long WATCHDOG_LOAD_GRACE_MS = 25000L;
    enum WatchdogAction { PAUSE, RESET_PROBE, PROBE, RELOAD }

    static WatchdogAction watchdogAction(boolean foreground, long now,
            long lastTick, long lastPong, long pageLoaded) {
        if (!foreground) return WatchdogAction.PAUSE;
        if (lastTick <= 0 || now < lastTick || now - lastTick > WATCHDOG_MAX_TICK_GAP_MS)
            return WatchdogAction.RESET_PROBE;
        if (pageLoaded > 0 && now - pageLoaded >= WATCHDOG_LOAD_GRACE_MS
                && lastPong > 0 && now - lastPong > WATCHDOG_TIMEOUT_MS)
            return WatchdogAction.RELOAD;
        return WatchdogAction.PROBE;
    }

    private RendererRecoveryPolicy() { }

    /** 只保留窗口内的死亡时刻；未来时刻（系统时钟回拨）按窗内计。 */
    static long[] prune(long[] deaths, long now) {
        if (deaths == null || deaths.length == 0) return new long[0];
        int kept = 0;
        for (long at : deaths) if (at > 0 && now - at < WINDOW_MS) kept++;
        long[] out = new long[kept];
        int i = 0;
        for (long at : deaths) if (at > 0 && now - at < WINDOW_MS) out[i++] = at;
        return out;
    }

    /** 记录一次死亡：先剪掉过期，再追加本次，长度封顶保留最近的。 */
    static long[] record(long[] deaths, long now) {
        long[] recent = prune(deaths, now);
        int size = Math.min(recent.length + 1, MAX_RECORDED_DEATHS);
        long[] out = new long[size];
        int skip = recent.length + 1 - size;
        System.arraycopy(recent, skip, out, 0, size - 1);
        out[size - 1] = now;
        return out;
    }

    /**
     * 本次死亡（含在 deaths 里）是否可自动重建。窗口内死亡数
     * 超过上限即不可——哪怕每次崩溃间隔都大于 5 秒。
     */
    static boolean shouldAutoRecreate(long[] deathsIncludingCurrent, long now) {
        return prune(deathsIncludingCurrent, now).length <= MAX_AUTO_RECREATES;
    }

    /** 只有真崩溃（didCrash）进崩溃计数窗；系统回收不计数。 */
    static boolean shouldCountDeath(boolean didCrash) {
        return didCrash;
    }

    /**
     * 系统回收的连环连击更新（纯函数，状态由调用方落盘）：
     *  - 后台被回收（切走应用后系统回收渲染进程）：正常现象，
     *    连击清零，永不因它弹对话框；
     *  - 前台被回收但距上次重建已久（页面健康运行过）：同样
     *    清零，本次无感重建；
     *  - 前台且刚重建不久又被回收：连击 +1，防闪屏循环。
     * lastRecoveryAt<=0 表示还没重建过/健康清零后，按健康处理。
     */
    static long[] reclaimStreakNext(long[] streak, long now,
            boolean foreground, long lastRecoveryAt) {
        if (!foreground) return new long[0];
        if (lastRecoveryAt <= 0 || now - lastRecoveryAt >= RECLAIM_STREAK_WINDOW_MS)
            return new long[0];
        return record(streak, now);
    }

    /**
     * 综合判定：崩溃窗未超限且连环回收未超限才无感重建。
     * 系统回收本身不在 deaths 里，所以后台反复回收永远放行；
     * 只有真崩溃连环或重建站不住连环才进恢复对话框。
     */
    static boolean shouldAutoRecreate(long[] deathsIncludingCurrent,
            long[] reclaimStreakIncludingCurrent, long now) {
        return shouldAutoRecreate(deathsIncludingCurrent, now)
            && prune(reclaimStreakIncludingCurrent, now).length
                <= MAX_AUTO_RECLAIM_RECREATES;
    }

    static String encode(long[] deaths) {
        if (deaths == null || deaths.length == 0) return "";
        StringBuilder sb = new StringBuilder();
        for (long at : deaths) {
            if (sb.length() > 0) sb.append(',');
            sb.append(at);
        }
        return sb.toString();
    }

    /** 容错解码：坏片段跳过，绝不因偏好损坏把恢复路径打崩。 */
    static long[] decode(String raw) {
        if (raw == null || raw.isEmpty()) return new long[0];
        String[] parts = raw.split(",");
        long[] tmp = new long[Math.min(parts.length, MAX_RECORDED_DEATHS)];
        int kept = 0;
        for (String part : parts) {
            if (kept >= tmp.length) break;
            try {
                long at = Long.parseLong(part.trim());
                if (at > 0) tmp[kept++] = at;
            } catch (NumberFormatException ignored) { }
        }
        long[] out = new long[kept];
        System.arraycopy(tmp, 0, out, 0, kept);
        return out;
    }
}
