package com.sulzhu.aihome;

import android.annotation.SuppressLint;
import android.app.Dialog;
import android.content.Intent;
import android.content.res.Configuration;
import android.content.res.Resources;
import android.graphics.Color;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.util.Log;
import android.view.View;
import android.view.Window;
import android.view.WindowInsetsController;
import android.view.WindowManager;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebView;

import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowCompat;
import androidx.core.view.WindowInsetsCompat;

import com.getcapacitor.BridgeActivity;
import com.getcapacitor.WebViewListener;

import org.json.JSONObject;

import java.lang.ref.WeakReference;


public class MainActivity extends BridgeActivity {
    // 供后台唤醒服务轻推 JS：进程活着时静默跑到期任务，不把界面拉到前台。
    private static WeakReference<MainActivity> current = new WeakReference<>(null);

    // nudge 回执（P2）：activity 在不等于 JS 收到（WebView 未加载/
    // 监听未挂）。轻推带 token，JS 监听真收到后经 AiHomeBars
    // ackAutonomyWake 回执；服务等不到 ack 就留驻通知点开补跑。
    private static volatile long wakeNudgeToken = 0L;
    private static volatile long wakeAckToken = 0L;
    private static volatile long wakeNudgeAt = 0L;

    static boolean autonomyActivityPresent() {
        MainActivity activity = current.get();
        return activity != null && !activity.isDestroyed()
            && !activity.isFinishing() && !activity.rendererGone;
    }

    private static void dispatchAutonomyWake(MainActivity activity, long token) {
        activity.evalJs("window.dispatchEvent(new CustomEvent('qijian-autonomy-wake',{detail:{token:" + token + "}}))");
    }

    /**
     * 开始一次到点唤醒：先记 token（进程刚被闹钟拉起、页面还没
     * 加载时也不丢），页面在就轻推 JS；页面不在由唤醒服务决定
     * 是否无头拉起（保活开着才拉，拉起立刻退后台不抢屏）。
     * JS 挂好监听后经 consumeAutonomyWake 领 token 并 ack，
     * 页面加载完成也会补推一次未 ack 的 token。
     */
    static long beginAutonomyWake() {
        long token = Math.max(System.currentTimeMillis(), wakeNudgeToken + 1); // 单调递增，同毫秒重复唤醒不撞 token
        wakeNudgeToken = token;
        wakeNudgeAt = System.currentTimeMillis();
        MainActivity activity = current.get();
        if (autonomyActivityPresent()) dispatchAutonomyWake(activity, token);
        return token;
    }
    static boolean autonomyWakeAcked(long token) {
        return token != 0L && wakeAckToken == token;
    }
    /** JS 领未 ack 的唤醒 token（24 小时内，与错过补跑窗口一致）。 */
    static long pendingAutonomyWakeToken() {
        if (wakeNudgeToken == 0L || wakeAckToken == wakeNudgeToken) return 0L;
        if (System.currentTimeMillis() - wakeNudgeAt > 24L * 60 * 60 * 1000) return 0L;
        return wakeNudgeToken;
    }

