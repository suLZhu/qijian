package com.sulzhu.aihome;

import android.content.ComponentName;
import android.content.Context;
import android.content.pm.PackageManager;
import android.os.Build;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.util.Arrays;

@CapacitorPlugin(name = "QijianThemeLauncher")
public class ThemeLauncherPlugin extends Plugin {
    private static final String DEFAULT_ALIAS = ".LauncherDefault";
    private static final String CRAYON_ALIAS = ".LauncherCrayon";

    @PluginMethod
    public synchronized void setVariant(PluginCall call) {
        String variant = call.getString("variant", "");
        if (!"default".equals(variant) && !"crayon".equals(variant)) {
            call.reject("Unsupported launcher icon");
            return;
        }
        Context context = getContext();
        PackageManager pm = context.getPackageManager();
        String pkg = context.getPackageName();
        ComponentName original = new ComponentName(pkg, pkg + DEFAULT_ALIAS);
        ComponentName crayon = new ComponentName(pkg, pkg + CRAYON_ALIAS);
        boolean wantsCrayon = "crayon".equals(variant);
        ComponentName visible = wantsCrayon ? crayon : original;
        ComponentName hidden = wantsCrayon ? original : crayon;
        int visibleState = wantsCrayon ? PackageManager.COMPONENT_ENABLED_STATE_ENABLED
            : PackageManager.COMPONENT_ENABLED_STATE_DEFAULT;
        int hiddenState = wantsCrayon ? PackageManager.COMPONENT_ENABLED_STATE_DISABLED
            : PackageManager.COMPONENT_ENABLED_STATE_DEFAULT;
        try {
            boolean updateVisible = pm.getComponentEnabledSetting(visible) != visibleState;
            boolean updateHidden = pm.getComponentEnabledSetting(hidden) != hiddenState;
            if (updateVisible && updateHidden && Build.VERSION.SDK_INT >= 33) {
                // Finish both changes in one package transaction on Android 13+.
                pm.setComponentEnabledSettings(Arrays.asList(
                    new PackageManager.ComponentEnabledSetting(visible, visibleState, PackageManager.DONT_KILL_APP),
                    new PackageManager.ComponentEnabledSetting(hidden, hiddenState, PackageManager.DONT_KILL_APP)
                ));
            } else {
                // Activate first on older releases so there is never a gap with no live entry.
                if (updateVisible) pm.setComponentEnabledSetting(visible, visibleState, PackageManager.DONT_KILL_APP);
                if (updateHidden) pm.setComponentEnabledSetting(hidden, hiddenState, PackageManager.DONT_KILL_APP);
            }
            call.resolve();
        } catch (RuntimeException error) {
            call.reject("Launcher icon could not be switched", error);
        }
    }
}
