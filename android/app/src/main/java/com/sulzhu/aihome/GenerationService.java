package com.sulzhu.aihome;

import android.app.Notification;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.IntentFilter;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;
import android.util.Log;
import androidx.annotation.Nullable;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;

import org.json.JSONObject;

/**
 * Keeps an in-flight assistant generation alive when the WebView is backgrounded.
 * The existing WebView stream/tool loop remains the single execution path; this
 * foreground service raises process priority so switching apps or locking the
 * screen does not intentionally tear down that in-flight generation.
 */
public final class GenerationService extends Service {
    public static final String ACTION_START = "com.sulzhu.aihome.generation.START";
    public static final String ACTION_STOP = "com.sulzhu.aihome.generation.STOP";
    private static final int FOREGROUND_ID = 73001;
    private PowerManager.WakeLock wakeLock;
    // WakeLock 必须带超时：JS 被杀/释放路径漏掉时 CPU 不能被无限期占住。
    // 30 分钟足够一轮带工具生成；每次进度刷新 showOwner 会续期。
    private static final long WAKE_LOCK_TIMEOUT_MS = 30L * 60 * 1000;
    private static GenerationService active;
    private static boolean appVisible;
    private static final java.util.concurrent.ConcurrentHashMap<String, String> pendingStages = new java.util.concurrent.ConcurrentHashMap<>();
    private GenerationDesktopBubble desktopBubble;
    private String bubbleOwner;
    private final android.os.Handler main = new android.os.Handler(android.os.Looper.getMainLooper());
    private boolean showingCompletion;
    private final Runnable endCompletion = this::dismissCompletion;

    private void hideBubble() {
        bubbleOwner = null;
        if (desktopBubble != null) desktopBubble.hide();
    }

    private void scheduleCompletionDismiss() {
        if (!showingCompletion) return;
        main.removeCallbacks(endCompletion);
        main.postDelayed(endCompletion, desktopBubble != null && desktopBubble.isExpanded()
            ? GenerationProgress.EXPANDED_COMPLETION_MS : GenerationProgress.COMPLETION_MS);
    }

    private void dismissCompletion() {
        if (!showingCompletion) return;
        showingCompletion = false;
        main.removeCallbacks(endCompletion);
        hideBubble();
        if (owners.isEmpty()) stopSelf();
    }
    private boolean screenReceiverRegistered;
    private final BroadcastReceiver screenEvents = new BroadcastReceiver() {
        @Override public void onReceive(Context context, Intent intent) {
            if (desktopBubble == null || intent == null) return;
            if (Intent.ACTION_SCREEN_OFF.equals(intent.getAction())) {
                hideBubble();
                dismissCompletion();
            } else redrawOwner();
        }
    };
    // A short request can finish before the queued service start reaches onStartCommand.
    // Keep that stop until its matching owner has been registered and promoted.
    private static final java.util.Set<String> pendingStarts = java.util.concurrent.ConcurrentHashMap.newKeySet();
    private static final java.util.Set<String> cancelledStarts = java.util.concurrent.ConcurrentHashMap.newKeySet();

    static void expect(String owner) { if (owner != null && !owner.isEmpty()) pendingStarts.add(owner); }
    static void forget(String owner) {
        pendingStarts.remove(owner);
        cancelledStarts.remove(owner);
        pendingStages.remove(owner);
    }
    // Insertion order lets the notification return to the previous live
    // conversation when the latest generation finishes.
    private final java.util.LinkedHashMap<String, Intent> owners = new java.util.LinkedHashMap<>();

    // Called on the Android main thread, independently of the WebView lifecycle.
    static void setAppVisible(boolean visible) {
        if (appVisible == visible) return;
        appVisible = visible;
        if (active != null) active.redrawOwner();
    }

    static void updateProgress(String owner, String phase) {
        if (owner == null || owner.isEmpty()) return;
        String stage = GenerationProgress.normalize(phase);
        GenerationService service = active;
        Intent row = service == null ? null : service.owners.get(owner);
        if (row == null) {
            if (pendingStarts.contains(owner) && !cancelledStarts.contains(owner)) pendingStages.put(owner, stage);
            return;
        }
        if (stage.equals(row.getStringExtra("phase"))) return;
        row.putExtra("phase", stage);
        if (row == service.latestOwner()) service.showOwner(row);
    }