    // 不再把本 Activity 的 fontScale 固定为 1（那等于全局禁止用户放大字体）。
    // 改为读取真实系统字体设置，显式写进主 WebView 的 textZoom：
    //   - setTextZoom 是绝对值，不会与系统默认值叠加；
    //   - 再乘上 App 内「字体大小」拉条（SharedPreferences: aihome.font/factor，默认 1.0），
    //     系统字号是基准，拉条只做额外放大 / 缩小，和微信的字体大小一个思路；
    //   - 夹在 [0.7, 1.9] 只防极端档位把布局撑破。
    //   - Web 层用 min-height、允许换行、百分比气泡宽度承接放大，不靠禁止缩放换稳定。
    private static final String FONT_PREFS = "aihome.font";
    private Float appFontFactor = null;
    // Renderer death is terminal for that WebView. Never post recovery to the
    // dead view. Auto-recreate is bounded by a persisted death-count window
    // (RendererRecoveryPolicy): deaths spaced >5s apart used to recreate
    // forever without ever reaching the recovery dialog. The history lives
    // in SharedPreferences so neither recreate nor process death resets it.
    private static final String RENDERER_PREFS = "aihome.renderer";
    private static final String RENDERER_DEATHS_KEY = "deaths";
    private static final String RENDERER_RECLAIM_STREAK_KEY = "reclaimStreak";
    private static final String RENDERER_LAST_RECOVERY_KEY = "lastRecoveryAt";
    private final Handler rendererRecoveryHandler = new Handler(Looper.getMainLooper());
    // 真沙盒死循环看门狗：卡片脚本与宿主同渲染进程时，同步死循环会冻住
    // 宿主 JS，页面内熔断永远轮不到执行。原生主线程独立 ping 渲染进程，
    // 长时间无回执判定冻死并重载页面；重载次数走同一有界计数窗，超限弹
    // 原生恢复框。重载前落标记，JS 重启后把嫌疑卡先暂停防再次冻死。
    private static final String WATCHDOG_RELOADS_KEY = "watchdogReloads";
    private static final String WATCHDOG_RELOADED_AT_KEY = "watchdogReloadedAt";
    private static final String RECOVERY_CAUSE_KEY = "lastRecoveryCause";
    private final Handler watchdogHandler = new Handler(Looper.getMainLooper());
    private volatile long watchdogLastPongAt = 0L;
    private volatile long watchdogPageLoadedAt = 0L;
    private long watchdogLastTickAt = 0L;
    private int watchdogEpoch = 0;
    private boolean watchdogRunning = false;
    private Dialog watchdogDialog;
    private volatile boolean rendererGone = false;
    private boolean rendererRecoveryScheduled = false;
    private Dialog rendererRecoveryDialog;
    // P2-4/P1-1：系统回收（didCrash=false）不进崩溃计数窗。连环
    // 回收连击与上次重建时刻同崩溃计数落 SharedPreferences——
    // 旧实现是实例字段，recreate() 建新 Activity 即清零，连环
    // 有界永不触发、前台闪屏循环无界。后台回收/健康运行后回收
    // 清零，只有前台刚重建不久又被回收才累计，超限进对话框。
    private long[] rendererReclaimStreak() {
        return RendererRecoveryPolicy.decode(
            getSharedPreferences(RENDERER_PREFS, MODE_PRIVATE)
                .getString(RENDERER_RECLAIM_STREAK_KEY, ""));
    }
    private long lastRendererRecoveryAt() {
        return getSharedPreferences(RENDERER_PREFS, MODE_PRIVATE)
            .getLong(RENDERER_LAST_RECOVERY_KEY, 0L);
    }
    private void persistReclaimState(long[] streak, long lastRecoveryAt) {
        // commit（非 apply）：随即 recreate/进程被杀也不能洗掉连击。
        getSharedPreferences(RENDERER_PREFS, MODE_PRIVATE).edit()
            .putString(RENDERER_RECLAIM_STREAK_KEY, RendererRecoveryPolicy.encode(streak))
            .putLong(RENDERER_LAST_RECOVERY_KEY, lastRecoveryAt).commit();
    }
    private void clearReclaimState() {
        getSharedPreferences(RENDERER_PREFS, MODE_PRIVATE).edit()
            .remove(RENDERER_RECLAIM_STREAK_KEY)
            .remove(RENDERER_LAST_RECOVERY_KEY).commit();
    }
    // 健康运行清零：重建后页面站满连环窗口还没再被回收，连击与
    // 上次重建时刻一并清掉，之后偶发回收重新按首次无感重建。
    private void scheduleHealthyReclaimClear() {
        long lastRecoveryAt = lastRendererRecoveryAt();
        if (lastRecoveryAt <= 0) return;
        long delay = RendererRecoveryPolicy.RECLAIM_STREAK_WINDOW_MS
            - (System.currentTimeMillis() - lastRecoveryAt);
        if (delay <= 0) { clearReclaimState(); return; }
        rendererRecoveryHandler.postDelayed(() -> {
            if (!rendererGone && !isFinishing() && !isDestroyed()
                && System.currentTimeMillis() - lastRendererRecoveryAt()
                    >= RendererRecoveryPolicy.RECLAIM_STREAK_WINDOW_MS)
                clearReclaimState();
        }, delay);
    }
    private long[] rendererDeaths() {
        return RendererRecoveryPolicy.decode(
            getSharedPreferences(RENDERER_PREFS, MODE_PRIVATE).getString(RENDERER_DEATHS_KEY, ""));
    }
    private void recordRendererDeath(boolean didCrash) {
        long now = System.currentTimeMillis();
        if (!RendererRecoveryPolicy.shouldCountDeath(didCrash)) {
            // 系统回收：不进崩溃计数窗。只更新连环回收连击并落盘——
            // 后台被回收（切应用后 OnePlus 回收渲染进程）清零，
            // 回前台无感重建，多少次都不弹恢复对话框；前台刚重建
            // 不久又被回收才累计，跨 recreate 不清零、超限进对话框。
            boolean foreground = isRecoveryForeground();
            long lastRecoveryAt = lastRendererRecoveryAt();
            persistReclaimState(RendererRecoveryPolicy.reclaimStreakNext(
                rendererReclaimStreak(), now, foreground, lastRecoveryAt), lastRecoveryAt);
            return;
        }
        long[] deaths = RendererRecoveryPolicy.record(rendererDeaths(), now);
        // commit（非 apply）：进程随即被杀也不能丢这次计数，否则循环洗白。
        getSharedPreferences(RENDERER_PREFS, MODE_PRIVATE).edit()
            .putString(RENDERER_DEATHS_KEY, RendererRecoveryPolicy.encode(deaths)).commit();
    }
    private void clearRendererDeaths() {
        getSharedPreferences(RENDERER_PREFS, MODE_PRIVATE).edit()
            .remove(RENDERER_DEATHS_KEY).commit();
    }
    private void scheduleRendererRecovery() {
        if (!rendererGone || rendererRecoveryScheduled || isFinishing() || isDestroyed()) return;
        rendererRecoveryScheduled = true;
        rendererRecoveryHandler.post(() -> {
            rendererRecoveryScheduled = false;
            if (!rendererGone || isFinishing() || isDestroyed()
                || !isRecoveryForeground()) return;
            if (rendererRecoveryDialog != null && rendererRecoveryDialog.isShowing()) return;
            if (RendererRecoveryPolicy.shouldAutoRecreate(rendererDeaths(),
                    rendererReclaimStreak(), System.currentTimeMillis())) {
                // 先落盘上次重建时刻再 recreate：新实例据此判定
                // 下一次回收是不是“重建没站住”的连环回收。
                persistReclaimState(rendererReclaimStreak(), System.currentTimeMillis());
                recreate();
                return;
            }
            // Repeated failures must give a native, actionable recovery screen
            // rather than leave the user on an irrecoverably blank WebView.
            // 手动重开清计数：之后再连崩仍会重新有界进对话框，不无限循环。
            // 主题框与启动未加载框共用 NativeRecoveryDialog，不可取消、
            // 按钮与计数/recreate/退出语义与旧裸白框一致。
            rendererRecoveryDialog = NativeRecoveryDialog.show(this,
                "栖间页面需要重开",
                "页面渲染进程连续停止。可以重新打开界面，不会清除聊天记录、记忆或配置。",
                "退出栖间", () -> finish(),
                "重新打开", () -> { clearRendererDeaths(); persistReclaimState(new long[0], System.currentTimeMillis()); recreate(); },
                false,
                dismissed -> { if (dismissed == rendererRecoveryDialog) rendererRecoveryDialog = null; });
        });
    }

