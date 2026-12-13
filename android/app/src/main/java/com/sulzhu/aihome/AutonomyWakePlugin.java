package com.sulzhu.aihome;

import android.content.Intent;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import org.json.JSONArray;

@CapacitorPlugin(name = "AutonomyWake")
public class AutonomyWakePlugin extends Plugin {

    @PluginMethod public void schedule(PluginCall call) {
        JSONArray entries = call.getArray("entries");
        boolean scheduled = AutonomyWakeStore.schedule(getContext(), entries);
        AutonomyWakeWorker.enqueue(getContext());
        call.resolve(new JSObject()
            .put("scheduled", scheduled)
            .put("exact", AutonomyWakeStore.canExact(getContext()))
            .put("nextAt", AutonomyWakeStore.nextAt(getContext())));
    }

    @PluginMethod public void cancel(PluginCall call) {
        AutonomyWakeStore.cancel(getContext());
        call.resolve(new JSObject().put("scheduled", false));
    }

    @PluginMethod public void status(PluginCall call) {
        call.resolve(new JSObject()
            .put("exact", AutonomyWakeStore.canExact(getContext()))
            .put("nextAt", AutonomyWakeStore.nextAt(getContext())));
    }

    @PluginMethod public void openExactAlarmSettings(PluginCall call) {
        if (Build.VERSION.SDK_INT >= 31) {
            try {
                Intent intent = new Intent(Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM,
                    Uri.parse("package:" + getContext().getPackageName()))
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(intent);
            } catch (Exception ignored) {}
        }
        call.resolve(new JSObject().put("exact", AutonomyWakeStore.canExact(getContext())));
    }
}
