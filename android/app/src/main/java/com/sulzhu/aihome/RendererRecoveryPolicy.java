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
 */
final class RendererRecoveryPolicy {
    /** 计数窗：10 分钟内的死亡累计。 */
    static final long WINDOW_MS = 10L * 60L * 1000L;
    /** 窗口内最多自动重建次数（含本次）；再死就弹对话框。 */
    static final int MAX_AUTO_RECREATES = 3;
    /** 持久化记录上限，防异常写入把偏好撑大。 */
    static final int MAX_RECORDED_DEATHS = 16;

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