    private Intent latestOwner() {
        Intent latest = null;
        for (Intent current : owners.values()) latest = current;
        return latest;
    }

    private void redrawOwner() {
        Intent latest = latestOwner();
        if (latest != null) showOwner(latest);
        else if (appVisible) { hideBubble(); dismissCompletion(); }
    }

    static void release(String owner, boolean completed) {
        GenerationService service = active;
        if (owner == null || owner.isEmpty()) return;
        if (service == null || service.owners.remove(owner) == null) {
            pendingStages.remove(owner);
            if (pendingStarts.contains(owner)) cancelledStarts.add(owner);
            return;
        }
        if (service.owners.isEmpty()) {
            boolean keepBubble = GenerationProgress.showCompletion(completed, appVisible, owner, service.bubbleOwner)
                && service.desktopBubble != null && service.desktopBubble.complete();
            service.main.removeCallbacks(service.wakeLockRenew);
            service.releaseWakeLock();
            service.stopForeground(true);
            if (keepBubble) {
                service.showingCompletion = true;
                service.scheduleCompletionDismiss();
            } else {
                service.hideBubble();
                service.stopSelf();
            }
            Log.i("AiHome:gen", "fgs_stopped");
        } else {
            service.redrawOwner();
        }
    }

    // owners 非空时周期续期（残留 P1）：同阶段长工具回合超过 30 分钟
    // 不提前释放；owners 空了停续期并释放。
    private final Runnable wakeLockRenew = new Runnable() {
        @Override public void run() {
            if (owners.isEmpty()) { releaseWakeLock(); return; }
            acquireWakeLock();
            main.postDelayed(this, 10L * 60 * 1000);
        }
    };

    private void acquireWakeLock() {
        try {
            if (wakeLock == null) return;
            // 带超时获取/续期：已持有时先释放再带超时重获，重置超时时钟；
            // 任何释放路径漏掉，系统也会在超时后自动释放，不整夜耗电。
            if (wakeLock.isHeld()) wakeLock.release();
            wakeLock.acquire(WAKE_LOCK_TIMEOUT_MS);
        } catch (Exception ignored) { }
    }

    private void releaseWakeLock() {
        try {
            if (wakeLock != null && wakeLock.isHeld()) wakeLock.release();
        } catch (Exception ignored) { }
    }

