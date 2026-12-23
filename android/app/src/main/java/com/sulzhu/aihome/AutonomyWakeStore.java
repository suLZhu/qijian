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
        prefs(c).edit().putString("entries", entries == null ? "[]" : entries.toString()).apply();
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
                else if (at > 0 && now - at <= CATCH_UP_WINDOW_MS) missed = true;
            }
            if (kept.length() != entries.length())
                prefs(c).edit().putString("entries", kept.toString()).apply();
        } catch (Exception ignored) {}
        return missed;
    }

    static synchronized boolean rearm(Context c) {
        AlarmManager am = (AlarmManager) c.getSystemService(Context.ALARM_SERVICE);
        if (am == null) return false;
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

    static long nextAt(Context c) { return prefs(c).getLong("nextAt", 0); }
}
