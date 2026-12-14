package com.sulzhu.aihome;

import android.accessibilityservice.AccessibilityService;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.os.Handler;
import android.os.Looper;
import android.view.accessibility.AccessibilityEvent;
import java.lang.ref.WeakReference;

/** Only listens for foreground package transitions, without fetching the window tree or content. */
public class AppLockService extends AccessibilityService {
    private static volatile WeakReference<AppLockService> active = new WeakReference<>(null);
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Runnable observePulse = new Runnable() {
        @Override public void run() {
            String pkg = AutonomousAppLock.observedPackage();
            if (pkg.isEmpty() || !AutonomousAppLock.interactive(AppLockService.this)) return;
            if (AutonomousAppLock.eligible(AppLockService.this, pkg)) AutonomousLockPlugin.notifyObservation();
            main.postDelayed(this, 60_000L);
        }
    };
    private final BroadcastReceiver screenOff = new BroadcastReceiver() {
        @Override public void onReceive(Context context, Intent intent) {
            AutonomousAppLock.clearObservation();
            context.getSharedPreferences("autonomy", Context.MODE_PRIVATE).edit().putLong("screenOffAt", System.currentTimeMillis()).apply();
            main.removeCallbacks(observePulse);
        }
    };
    private boolean receiverRegistered;

    @Override protected void onServiceConnected() {
        super.onServiceConnected();
        active = new WeakReference<>(this);
        if (!receiverRegistered) {
            registerReceiver(screenOff, new IntentFilter(Intent.ACTION_SCREEN_OFF));
            receiverRegistered = true;
        }
    }

    static boolean connected() { return active.get() != null; }

    static boolean applyTemporary(Context context, String owner, String pkg, String session, int minutes) {
        AppLockService service = active.get();
        if (service == null || !AutonomousAppLock.apply(context, owner, pkg, session, minutes)) return false;
        // Called by the bridge on the main thread so pending native foreground events cannot race across a worker hop.
        if (service.showIfBlocked(pkg)) return true;
        AutonomousAppLock.release(context, owner, pkg);
        return false;
    }

    @Override
    public void onAccessibilityEvent(AccessibilityEvent event) {
        if (event == null || event.getEventType() != AccessibilityEvent.TYPE_WINDOW_STATE_CHANGED) return;
        CharSequence name = event.getPackageName();
        String pkg = name == null ? "" : name.toString();
        String before = AutonomousAppLock.observedPackage();
        AutonomousAppLock.observe(this, pkg);
        String now = AutonomousAppLock.observedPackage();
        if (!before.equals(now)) {
            main.removeCallbacks(observePulse);
            if (!now.isEmpty()) main.postDelayed(observePulse, AutonomousAppLock.MIN_FOREGROUND + 50L);
        }
        if (pkg.isEmpty() || getPackageName().equals(pkg) || "com.android.systemui".equals(pkg)) return;
        showIfBlocked(pkg);
    }

    static boolean manualBlocked(Context context, String pkg) {
        return AppLockStore.isLocked(context, pkg) && AppLockStore.unlockedUntil(context, pkg) <= System.currentTimeMillis();
    }

    private boolean showIfBlocked(String pkg) {
        if (!AutonomousAppLock.interactive(this)) return false;
        if (!manualBlocked(this, pkg) && AutonomousAppLock.remaining(this, pkg) <= 0L) return false;
        try {
            Intent i = new Intent(this, AppLockActivity.class);
            i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
            i.putExtra("pkg", pkg);
            startActivity(i);
            return true;
        } catch (Exception ignored) { return false; }
    }

    @Override public void onInterrupt() {
        AutonomousAppLock.clearObservation();
        main.removeCallbacks(observePulse);
    }

    @Override public void onDestroy() {
        onInterrupt();
        if (active.get() == this) active = new WeakReference<>(null);
        if (receiverRegistered) unregisterReceiver(screenOff);
        super.onDestroy();
    }
}
