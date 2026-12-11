package com.sulzhu.aihome;

import android.content.Context;
import android.graphics.Bitmap;
import android.graphics.Canvas;
import android.graphics.drawable.Drawable;

import androidx.core.content.ContextCompat;

/** Theme choices for notifications follow the global theme immediately.
 * They are independent of the deferred launcher alias and system masking. */
final class ThemeNotificationIcons {
    private static final String PREFS = "qijian.global.theme";
    private static final String KEY = "launcher_variant";

    private ThemeNotificationIcons() {}

    static void remember(Context context, String variant) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(KEY, variant).apply();
    }

    private static String variant(Context context) {
        return context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, "default");
    }

    static int small(Context context) {
        switch (variant(context)) {
            case "crayon": return R.drawable.ic_stat_crayon;
            case "radio": return R.drawable.ic_stat_radio;
            case "gingerbread": return R.drawable.ic_stat_gingerbread;
            default: return R.drawable.ic_stat_aihome;
        }
    }

    static int desktopBubble(Context context) {
        switch (variant(context)) {
            case "crayon": return R.mipmap.ic_launcher_crayon;
            case "radio": return R.mipmap.ic_launcher_radio;
            case "gingerbread": return R.mipmap.ic_launcher_gingerbread;
            default: return R.mipmap.ic_launcher;
        }
    }

    static Bitmap accentBadge(Context context) {
        int resource;
        switch (variant(context)) {
            case "crayon": resource = R.mipmap.ic_launcher_crayon; break;
            case "radio": resource = R.mipmap.ic_launcher_radio; break;
            case "gingerbread": resource = R.mipmap.ic_launcher_gingerbread; break;
            default: return null;
        }
        try {
            Drawable image = ContextCompat.getDrawable(context, resource);
            if (image == null) return null;
            final int size = Math.min(192, Math.max(48, Math.round(54 * context.getResources().getDisplayMetrics().density)));
            Bitmap bitmap = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888);
            image.setBounds(0, 0, size, size);
            image.draw(new Canvas(bitmap));
            return bitmap;
        } catch (RuntimeException error) {
            return null; // optional decoration must never stop delivery
        }
    }
}
