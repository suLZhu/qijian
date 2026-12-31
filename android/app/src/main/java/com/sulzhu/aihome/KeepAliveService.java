package com.sulzhu.aihome;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import androidx.core.app.NotificationCompat;
import java.lang.ref.WeakReference;

/**
 * 保活无球版：只剩常驻前台服务（specialUse 型）+ 到点精确闹钟拉起
 * 执行（AutonomyWake 那条已有路径）。没有悬浮小窗、没有任何悬浮层，
 * 绝不搞看不见挡触摸的东西（顾惟被透明底框挡半屏坑过，下令删球）。
 *
 * 克制口径（他说不想耗电就关掉）：
 * - 不持 WakeLock、不轮询、不做周期工作，耗电只剩常驻本身。
 * - 关入口两处：通知栏「关掉保活」与设置页开关，关了服务真停、
 *   到点拉起执行撤掉（闹钟退回只留通知点开补跑；总开关都关才
 *   闹钟全撤）。解锁永远不拦（这里不碰应用锁任何路径）。
 * - START_NOT_STICKY：仍被系统/厂商杀掉不靠粘性重启冒充复活，
 *   状态如实报「被杀了」；到点闹钟会拉起进程执行并按开关恢复
 *   本服务，拉不起/执行不了留通知明示，不假装。
 * - 开机/更新后服务先于页面起来时 uiSeen=false，文案明说要打开
 *   一次栖间才真保活，不拿空壳服务冒充他们醒得来。
 *
 * 启停串行化（快速连拨竞态）：所有闸门写入与生命周期对齐都过
 * KeepAliveStore 的同一把锁，启动带代次号。异步启动还没送达就关，
 * 不 stopService 去取消在途启动（那会让 startForegroundService 的
 * 升前台时限无人认领、超时崩 app），而是等它送达后在
 * onStartCommand 里先升前台再停；过期代次的启动只停自己那一份
 * （stopSelf(startId)），不误杀后来新开的服务。失败账只在真升
 * 前台成功后清，开关拨动本身不清账，不误报被杀。
 */
public class KeepAliveService extends Service {
    static final String ACTION_STOP = "com.sulzhu.aihome.keepalive.STOP";
    static final String ACTION_REASSERT = "com.sulzhu.aihome.keepalive.REASSERT";
    static final String EXTRA_GENERATION = "generation";
    private static final int ID = 74103;
    private static final String CHANNEL = "keep-alive";
    private static volatile boolean running = false;
    private static volatile long startedAt = 0L;
    private static volatile boolean uiSeen = false;
    // 已投递、还没送达 onStartCommand 的启动代次（0=没有在途启动）。
    private static volatile long pendingGeneration = 0L;
    private static WeakReference<KeepAliveService> current = new WeakReference<>(null);

    static boolean isRunning() { return running; }
    static long startedAt() { return startedAt; }
    static boolean uiSeen() { return uiSeen; }
    static long pendingGeneration() { return pendingGeneration; }
    static void markPending(long generation) { pendingGeneration = generation; }
    static void clearPending(long generation) {
        if (pendingGeneration == generation) pendingGeneration = 0L;
    }

    /** 页面真打开过（MainActivity onResume / 设置桥调用）：JS 活着的证据。 */
    static void markUiSeen() { uiSeen = true; }