    private boolean isRecoveryForeground() {
        return !isFinishing() && !isDestroyed() && hasWindowFocus()
            && getLifecycle().getCurrentState().isAtLeast(androidx.lifecycle.Lifecycle.State.RESUMED);
    }

    private void startWatchdog() {
        // onResume 时 lifecycle 可能尚未派发 RESUMED，实际前台门在 tick 查。
        if (watchdogRunning || rendererGone || !hasWindowFocus()
                || (watchdogDialog != null && watchdogDialog.isShowing())) return;
        watchdogRunning = true;
        watchdogEpoch++;
        watchdogLastPongAt = watchdogLastTickAt = SystemClock.elapsedRealtime();
        watchdogHandler.postDelayed(this::watchdogTick, RendererRecoveryPolicy.WATCHDOG_TICK_MS);
    }
    private void stopWatchdog() {
        watchdogRunning = false;
        watchdogEpoch++; // 废弃上一焦点周期/上一页面在飞回执
        watchdogHandler.removeCallbacksAndMessages(null);
    }
    private void watchdogTick() {
        if (!watchdogRunning || rendererGone || isFinishing() || isDestroyed()) return;
        long now = SystemClock.elapsedRealtime();
        RendererRecoveryPolicy.WatchdogAction action = RendererRecoveryPolicy.watchdogAction(
            isRecoveryForeground(), now, watchdogLastTickAt, watchdogLastPongAt, watchdogPageLoadedAt);
        if (action == RendererRecoveryPolicy.WatchdogAction.PAUSE) {
            stopWatchdog();
            return;
        }
        watchdogLastTickAt = now;
        if (action == RendererRecoveryPolicy.WatchdogAction.RESET_PROBE) {
            // Android 主线程/整个进程被系统挂起：回来重新计连续无响应时间，
            // 不能拿挂起前的旧 pong 立即重载健康页面。
            watchdogEpoch++;
            watchdogLastPongAt = now;
        } else if (action == RendererRecoveryPolicy.WatchdogAction.RELOAD) {
            Log.w("QijianRecovery", "watchdog: continuous focused renderer timeout, ms=" + (now - watchdogLastPongAt));
            onPageFrozen(System.currentTimeMillis());
            return;
        }
        WebView webView = getBridge() != null ? getBridge().getWebView() : null;
        if (webView != null) {
            final int epoch = watchdogEpoch;
            webView.evaluateJavascript("1", value -> {
                if (watchdogRunning && epoch == watchdogEpoch && isRecoveryForeground())
                    watchdogLastPongAt = SystemClock.elapsedRealtime();
            });
        }
        watchdogHandler.postDelayed(this::watchdogTick, RendererRecoveryPolicy.WATCHDOG_TICK_MS);
    }
    private void onPageFrozen(long now) {
        if (!isRecoveryForeground()) { stopWatchdog(); return; }
        stopWatchdog();
        long[] reloads = RendererRecoveryPolicy.record(
            RendererRecoveryPolicy.decode(getSharedPreferences(RENDERER_PREFS, MODE_PRIVATE)
                .getString(WATCHDOG_RELOADS_KEY, "")), now);
        // 先落标记再重载：JS 重启后据此暂停嫌疑沙盒卡，防重载即再冻死。
        getSharedPreferences(RENDERER_PREFS, MODE_PRIVATE).edit()
            .putString(WATCHDOG_RELOADS_KEY, RendererRecoveryPolicy.encode(reloads))
            .putLong(WATCHDOG_RELOADED_AT_KEY, now)
            .putString(RECOVERY_CAUSE_KEY, "watchdog_timeout:" + now).commit();
        WebView webView = (getBridge() != null) ? getBridge().getWebView() : null;
        if (webView == null || rendererGone) return;
        if (RendererRecoveryPolicy.shouldAutoRecreate(reloads, now)) {
            watchdogPageLoadedAt = 0L;
            webView.reload();
            startWatchdog();
            return;
        }
        if (watchdogDialog != null && watchdogDialog.isShowing()) return;
        watchdogDialog = NativeRecoveryDialog.show(this,
            "栖间页面无响应",
            "页面长时间没有响应（可能是互动卡片脚本卡死）。重新打开不会清除聊天记录、记忆或配置。",
            "退出栖间", () -> finish(),
            "重新打开", () -> {
                getSharedPreferences(RENDERER_PREFS, MODE_PRIVATE).edit()
                    .remove(WATCHDOG_RELOADS_KEY).commit();
                watchdogPageLoadedAt = 0L;
                webView.reload();
                startWatchdog();
            },
            false,
            dismissed -> { if (dismissed == watchdogDialog) watchdogDialog = null; });
    }
    /** JS 启动时消费看门狗重载标记：2 分钟内重载过才算，消费即清。 */
    boolean consumeWatchdogReload() {
        long at = getSharedPreferences(RENDERER_PREFS, MODE_PRIVATE)
            .getLong(WATCHDOG_RELOADED_AT_KEY, 0L);
        if (at <= 0L) return false;
        getSharedPreferences(RENDERER_PREFS, MODE_PRIVATE).edit()
            .remove(WATCHDOG_RELOADED_AT_KEY).commit();
        return System.currentTimeMillis() - at < 120000L;
    }

