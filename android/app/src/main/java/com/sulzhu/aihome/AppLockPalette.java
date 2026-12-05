package com.sulzhu.aihome;

import android.content.Context;
import android.content.SharedPreferences;
import android.graphics.Color;
import java.util.Arrays;
import java.util.regex.Pattern;
import org.json.JSONObject;

/** App-local snapshot of Web design tokens for the offline, native PIN gate. */
final class AppLockPalette {
    private static final String PREFS = "qijian.applock.palette.v1";
    private static final String[] ROLES = {"background", "surface", "text", "muted", "line", "accent", "danger"};
    private static final int[] BASELINE = {0xfff7f3ec, 0xfffffaf4, 0xff2f2a25, 0xff70645a, 0xffd4c8b8, 0xffa5785b, 0xff963e36};
    private static final Pattern OPAQUE_RGB = Pattern.compile("^#[0-9a-fA-F]{6}$");

    final int background, surface, text, muted, line, accent, danger;
    private final int[] roles;
    final boolean motif;
    final float motifOpacity;

    private AppLockPalette(int[] roles, boolean motif, float motifOpacity) {
        this.motifOpacity = motifOpacity;
        this.motif = motif && motifOpacity > 0f;
        this.roles = roles;
        background = roles[0];
        surface = roles[1];
        text = roles[2];
        muted = roles[3];
        line = roles[4];
        accent = roles[5];
        danger = roles[6];
    }

    static AppLockPalette load(Context context) {
        SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        int[] colors = new int[ROLES.length];
        try {
            for (int n = 0; n < ROLES.length; n++) {
                colors[n] = prefs.getInt(ROLES[n], BASELINE[n]);
                if (Color.alpha(colors[n]) != 255) return new AppLockPalette(BASELINE, false, .66f);
            }
            float opacity = prefs.getFloat("motifOpacity", .66f);
            if (Float.isNaN(opacity) || opacity < 0f || opacity > 1f) opacity = .66f;
            return new AppLockPalette(colors, prefs.getBoolean("motif", false), opacity);
        } catch (ClassCastException invalidDiskValue) {
            return new AppLockPalette(BASELINE, false, .66f);
        }
    }

    static boolean save(Context context, JSONObject data) {
        if (data == null || data.length() != ROLES.length + (data.has("motif") ? 1 : 0)
                + (data.has("motifOpacity") ? 1 : 0)) return false;
        Object motif = data.opt("motif");
        if (data.has("motif") && !(motif instanceof Boolean)) return false;
        Object rawOpacity = data.opt("motifOpacity");
        if (data.has("motifOpacity") && !(rawOpacity instanceof Number)) return false;
        double opacity = rawOpacity instanceof Number ? ((Number) rawOpacity).doubleValue() : .66;
        if (Double.isNaN(opacity) || opacity < 0 || opacity > 1) return false;
        int[] colors = new int[ROLES.length];
        for (int n = 0; n < ROLES.length; n++) {
            Object value = data.opt(ROLES[n]);
            if (!(value instanceof String) || !OPAQUE_RGB.matcher((String) value).matches()) return false;
            colors[n] = (int) (0xff000000L | Long.parseLong(((String) value).substring(1), 16));
        }
        AppLockPalette updated = new AppLockPalette(colors, Boolean.TRUE.equals(motif), (float) opacity);
        SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        if (prefs.contains(ROLES[0]) && updated.sameAs(load(context))) return true;
        SharedPreferences.Editor edit = prefs.edit().putBoolean("motif", updated.motif).putFloat("motifOpacity", updated.motifOpacity);
        for (int n = 0; n < ROLES.length; n++) edit.putInt(ROLES[n], colors[n]);
        return edit.commit(); // Called on Capacitor's plugin executor, not the UI thread.
    }

    boolean sameAs(AppLockPalette existing) {
        return existing != null && motif == existing.motif && motifOpacity == existing.motifOpacity && Arrays.equals(roles, existing.roles);
    }

    /** Never let a custom theme make the protected screen unreadable. */
    static int readable(int ink, int paper) {
        float light = Color.luminance(ink);
        float dark = Color.luminance(paper);
        if ((Math.max(light, dark) + .05f) / (Math.min(light, dark) + .05f) >= 4.5f) return ink;
        return dark > .179f ? Color.BLACK : Color.WHITE;
    }
}