    /**
     * 真停（调用方须持 KeepAliveStore 锁）：停服务并撤常驻通知。
     * 在途启动还没送达时不在这里停——送达后 onStartCommand 按闸门
     * 先升前台再停，时限有人认领。停失败如实记账并保留 running 与
     * 通知，状态文案看实际 running 说话，不撒谎报「全停」。
     * 返回是否已确认停下（或本就没在跑且无在途启动）。
     */
    static boolean stopNow(Context context) {
        if (!running && pendingGeneration != 0L) return false; // 等送达自停
        KeepAliveService service = current.get();
        boolean stopped = true;
        if (service != null) {
            try {
                service.stopForeground(STOP_FOREGROUND_REMOVE);
                service.stopSelf();
            } catch (RuntimeException failure) {
                stopped = false;
            }
        }
        try {
            boolean wasRunning = context.stopService(
                new Intent(context, KeepAliveService.class));
            // 实例还在却说没停掉 = 停机失败；实例已没了 wasRunning
            // 为 false 是正常（本就没在跑），不算失败。
            if (!wasRunning && service != null && running) stopped = false;
        } catch (RuntimeException failure) {
            stopped = false;
        }
        if (stopped) {
            NotificationManager nm = context.getSystemService(NotificationManager.class);
            if (nm != null) nm.cancel(ID);
            running = false;
            startedAt = 0L;
        } else {
            KeepAliveStore.recordError(context,
                "保活没停下来，服务还在跑。再关一次；还不行就把这条发我看。");
        }
        return stopped;
    }

    /**
     * 已在跑时重挂通知：Android 14+ 常驻通知能被划掉，划掉后经
     * deleteIntent 广播回来直接重发同一条（不新起服务、不抢前台）。
     * 闸门已关或服务没在跑就不重挂，不把关掉的保活挂回来。
     */
    static void repostNotification(Context context) {
        synchronized (KeepAliveStore.LOCK) {
            if (!running || !KeepAliveStore.desired(context)) return;
            KeepAliveService service = current.get();
            NotificationManager nm = context.getSystemService(NotificationManager.class);
            if (service == null || nm == null) return;
            try { nm.notify(ID, service.buildNotification()); }
            catch (RuntimeException ignored) { }
        }
    }

    /**
     * 已在跑时对齐：重发一次 start 让 onStartCommand 把通知文案
     * 对齐到当前真相（如 uiSeen 变化）。用普通 startService（服务
     * 已是前台）；后台被拦就放弃，服务本身还在跑，不记假错误，
     * 下次打开栖间再对齐。
     */
    static void reassert(Context context) {
        try { context.startService(new Intent(context, KeepAliveService.class)); }
        catch (RuntimeException ignored) { }
    }