    @Override public void onCreate() {
        super.onCreate();
        active = this;
        SystemNotifier.ensureGenerationChannel(this);
        desktopBubble = new GenerationDesktopBubble(this, this::scheduleCompletionDismiss);
        IntentFilter screenFilter = new IntentFilter(Intent.ACTION_SCREEN_OFF);
        screenFilter.addAction(Intent.ACTION_USER_PRESENT);
        try {
            ContextCompat.registerReceiver(this, screenEvents, screenFilter, ContextCompat.RECEIVER_NOT_EXPORTED);
            screenReceiverRegistered = true;
        } catch (RuntimeException ignored) { /* Stage changes also recheck the lock state. */ }
        // 锁屏后 CPU 可能休眠：partial wake lock 只阻止深度休眠，不点亮屏幕、不改后台网络架构。
        try {
            PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
            if (pm != null) {
                wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "aihome:generation");
                wakeLock.setReferenceCounted(false);
            }
        } catch (Exception ignored) { }
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent == null ? "" : intent.getAction();
        if (ACTION_STOP.equals(action)) {
            release(intent == null ? "" : intent.getStringExtra("messageId"), false);
            return START_NOT_STICKY;
        }
        String owner = intent == null ? "" : intent.getStringExtra("messageId");
        if (owner == null || owner.isEmpty()) {
            stopSelf(startId);
            return START_NOT_STICKY;
        }
        // A new live reply takes precedence over an old completion marker.
        showingCompletion = false;
        main.removeCallbacks(endCompletion);
        pendingStarts.remove(owner);
        String phase = pendingStages.remove(owner);
        Intent row = new Intent(intent);
        row.putExtra("phase", GenerationProgress.normalize(phase));
        boolean cancelled = cancelledStarts.remove(owner);
        if (cancelled) row.putExtra("liveUpdate", false);
        owners.remove(owner);
        owners.put(owner, row);
        showOwner(row);
        if (cancelled) release(owner, false);
        // The WebView owns the actual request. Recreating only this service
        // would show a stale “generating” notification without resuming it.
        return START_NOT_STICKY;
    }

    private void showOwner(Intent intent) {
        String assistant = intent == null ? "" : intent.getStringExtra("assistantName");
        if (assistant == null || assistant.trim().isEmpty()) assistant = "栖间";
        String assistantId = intent == null ? "" : intent.getStringExtra("assistantId");
        String conversationId = intent == null ? "" : intent.getStringExtra("conversationId");

        String stage = GenerationProgress.label(intent.getStringExtra("phase"));
        int contentFlags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) contentFlags |= PendingIntent.FLAG_IMMUTABLE;
        // 点击整条通知：回到 App 并切到正在生成的会话。
        Intent click = new Intent(this, MainActivity.class);
        click.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        click.putExtra(SystemNotifier.EXTRA_FROM_NOTIFICATION, true);
        try {
            JSONObject payload = new JSONObject();
            payload.put("assistantId", assistantId == null ? "" : assistantId);
            payload.put("conversationId", conversationId == null ? "" : conversationId);
            payload.put("kind", "generation");
            click.putExtra(SystemNotifier.EXTRA_PAYLOAD, payload.toString());
        } catch (Exception ignored) { }
        PendingIntent content = PendingIntent.getActivity(this, FOREGROUND_ID, click, contentFlags);

        Notification publicView = new NotificationCompat.Builder(this, SystemNotifier.GENERATION_CHANNEL_ID)
            .setSmallIcon(ThemeNotificationIcons.small(this))
            .setContentTitle("栖间正在回复")
            .setContentText(stage)
            .setOngoing(true)
            .build();
        NotificationCompat.Builder builder = new NotificationCompat.Builder(this, SystemNotifier.GENERATION_CHANNEL_ID)
            .setSmallIcon(ThemeNotificationIcons.small(this))
            .setContentTitle(assistant + " 正在回复")
            .setContentText(stage)
            .setContentIntent(content)
            .setShowWhen(false)
            .setProgress(0, 0, true)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPublicVersion(publicView)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setPriority(NotificationCompat.PRIORITY_LOW);
        android.graphics.Bitmap badge = ThemeNotificationIcons.accentBadge(this);
        if (badge != null) builder.setLargeIcon(badge);
        try {
            startForeground(FOREGROUND_ID, builder.build());
            acquireWakeLock();
            main.removeCallbacks(wakeLockRenew);
            main.postDelayed(wakeLockRenew, 10L * 60 * 1000);
            if (desktopBubble != null) {
                if (!appVisible && intent.getBooleanExtra("liveUpdate", false) && desktopBubble.show(intent.getStringExtra("messageId"), assistant, stage, click, assistantId, conversationId)) {
                    bubbleOwner = intent.getStringExtra("messageId");
                } else hideBubble();
            }
            Log.i("AiHome:gen", "fgs_started count=" + owners.size()
                + " wakelock=" + (wakeLock != null && wakeLock.isHeld()));
        } catch (RuntimeException error) {
            // OEM/Android policy can deny promotion after a successful start.
            // Do not crash the app (and its live stream) in that case.
            Log.w("AiHome:gen", "fgs_promotion_rejected " + error.getClass().getSimpleName());
            owners.clear();
            hideBubble();
            releaseWakeLock();
            stopSelf();
        }
    }

    // Android 15+ may exhaust the cumulative dataSync foreground allowance.
    // Stop rather than let the platform terminate the app for overstaying.
    @Override public void onTimeout(int startId, int fgsType) {
        stopForeground(STOP_FOREGROUND_REMOVE);
        stopSelf();
    }

    @Override public void onDestroy() {
        if (active == this) active = null;
        owners.clear();
        main.removeCallbacks(endCompletion);
        hideBubble();
        if (screenReceiverRegistered) { try { unregisterReceiver(screenEvents); } catch (RuntimeException ignored) { } }
        releaseWakeLock();
        stopForeground(true);
        super.onDestroy();
    }

    @Nullable @Override public IBinder onBind(Intent intent) { return null; }
}