    // 与现有渲染恢复偏好共用、只记一次类型和时间，不含聊天内容。
    // 由页面接入现有诊断环形日志，便于区分真崩溃/系统回收/探活超时。
    private String consumeRecoveryCause() {
        android.content.SharedPreferences prefs = getSharedPreferences(RENDERER_PREFS, MODE_PRIVATE);
        String raw = prefs.getString(RECOVERY_CAUSE_KEY, "");
        if (!raw.isEmpty()) prefs.edit().remove(RECOVERY_CAUSE_KEY).commit();
        return raw;
    }

    private float appFontFactor() {
        if (appFontFactor == null) {
            appFontFactor = getSharedPreferences(FONT_PREFS, MODE_PRIVATE).getFloat("factor", 1f);
            if (appFontFactor < 0.8f || appFontFactor > 1.6f) appFontFactor = 1f;
        }
        return appFontFactor;
    }

    /** 前端「字体大小」拉条：倍数写进 SharedPreferences，并立刻重算 textZoom。 */
    public void setAppFontFactor(float factor) {
        if (Float.isNaN(factor)) return;
        if (factor < 0.8f) factor = 0.8f;
        if (factor > 1.6f) factor = 1.6f;
        appFontFactor = factor;
        getSharedPreferences(FONT_PREFS, MODE_PRIVATE).edit().putFloat("factor", factor).apply();
        applyFontScaleToWebView();
    }

