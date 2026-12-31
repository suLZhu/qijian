package com.sulzhu.aihome;

import android.content.Context;
import android.content.Intent;
import android.provider.Settings;
import android.os.Handler;
import android.os.Looper;
import androidx.webkit.WebViewFeature;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.lang.ref.WeakReference;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONObject;

@CapacitorPlugin(name = "QijianAutonomousLock")
public class AutonomousLockPlugin extends Plugin {
    private static volatile WeakReference<AutonomousLockPlugin> loaded = new WeakReference<>(null);

    private final Handler main = new Handler(Looper.getMainLooper());

    @Override public void load() { loaded = new WeakReference<>(this); }

    @Override protected void handleOnDestroy() {
        if (loaded.get() == this) loaded = new WeakReference<>(null);
    }

    private boolean supported() {
        return WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)
            && !getBridge().getConfig().isUsingLegacyBridge();
    }

    static void notifyObservation() {
        AutonomousLockPlugin plugin = loaded.get();
        if (plugin == null || !plugin.supported()) return;
        plugin.getBridge().triggerWindowJSEvent("qijian:autonomous-lock-observe");
    }

    /** Paint only: accept a complete, opaque palette via the existing main-frame-only bridge. */
    @PluginMethod public void setTheme(PluginCall call) {
        execute(() -> {
            boolean ok = supported() && AppLockPalette.save(getContext(), call.getData());
            call.resolve(new JSObject().put("ok", ok));
        });
    }

    private static java.util.List<String> sortedOwners(Context c) {
        java.util.List<String> owners = new java.util.ArrayList<>(AutonomousAppLock.owners(c));
        Collections.sort(owners);
        return owners;
    }

    @PluginMethod public void status(PluginCall call) {
        execute(() -> {
            if (!supported()) { call.reject("应用锁需要新版 Android System WebView"); return; }
            Context c = getContext();
            Set<String> selected;
            JSObject result;
            synchronized (AutonomousAppLock.class) {
                selected = AutonomousAppLock.packages(c);
                String locked = AutonomousAppLock.lockedPackage(c);
                String observed = AutonomousAppLock.observedPackage();
                String pkg = locked.isEmpty() ? observed : locked;
                boolean live = AppLockService.connected() && AutonomousAppLock.interactive(c) && locked.isEmpty();
                boolean eligible = live && AutonomousAppLock.eligible(c, observed);
                List<String> sorted = new ArrayList<>(selected);
                Collections.sort(sorted);
                JSObject byOwner = new JSObject();
                for (String owner : AutonomousAppLock.selectedOwners(c)) {
                    java.util.List<String> own = new ArrayList<>(AutonomousAppLock.packagesFor(c, owner));
                    Collections.sort(own);
                    byOwner.put(owner, new JSArray(own));
                }
                result = new JSObject().put("enabled", AutonomousAppLock.enabled(c))
                    .put("assistantId", AutonomousAppLock.assistant(c)).put("owners", new JSArray(sortedOwners(c)))
                    .put("packagesByOwner", byOwner).put("packages", new JSArray(sorted))
                    .put("pkg", pkg).put("eligible", eligible).put("lockedPkg", locked)
                    .put("session", live ? AutonomousAppLock.session() : "")
                    .put("foregroundSince", live ? AutonomousAppLock.foregroundSince() : 0L)
                    .put("lockedUntil", AutonomousAppLock.lockedUntil(c, locked))
                    .put("label", pkg.isEmpty() ? "" : AutonomousAppLock.label(c, pkg))
                    .put("hasPin", AppLockStore.hasPin(c)).put("accessibility", AppLockStore.accessibilityEnabled(c))
                    .put("usageAccess", AutonomousAppLock.usageAccess(c))
                    .put("lockOwner", AutonomousAppLock.lockOwner(c)).put("lockMessage", AutonomousAppLock.lockMessage(c))
                    .put("lockEmotion", AutonomousAppLock.lockEmotion(c)).put("playClicks", AutonomousAppLock.playClicks(c))
                    .put("playEnabled", AutonomousAppLock.playEnabled(c)).put("audit", AutonomousAppLock.auditJson(c))
                    .put("screenOffAt", c.getSharedPreferences("autonomy", Context.MODE_PRIVATE).getLong("screenOffAt", 0L))
                    .put("interactive", AutonomousAppLock.interactive(c));
            }
            if (Boolean.TRUE.equals(call.getBoolean("includeUsage", false))) {
                JSArray allowed = new JSArray();
                JSONArray apps = AppLockStore.apps(c);
                Set<String> target = new HashSet<>(selected);
                for (int n = 0; n < apps.length(); n++) {
                    JSONObject row = apps.optJSONObject(n);
                    if (row == null) continue;
                    String pkg = row.optString("pkg");
                    if (AutonomousAppLock.allowed(c, pkg)) allowed.put(pkg);
                    target.add(pkg);
                }
                result.put("allowedPackages", allowed);
                Map<String, Long> totals = AutonomousAppLock.todayUsage(c, target);
                JSArray usage = new JSArray();
                for (Map.Entry<String, Long> entry : totals.entrySet()) {
                    String pkg = entry.getKey();
                    if (entry.getValue() > 0L || selected.contains(pkg)) {
                        usage.put(new JSObject().put("pkg", pkg).put("label", AutonomousAppLock.label(c, pkg))
                            .put("usedMs", entry.getValue()));
                    }
                }
                result.put("usage", usage);
            }
            call.resolve(result);
        });
    }

    @PluginMethod public void configure(PluginCall call) {
        execute(() -> {
            if (!supported()) { finish(call, false, 0L); return; }
            JSArray raw = call.getArray("packages");
            Set<String> packages = new HashSet<>();
            if (raw != null) for (int i = 0; i < raw.length(); i++) {
                Object item = raw.opt(i);
                if (!(item instanceof String)) { finish(call, false, 0L); return; }
                packages.add((String) item);
            }
            boolean ok = AutonomousAppLock.configure(getContext(), call.getString("assistantId", ""), packages,
                Boolean.TRUE.equals(call.getBoolean("enabled", false)));
            finish(call, ok, 0L);
        });
    }

    @PluginMethod public void apply(PluginCall call) {
        main.post(() -> {
            if (!supported()) { finish(call, false, 0L); return; }
            String pkg = call.getString("pkg", "");
            Object value = call.getData().opt("minutes");
            int minutes = value instanceof Number ? ((Number) value).intValue() : 0;
            if (!(value instanceof Number) || ((Number) value).doubleValue() != minutes) {
                finish(call, false, 0L);
                return;
            }
            boolean ok = AppLockService.applyTemporary(getContext(), call.getString("assistantId", ""), pkg,
                call.getString("session", ""), minutes);
            if (ok) AutonomousAppLock.storeLockMessage(getContext(), call.getString("message", ""), call.getString("emotion",""), call.getString("reason",""));
            finish(call, ok, ok ? AutonomousAppLock.lockedUntil(getContext(), pkg) : 0L);
        });
    }

    @PluginMethod public void applyFromChat(PluginCall call) {
        main.post(() -> {
            Object value = call.getData().opt("minutes");
            int minutes = value instanceof Number ? ((Number) value).intValue() : 0;
            boolean ok = supported() && value instanceof Number && ((Number) value).doubleValue() == minutes
                && AutonomousAppLock.applyFromChat(getContext(), call.getString("assistantId", ""),
                    call.getString("app", ""), minutes);
            if (ok) AutonomousAppLock.storeLockMessage(getContext(), call.getString("message",""), call.getString("emotion",""), call.getString("reason",""));
            finish(call, ok, 0L);
        });
    }

    @PluginMethod public void release(PluginCall call) {
        execute(() -> finish(call, supported() &&
            AutonomousAppLock.release(getContext(), call.getString("assistantId", ""), call.getString("pkg", "")), 0L));
    }

    @PluginMethod public void openUsageSettings(PluginCall call) {
        main.post(() -> {
            try {
                if (!supported()) { finish(call, false, 0L); return; }
                getContext().startActivity(new Intent(Settings.ACTION_USAGE_ACCESS_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
                finish(call, true, 0L);
            } catch (Exception e) { finish(call, false, 0L); }
        });
    }

    @PluginMethod public void setPlayProfile(PluginCall call) {
        execute(() -> {
            AutonomousAppLock.setPlayProfile(getContext(), call.getString("assistantId",""), call.getString("name",""),
                call.getString("avatar",""), call.getString("face",""), call.getString("emotion",""));
            if (call.getData().has("playEnabled")) AutonomousAppLock.setPlayEnabled(getContext(), Boolean.TRUE.equals(call.getBoolean("playEnabled", false)));
            if (call.getData().has("callName")) AutonomousAppLock.setCallName(getContext(), call.getString("callName",""));
            finish(call, supported(), 0L);
        });
    }

    @PluginMethod public void consumeLockEvent(PluginCall call) {
        execute(() -> {
            String raw = AutonomousAppLock.consumeLockEvent(getContext());
            JSObject result = new JSObject().put("ok", true);
            if (!raw.isEmpty()) { try { result.put("event", new JSObject(raw)); } catch (Exception ignored) {} }
            call.resolve(result);
        });
    }

    private static void finish(PluginCall call, boolean ok, long until) {
        call.resolve(new JSObject().put("ok", ok).put("lockedUntil", until));
    }
}
