package com.sulzhu.aihome;

import android.content.ComponentName;
import android.content.Context;
import android.content.pm.PackageManager;
import android.os.Build;
import android.util.Log;

import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.util.ArrayList;

@CapacitorPlugin(name = "QijianThemeLauncher")
public class ThemeLauncherPlugin extends Plugin {
    private static final String DEFAULT_ALIAS = ".LauncherDefault";
    private static final String CRAYON_ALIAS = ".LauncherCrayon";
    private static final String RADIO_ALIAS = ".LauncherRadio";
    private static final String GINGERBREAD_ALIAS = ".LauncherGingerbread";

    private String pendingVariant;
    private boolean activityStopped;

    @Override
    protected synchronized void handleOnStart() {
        activityStopped = false;
    }

    @Override
    protected synchronized void handleOnStop() {
        activityStopped = true;
        applyWhenStopped();
    }

    @PluginMethod
    public synchronized void setVariant(PluginCall call) {
        String variant = call.getString("variant", "");
        if (!"default".equals(variant) && !"crayon".equals(variant) && !"radio".equals(variant) && !"gingerbread".equals(variant)) {
            call.reject("Unsupported launcher icon");
            return;
        }
        // A running task can be associated with the current launcher alias.
        // Some launchers remove that task when its alias is disabled even if
        // PackageManager is told not to kill the process. Queue the latest
        // choice; never invalidate the entry while the activity is visible.
        ThemeNotificationIcons.remember(getContext(), variant);
        pendingVariant = variant;
        boolean applied = applyWhenStopped();
        if (!applied && activityStopped) {
            call.reject("Launcher icon could not be switched");
            return;
        }
        call.resolve();
    }

    private boolean applyWhenStopped() {
        if (!activityStopped || pendingVariant == null) return false;
        try {
            applyVariant(pendingVariant);
            pendingVariant = null;
            return true;
        } catch (RuntimeException error) {
            Log.w("QijianThemeLauncher", "Launcher did not accept the icon change", error);
            return false;
        }
    }

    private void applyVariant(String variant) {
        Context context = getContext();
        PackageManager pm = context.getPackageManager();
        String pkg = context.getPackageName();
        String wanted = "crayon".equals(variant) ? CRAYON_ALIAS : "radio".equals(variant) ? RADIO_ALIAS : "gingerbread".equals(variant) ? GINGERBREAD_ALIAS : DEFAULT_ALIAS;
        String[] aliases = { wanted, DEFAULT_ALIAS, CRAYON_ALIAS, RADIO_ALIAS, GINGERBREAD_ALIAS };
        // Process the desired entry first on old launchers. Android 13+
        // applies all changed entries together, avoiding a gap or duplicates.
        var changed = new ArrayList<ComponentName>();
        var states = new ArrayList<Integer>();
        for (int i = 0; i < aliases.length; i++) {
            String alias = aliases[i];
            if (i > 0 && wanted.equals(alias)) continue;
            ComponentName component = new ComponentName(pkg, pkg + alias);
            int state = DEFAULT_ALIAS.equals(alias) && !wanted.equals(alias)
                ? PackageManager.COMPONENT_ENABLED_STATE_DISABLED
                : !DEFAULT_ALIAS.equals(alias) && wanted.equals(alias)
                    ? PackageManager.COMPONENT_ENABLED_STATE_ENABLED
                    : PackageManager.COMPONENT_ENABLED_STATE_DEFAULT;
            if (pm.getComponentEnabledSetting(component) != state) {
                changed.add(component);
                states.add(state);
            }
        }
        if (Build.VERSION.SDK_INT >= 33 && changed.size() > 1) {
            var changes = new ArrayList<PackageManager.ComponentEnabledSetting>();
            for (int i = 0; i < changed.size(); i++) {
                changes.add(new PackageManager.ComponentEnabledSetting(changed.get(i), states.get(i), PackageManager.DONT_KILL_APP));
            }
            pm.setComponentEnabledSettings(changes);
        } else {
            for (int i = 0; i < changed.size(); i++) {
                pm.setComponentEnabledSetting(changed.get(i), states.get(i), PackageManager.DONT_KILL_APP);
            }
        }
    }
}
