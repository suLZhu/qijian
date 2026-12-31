package com.sulzhu.aihome;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import org.json.JSONArray;
import org.json.JSONObject;

/** 自定闹钟的系统保管：他决定下次几点醒，AlarmManager 负责准点叫醒。 */
final class AutonomyWakeStore {
    private static final String PREFS = "qijian.autonomyWake";
    private static final int REQUEST = 74101;

    private AutonomyWakeStore() {}

    static SharedPreferences prefs(Context c) { return c.getSharedPreferences(PREFS, Context.MODE_PRIVATE); }

    static boolean canExact(Context c) {
        if (Build.VERSION.SDK_INT < 31) return true;
        AlarmManager am = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
        return am != null && am.canScheduleExactAlarms();
    }

    private static PendingIntent pending(Context c) {
        Intent intent = new Intent(c, AutonomyWakeReceiver.class).setAction("com.sulzhu.aihome.autonomy.WAKE");
        return PendingIntent.getBroadcast(c, REQUEST, intent,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
    }

    /** 保存全部条目（开机重排用），只排最早一个精确闹钟。返回是否排上。 */
    static synchronized boolean schedule(Context c, JSONArray entries) {
        // JS 整表同步不清未确认 missed（P2）：新表里没有同助手
        // 未来条目（=尚未重排/未处理）的 missed 条目保留待补跑，
        // 不因一次 schedule 就无声丢掉；同助手已有未来条目视为
        // 已处理/已重排，missed 清除。
        try {
            JSONArray next = entries == null ? new JSONArray() : entries;
            java.util.Set<String> rescheduled = new java.util.HashSet<>();
            long now = System.currentTimeMillis();
            for (int i = 0; i < next.length(); i++) {
                JSONObject e = next.optJSONObject(i);
                if (e != null && e.optLong("wakeAt", 0) > now)
                    rescheduled.add(e.optString("assistantId", ""));
            }
            JSONArray old = new JSONArray(prefs(c).getString("entries", "[]"));
            for (int i = 0; i < old.length(); i++) {
                JSONObject e = old.optJSONObject(i);
                if (e != null && e.optBoolean("missed", false)
                        && now - e.optLong("wakeAt", 0) <= CATCH_UP_WINDOW_MS
                        && !rescheduled.contains(e.optString("assistantId", "")))
                    next.put(e);
            }
            prefs(c).edit().putString("entries", next.toString()).apply();
        } catch (Exception ignored) {
            prefs(c).edit().putString("entries", entries == null ? "[]" : entries.toString()).apply();
        }
        return rearm(c);
    }

    // 错过唤醒补跑窗口：关机/Doze/被杀错过 24 小时内的唤醒补跑一次；
    // 更久的视为过期条目直接清掉，不隔几天突然诈尸唤醒。
    static final long CATCH_UP_WINDOW_MS = 24L * 60 * 60 * 1000;

    /**
     * 检查并消费已错过的唤醒：有 24 小时内错过的条目返回 true（调用方
     * 负责起服务/留通知补跑），并把全部过期条目从存储清掉，补跑只发生
     * 一次、不循环。JS 下次同步会按自主生活状态重新排未来条目。
     */
    static synchronized boolean consumeMissedWake(Context c) {
        long now = System.currentTimeMillis();
        boolean missed = false;
        try {
            JSONArray entries = new JSONArray(prefs(c).getString("entries", "[]"));
            JSONArray kept = new JSONArray();
            for (int i = 0; i < entries.length(); i++) {
                JSONObject e = entries.optJSONObject(i);
                long at = e == null ? 0 : e.optLong("wakeAt", 0);
                if (at > now) kept.put(e);
                else if (at > 0 && now - at <= CATCH_UP_WINDOW_MS) {
                    // 补跑确认前不消费（残留 P1）：条目标记 missed 保留，
                    // FGS 被拒/通知被划掉后下次开机/Worker 还能补；JS
                    // 尝试上限（P2）：同一 missed 最多补跑尝试 3 次，
                    // 不再每小时重发通知到 24 小时；超限条目保留到
                    // 窗口过期清掉，留驻通知还在不无声丢。
                    if (e.optInt("catchUpAttempts", 0) < 3) missed = true;
                    e.put("missed", true);
                    kept.put(e);
                }
            }
            prefs(c).edit().putString("entries", kept.toString()).apply();
        } catch (Exception ignored) {}
        if (!missed) return false;
        // 节流：同一批 missed 一小时内只补跑尝试一次，不反复起服务。
        long last = prefs(c).getLong("lastCatchUpAt", 0);
        if (now - last < 60L * 60 * 1000) return false;
        // 真尝试才计数：给每条 missed 记一次尝试并落盘。
        try {
            JSONArray entries = new JSONArray(prefs(c).getString("entries", "[]"));
            for (int i = 0; i < entries.length(); i++) {
                JSONObject e = entries.optJSONObject(i);
                if (e != null && e.optBoolean("missed", false))
                    e.put("catchUpAttempts", e.optInt("catchUpAttempts", 0) + 1);
            }
            prefs(c).edit().putString("entries", entries.toString())
                .putLong("lastCatchUpAt", now).apply();
        } catch (Exception ignored) {
            prefs(c).edit().putLong("lastCatchUpAt", now).apply();
        }
        return true;
    }

    /** 闹钟到点先标记 missed 再起服务：FGS 被拒后 rearm 不清，补跑不丢。 */
    static synchronized void markDueMissed(Context c) {
        long now = System.currentTimeMillis();
        try {
            JSONArray entries = new JSONArray(prefs(c).getString("entries", "[]"));
            for (int i = 0; i < entries.length(); i++) {
                JSONObject e = entries.optJSONObject(i);
                if (e != null && e.optLong("wakeAt", 0) > 0 && e.optLong("wakeAt", 0) <= now)
                    e.put("missed", true);
            }
            prefs(c).edit().putString("entries", entries.toString()).apply();
        } catch (Exception ignored) {}
    }

    static synchronized boolean rearm(Context c) {
        AlarmManager am = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return false;
        // 总开关真关（原生闸写过且为关）闹钟全撤，条目保留待恢复，
        // 开机/Worker 重排不许把关掉的唤醒挂回来。没写过（升级前
        // 存量）不拿默认 false 当真关，照常重排。
        if (KeepAliveStore.masterKnown(c) && !KeepAliveStore.masterOn(c)) {
            am.cancel(pending(c));
            prefs(c).edit().remove("nextAt").apply();
            return false;
        }
        long now = System.currentTimeMillis(), earliest = 0;
        try {
            JSONArray entries = new JSONArray(prefs(c).getString("entries", "[]"));
            JSONArray kept = new JSONArray();
            for (int i = 0; i < entries.length(); i++) {
                JSONObject e = entries.optJSONObject(i);
                long at = e == null ? 0 : e.optLong("wakeAt", 0);
                if (at > now) {
                    kept.put(e);
                    if (earliest == 0 || at < earliest) earliest = at;
                } else if (e != null && e.optBoolean("missed", false)
                        && now - at <= CATCH_UP_WINDOW_MS) {
                    kept.put(e); // 待补跑条目 rearm 不清，等 JS schedule 确认
                }
            }
            // 过期条目顺手清掉：已触发/已补跑的不留在存储里反复被当错过。
            if (kept.length() != entries.length())
                prefs(c).edit().putString("entries", kept.toString()).apply();
        } catch (Exception ignored) {}
        if (earliest == 0) {
            am.cancel(pending(c));
            // 无未来条目时清掉过期 nextAt，状态面板不报一个已过去的时刻。
            prefs(c).edit().remove("nextAt").apply();
            return false;
        }
        if (canExact(c)) {
            am.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, earliest, pending(c));
        } else {
            // 无精确授权时降级为普通闹钟，仍由系统保管，不丢。
            am.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, earliest, pending(c));
        }
        prefs(c).edit().putLong("nextAt", earliest).apply();
        return true;
    }

    static synchronized void cancel(Context c) {
        AlarmManager am = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
        if (am != null) am.cancel(pending(c));
        prefs(c).edit().putString("entries", "[]").remove("nextAt").apply();
    }

    /** 只撤闹钟、保留条目：总开关关时用，恢复时 rearm/JS 重排挂回。 */
    static synchronized void cancelAlarmOnly(Context c) {
        AlarmManager am = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
        if (am != null) am.cancel(pending(c));
        prefs(c).edit().remove("nextAt").apply();
    }

    static long nextAt(Context c) { return prefs(c).getLong("nextAt", 0); }
}
