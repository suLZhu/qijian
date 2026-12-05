package com.sulzhu.aihome;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Iterator;
import java.util.List;

/** 系统通知去重与待消费通知点击的私有存储。 */
final class SystemStore {
    private static final String PREFS = "aihome.system";
    private static final String K_DELIVERED = "delivered";
    private static final String K_PENDING_OPEN = "pendingOpen";

    private static final long DELIVERED_TTL = 7L * 24 * 60 * 60 * 1000;
    private static final int MAX_DELIVERED = 400;

    private SystemStore() { }

    private static SharedPreferences prefs(Context c) {
        return c.getApplicationContext().getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private static String get(Context c, String key, String fallback) {
        try { return prefs(c).getString(key, fallback); } catch (Exception e) { return fallback; }
    }

    private static void put(Context c, String key, String value) {
        try { prefs(c).edit().putString(key, value).apply(); } catch (Exception ignored) { }
    }

    private static JSONObject delivered(Context c) {
        try { return new JSONObject(get(c, K_DELIVERED, "{}")); }
        catch (Exception e) { return new JSONObject(); }
    }

    static boolean wasDelivered(Context c, String key) {
        return key != null && !key.isEmpty() && delivered(c).has(key);
    }

    static List<String> deliveredKeys(Context c) {
        JSONObject all = delivered(c);
        List<String> out = new ArrayList<>();
        Iterator<String> it = all.keys();
        while (it.hasNext()) out.add(it.next());
        return out;
    }


    /** 带 TTL 与上限的去重集合：重启 / 反复恢复前台后仍能压住重复通知。 */
    static void addDelivered(Context c, String key) {
        if (key == null || key.isEmpty()) return;
        long now = System.currentTimeMillis();
        JSONObject all = delivered(c);
        JSONObject fresh = new JSONObject();
        Iterator<String> it = all.keys();
        while (it.hasNext()) {
            String k = it.next();
            long t = all.optLong(k, 0);
            if (t > now - DELIVERED_TTL) {
                try { fresh.put(k, t); } catch (Exception ignored) { }
            }
        }
        try { fresh.put(key, now); } catch (Exception ignored) { }
        // 只保留最近的 MAX_DELIVERED 条，避免快照无限膨胀。
        if (fresh.length() > MAX_DELIVERED) {
            List<String> keys = new ArrayList<>();
            Iterator<String> ki = fresh.keys();
            while (ki.hasNext()) keys.add(ki.next());
            // 按时间戳升序，丢掉最旧的一批；key 本身是稳定 ID，无需排序稳定性。
            java.util.Collections.sort(keys, (a, b) -> Long.compare(fresh.optLong(a), fresh.optLong(b)));
            int drop = fresh.length() - MAX_DELIVERED;
            for (int i = 0; i < drop && i < keys.size(); i++) fresh.remove(keys.get(i));
        }
        put(c, K_DELIVERED, fresh.toString());
    }

    static void setPendingOpen(Context c, JSONObject payload) {
        put(c, K_PENDING_OPEN, payload == null ? "" : payload.toString());
    }

    /** 取出即清空：一次点击只会被路由一次。 */
    static String takePendingOpen(Context c) {
        String raw = get(c, K_PENDING_OPEN, "");
        if (!raw.isEmpty()) put(c, K_PENDING_OPEN, "");
        return raw;
    }
}