    private Notification buildNotification() {
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (nm != null && nm.getNotificationChannel(CHANNEL) == null) {
            NotificationChannel channel = new NotificationChannel(
                CHANNEL, "保活", NotificationManager.IMPORTANCE_LOW);
            channel.setDescription("保活开着时常驻一条，让他们到点能醒来找你。可以收起。");
            channel.setShowBadge(false);
            nm.createNotificationChannel(channel);
        }
        Intent open = new Intent(this, MainActivity.class)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent tap = PendingIntent.getActivity(this, ID, open,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Intent stop = new Intent(this, KeepAliveService.class).setAction(ACTION_STOP);
        // 后台点「关掉保活」时普通 getService 可能被系统拦下投递不到，
        // 用 getForegroundService（API 26+）保证送达；代价是这条路径
        // 同样受前台服务时限约束，onStartCommand 里必须先
        // startForeground 再停（见 stopAfterPromoting）。
        PendingIntent stopTap = Build.VERSION.SDK_INT >= 26
            ? PendingIntent.getForegroundService(this, ID + 1, stop,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE)
            : PendingIntent.getService(this, ID + 1, stop,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        // 通知被划掉立刻重挂：常驻条是关保活的入口之一，划掉等于
        // 入口没了。广播回 KeepAliveReceiver，闸门还开着才重发。
        Intent reassert = new Intent(this, KeepAliveReceiver.class)
            .setAction(ACTION_REASSERT);
        PendingIntent deleteTap = PendingIntent.getBroadcast(this, ID + 2, reassert,
            PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        String text = uiSeen
            ? "他们到点能醒来找你。点开栖间，或在这里关掉。"
            : "保活服务起来了，打开一次栖间他们才真醒得来。或在这里关掉。";
        return new NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.ic_stat_aihome)
            .setContentTitle("栖间保活开着")
            .setContentText(text)
            .setContentIntent(tap)
            .setDeleteIntent(deleteTap)
            .addAction(0, "关掉保活", stopTap)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setShowWhen(false)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .build();
    }

    /** 升前台：Android 14+ 带 specialUse 型，带型被拒时退回无型
     *  （按清单声明的类型）再试一次；13 及以下无此型，无型即可。 */
    private void promoteToForeground() {
        Notification notification = buildNotification();
        if (Build.VERSION.SDK_INT >= 34) {
            try {
                startForeground(ID, notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
            } catch (RuntimeException typedRejected) {
                startForeground(ID, notification);
            }
        } else {
            startForeground(ID, notification);
        }
    }

    /**
     * 先升前台再停。经 startForegroundService 拉起的服务（正常启动、
     * 迟到启动、通知「关掉保活」的 getForegroundService 都是），
     * Android 12+ 要求时限内必须 startForeground，否则抛
     * ForegroundServiceDidNotStartInTimeException 直接崩 app——
     * 哪怕本意是立刻停，也得先升再 stopForeground+stopSelf。
     * 只停自己这一份（stopSelf(startId)）：快速开→关→开时过期
     * 启动送达，不许把后来新开的服务一起停掉。升前台本身抛错时
     * 已尽力尝试过，仍照常停，不把异常抛出去。
     */
    private int stopAfterPromoting(int startId) {
        try { promoteToForeground(); }
        catch (RuntimeException ignored) { }
        // 闸门又开着（开→关→开，过期启动迟到）时通知是新服务的，
        // 只停自己不撤通知；闸门关着才撤常驻条。
        boolean desired = KeepAliveStore.desired(this);
        try {
            stopForeground(desired ? STOP_FOREGROUND_DETACH : STOP_FOREGROUND_REMOVE);
        } catch (RuntimeException ignored) { }
        if (!desired) {
            running = false;
            startedAt = 0L;
        }
        stopSelf(startId);
        return START_NOT_STICKY;
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        synchronized (KeepAliveStore.LOCK) {
            current = new WeakReference<>(this);
            long generation = intent == null ? 0L
                : intent.getLongExtra(EXTRA_GENERATION, 0L);
            if (generation != 0L) clearPending(generation);
            if (intent != null && ACTION_STOP.equals(intent.getAction())) {
                KeepAliveStore.disableFromNotification(this);
                return stopAfterPromoting(startId);
            }
            // 迟到/过期启动（开关已关、总开关已关、或已被更新的
            // 开关动作取代）不许把服务留下来，但仍须先升前台再停
            // （见 stopAfterPromoting），通知只闪现即撤。
            if (!KeepAliveStore.desired(this)
                    || (generation != 0L
                        && generation != KeepAliveStore.generation())) {
                return stopAfterPromoting(startId);
            }
            try {
                promoteToForeground();
            } catch (RuntimeException rejected) {
                // 升前台被拒：记明示错误（不然状态会误报「被杀」），
                // 再走先升后停，不直接 stopSelf 留下未升前台的时限雷。
                KeepAliveStore.recordError(this, "系统没让保活升到前台，打开栖间会自动再试。");
                return stopAfterPromoting(startId);
            }
            running = true;
            if (startedAt == 0L) startedAt = System.currentTimeMillis();
            // 失败账只在真升前台成功后清：开关拨动/启动投递都不清，
            // 快速连拨不把失败清成「被杀」误报。
            KeepAliveStore.clearError(this);
            return START_NOT_STICKY;
        }
    }

    @Override public void onDestroy() {
        synchronized (KeepAliveStore.LOCK) {
            running = false;
            startedAt = 0L;
            if (current.get() == this) current = new WeakReference<>(null);
        }
        super.onDestroy();
    }

    @Override public IBinder onBind(Intent intent) { return null; }
}