    private void applyFontScaleToWebView() {
        WebView webView = (getBridge() != null) ? getBridge().getWebView() : null;
        if (webView == null || rendererGone) return;
        float scale = Resources.getSystem().getConfiguration().fontScale;
        scale = scale * appFontFactor();
        if (scale < 0.70f) scale = 0.70f;
        if (scale > 1.90f) scale = 1.90f;
        final int zoom = Math.round(100 * scale);
        webView.post(() -> { if (!rendererGone) webView.getSettings().setTextZoom(zoom); });
    }

    @Override
    public void onConfigurationChanged(Configuration newConfig) {
        super.onConfigurationChanged(newConfig);
        applyFontScaleToWebView();
        injectSafeArea();
    }

    // ── 全面屏（edge-to-edge）──────────────────────────────────────────────
    // 状态栏 / 手势条透明，内容延伸到系统区域后面；真实 inset 由 Java 量出来后
    // 写成 CSS 变量 --native-safe-top / --native-safe-bottom，前端用它们把顶栏和
    // 输入区避开系统栏。原因：Android WebView 的 env(safe-area-inset-*) 在无刘海
    // 机型上常返回 0，只靠 viewport-fit=cover 会让内容被状态栏压住。
    private int safeTopDp = 0;
    private int safeBottomDp = 0;
    // 键盘高度（来自 ime inset），独立量取，不与系统栏混算。
    private int imeBottomDp = 0;
    private boolean safeAreaDispatchQueued = false;
    // 最近一次非零值兜底：某些 ROM 在 IME 过渡帧会把 systemBars inset 暂报 0，
    // 若直接采用会把顶栏顶进状态栏、底部留白丢失；用 last-good 过滤瞬零，连开关不漂移。
    private int lastGoodTop = 0;
    private int lastGoodBottom = 0;

    private SubscriptionOAuthBridge oauthBridge;

