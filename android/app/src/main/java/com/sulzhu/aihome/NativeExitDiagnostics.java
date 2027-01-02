package com.sulzhu.aihome;

import android.app.ActivityManager;
import android.app.ApplicationExitInfo;
import android.content.Context;
import android.os.Build;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** Read only this app's bounded OS exit history; do not collect traces or other apps. */
final class NativeExitDiagnostics {
    private NativeExitDiagnostics() {}
    static final int LIMIT = 12;

    static JSONObject read(Context context) {
        JSONObject result = new JSONObject();
        JSONArray rows = new JSONArray();
        try {
            result.put("rows", rows);
            if (Build.VERSION.SDK_INT < 30) {
                result.put("status", "unsupported");
                return result;
            }
            ActivityManager manager = context.getSystemService(ActivityManager.class);
            if (manager == null) {
                result.put("status", "unavailable");
                return result;
            }
            for (ApplicationExitInfo info : manager.getHistoricalProcessExitReasons(
                    context.getPackageName(), 0, LIMIT)) {
                if (info == null || rows.length() >= LIMIT) continue;
                // Only fixed numeric fields; no trace, descriptions or chat content.
                JSONObject row = new JSONObject();
                row.put("at", info.getTimestamp());
                row.put("reason", info.getReason());
                row.put("status", info.getStatus());
                row.put("importance", info.getImportance());
                row.put("pssKb", info.getPss());
                row.put("rssKb", info.getRss());
                rows.put(row);
            }
            result.put("status", "ok");
        } catch (RuntimeException | JSONException error) {
            try { result.put("status", "unavailable"); } catch (JSONException ignored) {}
        }
        return result;
    }
}
