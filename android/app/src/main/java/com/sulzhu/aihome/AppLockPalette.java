package com.sulzhu.aihome;

import android.content.Context;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.content.res.ColorStateList;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import androidx.core.graphics.ColorUtils;
import java.util.Arrays;
import java.util.regex.Pattern;
import org.json.JSONObject;

/** App-local snapshot shared by the offline PIN gate and app-owned native dialogs.
 * Keep the existing preference file and role names readable across upgrades. */
final class AppLockPalette {
    private static final String PREFS = "qijian.applock.palette.v1";
    private static final String[] ROLES = {"background", "surface", "text", "muted", "line", "accent", "danger"};
    private static final int[] DEFAULT_COLORS = {
        R.color.qijian_native_background, R.color.qijian_native_surface, R.color.qijian_native_text,
        R.color.qijian_native_muted, R.color.qijian_native_line, R.color.qijian_native_accent, R.color.qijian_native_danger
    };
    private static final Pattern OPAQUE_RGB = Pattern.compile("^#[0-9a-fA-F]{6}$");

    private static final Pattern CSS_RGBA = Pattern.compile("^#[0-9a-fA-F]{8}$");

    final int background, surface, text, muted, line, accent, danger;
    final int panel, scrim;
    private final int[] roles;
    final boolean motif;
    final float motifOpacity;

    private AppLockPalette(int[] roles, boolean motif, float motifOpacity, int panel, int scrim) {
        this.panel = panel;
        this.scrim = scrim;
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
        AppLockPalette fallback = defaults(context);
        if (!prefs.contains(ROLES[0])) return fallback;
        int[] colors = new int[ROLES.length];
        try {
            for (int n = 0; n < ROLES.length; n++) {
                colors[n] = prefs.getInt(ROLES[n], fallback.roles[n]);
                if (Color.alpha(colors[n]) != 255) return fallback;
            }
            float opacity = prefs.getFloat("motifOpacity", .66f);
            if (Float.isNaN(opacity) || opacity < 0f || opacity > 1f) opacity = .66f;
            int panel = prefs.getInt("panel", colors[1]);
            if (Color.alpha(panel) != 255) panel = colors[1];
            int scrim = prefs.getInt("scrim", fallback.scrim);
            return new AppLockPalette(colors, prefs.getBoolean("motif", false), opacity, panel, scrim);
        } catch (ClassCastException invalidDiskValue) {
            return fallback;
        }
    }

    private static AppLockPalette defaults(Context context) {
        int[] colors = new int[ROLES.length];
        for (int n = 0; n < colors.length; n++) colors[n] = context.getColor(DEFAULT_COLORS[n]);
        return new AppLockPalette(colors, false, .66f, colors[1], context.getColor(R.color.qijian_native_scrim));
    }

    static boolean save(Context context, JSONObject data) {
        // Optional native dialog tokens preserve older Web bundles and old preference snapshots.
        if (data == null || data.length() != ROLES.length + (data.has("motif") ? 1 : 0)
                + (data.has("motifOpacity") ? 1 : 0) + (data.has("panel") ? 1 : 0)
                + (data.has("scrim") ? 1 : 0)) return false;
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
        Object panelValue = data.opt("panel");
        if (data.has("panel") && (!(panelValue instanceof String) || !OPAQUE_RGB.matcher((String) panelValue).matches())) return false;
        int panel = panelValue == null ? colors[1] : Color.parseColor((String) panelValue);
        Object scrimValue = data.opt("scrim");
        if (data.has("scrim") && (!(scrimValue instanceof String) || !CSS_RGBA.matcher((String) scrimValue).matches())) return false;
        // Canvas serializes #RRGGBBAA; Android Color uses AARRGGBB.
        long rgba = scrimValue == null ? 0L : Long.parseLong(((String) scrimValue).substring(1), 16);
        int scrim = scrimValue == null ? context.getColor(R.color.qijian_native_scrim)
                : (int) ((rgba & 0xffL) << 24 | rgba >>> 8);

        AppLockPalette updated = new AppLockPalette(colors, Boolean.TRUE.equals(motif), (float) opacity, panel, scrim);
        SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        if (prefs.contains(ROLES[0]) && prefs.contains("panel") == data.has("panel")
                && prefs.contains("scrim") == data.has("scrim") && updated.sameAs(load(context))) return true;
        SharedPreferences.Editor edit = prefs.edit().putBoolean("motif", updated.motif).putFloat("motifOpacity", updated.motifOpacity);
        for (int n = 0; n < ROLES.length; n++) edit.putInt(ROLES[n], colors[n]);
        if (data.has("panel")) edit.putInt("panel", panel); else edit.remove("panel");
        if (data.has("scrim")) edit.putInt("scrim", scrim); else edit.remove("scrim");
        return edit.commit(); // Called on Capacitor's plugin executor, not the UI thread.
    }

    boolean sameAs(AppLockPalette existing) {
        return existing != null && panel == existing.panel && scrim == existing.scrim
                && motif == existing.motif && motifOpacity == existing.motifOpacity && Arrays.equals(roles, existing.roles);
    }

    GradientDrawable panelOutline(int radius, int lineWidth, boolean primary) {
        GradientDrawable shape = new GradientDrawable();
        shape.setColor(panel);
        shape.setCornerRadius(radius);
        shape.setStroke(lineWidth, primary ? accent : line);
        return shape;
    }

    RippleDrawable panelAction(int radius, int lineWidth, boolean primary) {
        ColorStateList ripple = ColorStateList.valueOf(ColorUtils.setAlphaComponent(text, 30));
        return new RippleDrawable(ripple, panelOutline(radius, lineWidth, primary), null);
    }

    int behindScrim() { return ColorUtils.compositeColors(scrim, background); }

    /** Never let a custom theme make the native screen unreadable. */
    static int readable(int ink, int paper) {
        float light = Color.luminance(ink);
        float dark = Color.luminance(paper);
        if ((Math.max(light, dark) + .05f) / (Math.min(light, dark) + .05f) >= 4.5f) return ink;
        return dark > .179f ? Color.BLACK : Color.WHITE;
    }
}