    // Android 系统能力桥：通知 / 渠道 / 权限状态。
    private SystemBridge systemBridge;
    private WebStartupRecovery webStartupRecovery;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        current = new WeakReference<>(this);
        registerPlugin(ChatLocationPlugin.class);
        registerPlugin(PhoneFilesPlugin.class);
        registerPlugin(ChatThumbnailPlugin.class);
        registerPlugin(PhoneCallPlugin.class);
        registerPlugin(AutonomousLockPlugin.class);
        registerPlugin(AutonomyWakePlugin.class);
        registerPlugin(KeepAlivePlugin.class);
        registerPlugin(ThemeLauncherPlugin.class);
        super.onCreate(savedInstanceState);
        // 到点无头拉起（保活开着、进程被杀时闹钟叫醒干活）：页面
        // 加载 JS 执行到期任务，但立刻退到后台，绝不抢屏跳到他
        // 正在用的 App 前面。干完唤醒服务自停，保活服务按开关常驻。
        if (getIntent() != null
                && getIntent().getBooleanExtra("autonomyWakeHeadless", false)) {
            moveTaskToBack(true);
        }
        scheduleHealthyReclaimClear();
        setupEdgeToEdge();
        if (getBridge() != null) webStartupRecovery = new WebStartupRecovery(this, getBridge());
        if (systemBridge != null) systemBridge.handleOpenIntent(getIntent());
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        if (systemBridge != null) {
            // 渲染恢复期也不能丢通知目标：handleOpenIntent 只落原生
            // pendingOpen 偏好、不碰 WebView，重建后 JS 照常消费。
            // onResume 的安装续装同理是原生动作（evalJs 自带死页守卫），
            // 跳过会把待装 APK/待下载更新随 recreate 一起丢掉。
            systemBridge.handleOpenIntent(intent);
            // singleTask can receive a fresh target without another visibility event.
            if (getLifecycle().getCurrentState().isAtLeast(androidx.lifecycle.Lifecycle.State.RESUMED)) systemBridge.onResume();
        }
        PhoneCallService.onReturnIntent(intent);
    }

    @Override
    public void onResume() {
        super.onResume();
        // 保活按开关对齐：被杀/开机被拦后打开栖间在此恢复（JS 已活，
        // 不是假复活）；开关或总开关关着则真停。解锁路径不经这里。
        // markUiSeen 先行：开机空壳服务的通知文案随重挂换成真保活版。
        KeepAliveService.markUiSeen();
        KeepAliveStore.apply(this);
        PhoneCallService.setAppVisible(true);
        GenerationService.setAppVisible(true);
        if (rendererGone) {
            // 恢复期回前台先把原生续装/授权恢复跑掉再重建：安装权限
            // 续装（pendingInstallApkPath 在旧 SystemBridge 实例里，
            // recreate 后即丢）与 OAuth receiver/exchange 恢复都不依赖
            // WebView，evalJs 自带死页守卫。若续装拉起安装器，恢复
            // runnable 会因非 RESUMED 顺延到下次 onResume，不丢也不抢。
            if (systemBridge != null) systemBridge.onResume();
            if (oauthBridge != null) oauthBridge.restore();
            scheduleRendererRecovery();
            return;
        }
        if (webStartupRecovery != null) webStartupRecovery.start();
        startWatchdog();
        // 从后台回来 / 切主题后重新灌一次，防止页面重建丢失内联变量。
        injectSafeArea();
        applyFontScaleToWebView();
        if (systemBridge != null) systemBridge.onResume();
        if (oauthBridge != null) oauthBridge.restore();
    }

    // Android 多窗口可同时 RESUMED：微信小窗抢焦点时不一定 onPause。
    // 单靠生命周期会把失焦期间的挂起误判为 WebView 卡死；重新聚焦
    // 时另开探活周期，不继承旧计时和旧回执。
    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        if (!hasFocus) { stopWatchdog(); return; }
        if (rendererGone) scheduleRendererRecovery();
        else { startWatchdog(); injectSafeArea(); }
    }

    @Override
    public void onPause() {
        // 与 onStop 对称停探活表：切后台/系统页拉起即作废待发
        // 探活与在飞回调，不在后台排队弹「未加载」；回前台
        // onResume 重新布防，已证明加载/已点稍后则 no-op。
        if (webStartupRecovery != null) webStartupRecovery.pause();
        stopWatchdog();
        super.onPause();
    }

    @Override
    public void onStop() {
        if (webStartupRecovery != null) webStartupRecovery.stop();
        PhoneCallService.setAppVisible(false);
        GenerationService.setAppVisible(false);
        super.onStop();
    }

    @Override
    public void onDestroy() {
        rendererRecoveryHandler.removeCallbacksAndMessages(null);
        stopWatchdog();
        if (watchdogDialog != null) watchdogDialog.dismiss();
        if (rendererRecoveryDialog != null) rendererRecoveryDialog.dismiss();
        if (webStartupRecovery != null) webStartupRecovery.stop();
        super.onDestroy();
    }

    /** 供 SystemBridge 复用：主 WebView 存在时同步执行一小段 JS。 */
    void evalJs(String js) {
        WebView webView = (getBridge() != null) ? getBridge().getWebView() : null;
        if (webView == null || rendererGone) return;
        webView.post(() -> { if (!rendererGone) webView.evaluateJavascript(js, null); });
    }

    void desktopMiniChat(String mode, String owner, String conversation, String input, android.webkit.ValueCallback<String> callback) {
        if (rendererGone) { callback.onReceiveValue(null); return; }
        WebView web = getBridge() == null ? null : getBridge().getWebView();
        android.net.Uri page = web == null || web.getUrl() == null ? null : android.net.Uri.parse(web.getUrl());
        if (isDestroyed() || isFinishing() || page == null || !"https".equals(page.getScheme()) || !"localhost".equals(page.getHost())) {
            callback.onReceiveValue(null);
            return;
        }
        String js = "window.__aihomeMiniChat?.(" + org.json.JSONObject.quote(mode) + ","
            + org.json.JSONObject.quote(owner) + "," + org.json.JSONObject.quote(conversation) + ","
            + org.json.JSONObject.quote(input) + ")";
        web.evaluateJavascript(js, callback);
    }

    @SuppressLint("AddJavascriptInterface")
    private void setupEdgeToEdge() {
        Window window = getWindow();
        WindowCompat.setDecorFitsSystemWindows(window, false);
        // 键盘用 resize 而不是 pan：pan 会把整张聊天页往上推，消息列表直接滚出屏幕；
        // resize 让 WebView 真正变矮，前端 visualViewport 才能把输入框压到键盘上沿。
        window.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        window.setStatusBarColor(Color.TRANSPARENT);
        window.setNavigationBarColor(Color.TRANSPARENT);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            window.setNavigationBarContrastEnforced(false);
        }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.P) {
            WindowManager.LayoutParams lp = window.getAttributes();
            lp.layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES;
            window.setAttributes(lp);
        }

        View decor = window.getDecorView();
        ViewCompat.setOnApplyWindowInsetsListener(decor, (v, insets) -> {
            // 系统栏（状态栏 / 导航条 / 刘海）的内边距只来自 systemBars + displayCutout，
            // 绝不能混入 ime：否则键盘开合瞬间这些 inset 在某些 ROM 会被暂报 0，顶栏会被顶进状态栏。
            Insets bars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout()
            );
            // 键盘高度独立量取，单独写成 --native-ime-bottom 供前端兜底
            // （Android 11+ edge-to-edge 下窗口不再随 IME 缩小，visualViewport 量不到键盘）。
            Insets ime = insets.getInsets(WindowInsetsCompat.Type.ime());
            float density = getResources().getDisplayMetrics().density;
            int top = Math.round(bars.top / density);
            int bottom = Math.round(bars.bottom / density);
            // 取最近一次非零值做兜底，过滤 IME 过渡帧的瞬零，避免顶栏在键盘连开关时漂移。
            if (top > 0) lastGoodTop = top;
            if (bottom > 0) lastGoodBottom = bottom;
            safeTopDp = lastGoodTop;
            safeBottomDp = lastGoodBottom;
            imeBottomDp = Math.round(ime.bottom / density);
            injectSafeArea();
            return insets;
        });
        // Listener 安装后主动请求一次。部分 ROM 首帧不会再次派发 insets，
        // safeTopDp 会一直停在 0，Web 层因此直接顶进状态栏。
        ViewCompat.requestApplyInsets(decor);

        if (getBridge() == null) return;
        WebView webView = getBridge().getWebView();
        if (webView == null) return;
        // Match the system and HTML startup frames before WebView paints HTML.
        webView.setBackgroundColor(getColor(R.color.qijian_launch_background));
        // 前端可随时按主题切换系统栏图标明暗（夜间主题要亮色图标）。
        webView.addJavascriptInterface(new BarBridge(), "AiHomeBars");
        // 账号授权桥只对主 WebView 注入。授权页由系统浏览器承载。
        oauthBridge = new SubscriptionOAuthBridge(this);
        webView.addJavascriptInterface(oauthBridge, "AiHomeOAuth");
        webView.addJavascriptInterface(new NotionMcpBridge(this), "AiHomeNotion");
        webView.addJavascriptInterface(new GmailMcpBridge(this), "AiHomeGmail");
        oauthBridge.restore();
        // 系统能力：状态检测、通知、渠道、精确定时、开机恢复共用同一个桥。
        systemBridge = new SystemBridge(this);
        webView.addJavascriptInterface(systemBridge, "AiHomeSystem");
        // 页面每次加载完成都补一次变量，避免首次 insets 回调早于文档创建。
        getBridge().addWebViewListener(new WebViewListener() {
            @Override
            public void onPageLoaded(WebView view) {
                watchdogPageLoadedAt = SystemClock.elapsedRealtime();
                watchdogEpoch++;
                watchdogLastPongAt = watchdogPageLoadedAt;
                view.post(() -> { injectSafeArea(); applyFontScaleToWebView(); });
                // 无头拉起/冷启动时唤醒轻推可能早于 JS 监听挂好：
                // 页面加载完补推未 ack 的 token，JS 领到真执行才 ack。
                long pending = pendingAutonomyWakeToken();
                if (pending != 0L) dispatchAutonomyWake(MainActivity.this, pending);
            }

            // 渲染进程崩溃兜底：Chromium 渲染器崩溃若无人认领，会连带杀死整个 App
            //（真机崩溃链：Render process's crash wasn't handled ... triggering application crash）。
            // 返回 true 表示宿主已接管，主进程存活；随后重建 Activity 换新 WebView，
            // 用户视角只是页面刷新一次，聊天与本地存储不受影响。
            @Override
            public boolean onRenderProcessGone(WebView view, RenderProcessGoneDetail detail) {
                rendererGone = true;
                // didCrash=false 是系统回收（后台切走被回收最常见），
                // 不计数、无感重建；detail 缺失按真崩溃保守计数。
                Log.w("QijianRecovery", "renderer gone: didCrash=" + (detail == null || detail.didCrash())
                    + ", focused=" + hasWindowFocus());
                getSharedPreferences(RENDERER_PREFS, MODE_PRIVATE).edit()
                    .putString(RECOVERY_CAUSE_KEY,
                        (detail == null || detail.didCrash() ? "renderer_crash:" : "renderer_reclaimed:")
                        + System.currentTimeMillis()).commit();
                recordRendererDeath(detail == null || detail.didCrash());
                if (webStartupRecovery != null) webStartupRecovery.stop();
                stopWatchdog();
                // The renderer can be killed while the user briefly switches
                // apps. Defer recovery until resumed; do not wake the screen.
                scheduleRendererRecovery();
                return true;
            }
        });
    }

    private void injectSafeArea() {
        WebView webView = getBridge() != null ? getBridge().getWebView() : null;
        if (webView == null || rendererGone || safeAreaDispatchQueued) return;
        // 关闭浮窗、恢复焦点、拉起 IME 时会连续重分发 insets。合并
        // 本帧的原生回调，只投递最新三项值，不排队重放过时的键盘尺寸。
        safeAreaDispatchQueued = true;
        webView.postOnAnimation(() -> {
            safeAreaDispatchQueued = false;
            if (rendererGone || isFinishing() || isDestroyed()) return;
            String js = "(function(){var r=document.documentElement;if(!r)return;"
                + "var put=function(k,v){if(r.style.getPropertyValue(k)!==v)r.style.setProperty(k,v);};"
                + "put('--native-safe-top','" + safeTopDp + "px');"
                + "put('--native-safe-bottom','" + safeBottomDp + "px');"
                + "put('--native-ime-bottom','" + imeBottomDp + "px');"
                + "try{window.dispatchEvent(new Event('aihome:insets'));}catch(e){}"
                + "})();";
            webView.evaluateJavascript(js, null);
        });
    }

    private void setDarkBarIcons(boolean darkIcons) {
        Window window = getWindow();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            WindowInsetsController controller = window.getInsetsController();
            if (controller == null) return;
            int flags = WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS
                | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS;
            controller.setSystemBarsAppearance(darkIcons ? flags : 0, flags);
            return;
        }
        View decor = window.getDecorView();
        int vis = decor.getSystemUiVisibility();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            int light = View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR | View.SYSTEM_UI_FLAG_LIGHT_NAVIGATION_BAR;
            vis = darkIcons ? (vis | light) : (vis & ~light);
        } else if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            vis = darkIcons
                ? (vis | View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR)
                : (vis & ~View.SYSTEM_UI_FLAG_LIGHT_STATUS_BAR);
        }
        decor.setSystemUiVisibility(vis);
    }

    /** 只暴露给本 App 的 WebView：切换系统栏图标明暗，不读取任何数据。 */
    private class BarBridge {
        @JavascriptInterface
        public void setDarkIcons(final boolean darkIcons) {
            runOnUiThread(() -> setDarkBarIcons(darkIcons));
        }
        @JavascriptInterface
        public void ackAutonomyWake(long token) {
            if (token == wakeNudgeToken) wakeAckToken = token;
        }
        @JavascriptInterface
        public long consumeAutonomyWake() {
            return pendingAutonomyWakeToken();
        }
        @JavascriptInterface
        public boolean consumeWatchdogReload() {
            return MainActivity.this.consumeWatchdogReload();
        }
        @JavascriptInterface
        public String consumeRecoveryCause() {
            return MainActivity.this.consumeRecoveryCause();
        }
        // On-demand, bounded system exit history; never query on focus/IME or startup.
        private String recoveryDiagnosticsRequest;
        private boolean recoveryDiagnosticsRunning;
        @JavascriptInterface
        public synchronized void requestRecoveryDiagnostics(String requestId) {
            if (requestId == null || !requestId.matches("[a-zA-Z0-9_-]{1,64}")) return;
            recoveryDiagnosticsRequest = requestId;
            if (recoveryDiagnosticsRunning) return;
            recoveryDiagnosticsRunning = true;
            android.content.Context app = getApplicationContext();
            new Thread(() -> {
                JSONObject result = NativeExitDiagnostics.read(app);
                synchronized (this) {
                    try { result.put("requestId", recoveryDiagnosticsRequest); } catch (org.json.JSONException ignored) {}
                    recoveryDiagnosticsRunning = false;
                }
                if (!isDestroyed() && !isFinishing()) {
                    evalJs("window.dispatchEvent(new CustomEvent('qijian:recovery-diagnostics',{detail:"
                        + result.toString() + "}))");
                }
            }, "qijian-exit-diagnostics").start();
        }
    }

    private int dp(int v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }
}
