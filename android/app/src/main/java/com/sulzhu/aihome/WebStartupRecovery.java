package com.sulzhu.aihome;

import android.app.Activity;
import android.app.Dialog;
import android.content.pm.PackageInfo;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.webkit.WebView;
import androidx.activity.ComponentActivity;
import androidx.lifecycle.Lifecycle;
import androidx.webkit.WebViewCompat;
import com.getcapacitor.Bridge;

/**
 * A native fallback when the HTML error screen cannot start at all.
 *
 * 判定全走 WebStartupProbePolicy 纯策略，本类只做计时/探活/
 * 前台检查/弹框。旧实现每次 onResume 布防、8.5s 后探活、
 * 2.5s 无回话直接弹框——测的是 JS 主线程忙不忙不是渲染，
 * 聊天页完整可见也会在回前台长任务堵住回调时误弹。现在：
 * 探活 true 落闩后本 Activity 不再布防；超时与真白屏
 * （回话但 root 空）分开，超时延长探活窗多轮探活、窗尽
 * 才弹、迟到 true 自关框落闩；非前台顺延不弹；「稍后」
 * 本 Activity 内抑制再弹且作废迟到回调。看门狗不写任何
 * 偏好（尤其不碰渲染回收计数落盘）。
 */
final class WebStartupRecovery {
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Activity host;
    private final Bridge bridge;
    private int probeVersion;
    private Dialog dialog;
    private WebStartupProbePolicy.State state =
        WebStartupProbePolicy.State.initial();
    /** 本轮布防时刻（elapsedRealtime）；顺延时前移以暂停窗时钟。 */
    private long armedAtMs;

    WebStartupRecovery(Activity host, Bridge bridge) {
        this.host = host;
        this.bridge = bridge;
    }

    /** onResume 布防：已落闩/已「稍后」时策略返回 NONE，真正 no-op。 */
    void start() {
        start(false);
    }

    /**
     * force 只给「重载内置界面」：显式清闩清抑制重新布防。
     * 新 Activity 天然新实例新状态，不需要 force。
     */
    void start(boolean force) {
        WebStartupProbePolicy.Decision decision =
            WebStartupProbePolicy.onStart(state, force);
        if (decision.action == WebStartupProbePolicy.Action.NONE) return;
        probeVersion++;
        handler.removeCallbacksAndMessages(null);
        dismissDialog();
        state = decision.state;
        armedAtMs = SystemClock.elapsedRealtime();
        final int version = probeVersion;
        handler.postDelayed(() -> probe(version), decision.delayMs);
    }

    /**
     * onPause 停表（与 onStop 对称）：切后台/拉起系统页时
     * 待发探活与在飞回调一律作废，不在后台排队弹框；回前台
     * onResume 重新布防——已落闩/已抑制则 no-op。onResume
     * 布防只是排 8.5s 后的探活，前台门在探活到期时才查，
     * 不受 resume 瞬间窗口焦点未到的时序影响。
     */
    void pause() {
        stop();
    }

    void stop() {
        probeVersion++;
        handler.removeCallbacksAndMessages(null);
        dismissDialog();
        // 落闩/抑制跨停表保留，框已关的状态同步回策略。
        state = WebStartupProbePolicy.onStopped(state).state;
    }

    private void dismissDialog() {
        if (dialog != null) {
            dialog.dismiss();
            dialog = null;
        }
    }

    /** 前台门：RESUMED 且窗口有焦点（系统页/他框在前时顺延）。 */
    private boolean isForeground() {
        if (host.isFinishing() || host.isDestroyed()) return false;
        if (host instanceof ComponentActivity
                && !((ComponentActivity) host).getLifecycle().getCurrentState()
                    .isAtLeast(Lifecycle.State.RESUMED)) return false;
        return host.hasWindowFocus();
    }

    private long elapsedMs() {
        return SystemClock.elapsedRealtime() - armedAtMs;
    }

    private void probe(int version) {
        if (version != probeVersion || host.isFinishing() || host.isDestroyed()) return;
        WebStartupProbePolicy.Decision due =
            WebStartupProbePolicy.onProbeDue(state, isForeground());
        if (due.action != WebStartupProbePolicy.Action.PROBE_NOW) {
            apply(due, version);
            return;
        }
        WebView view = bridge.getWebView();
        if (view == null) {
            // 无 WebView 等同无回话：走超时延长窗，不单次直弹。
            applyResult(version, WebStartupProbePolicy.Result.UNRESPONSIVE);
            return;
        }
        // phase: 0 等回话 / 1 已回话 / 2 已超时（迟到回话只认 true）。
        final int[] phase = {0};
        Runnable unresponsive = () -> {
            if (phase[0] != 0) return;
            phase[0] = 2;
            if (version != probeVersion) return;
            applyResult(version, WebStartupProbePolicy.Result.UNRESPONSIVE);
        };
        handler.postDelayed(unresponsive,
            WebStartupProbePolicy.PROBE_TIMEOUT_MS);
        try {
            view.evaluateJavascript("(function(){var r=document.getElementById('root');"
                + "return !!((r && (r.children.length || r.textContent.trim()))||document.getElementById('qijian-boot-recovery'));})()", result -> {
                    if (phase[0] == 1) return;
                    boolean late = phase[0] == 2;
                    phase[0] = 1;
                    handler.removeCallbacks(unresponsive);
                    if (version != probeVersion) return;
                    if ("true".equals(result)) {
                        // 迟到 true 同样落闩并自关已弹的框。
                        applyResult(version, WebStartupProbePolicy.Result.LOADED);
                    } else if (!late) {
                        applyResult(version, WebStartupProbePolicy.Result.EMPTY);
                    }
                    // 迟到的 false 已按超时计过，不重复计数、不重弹。
                });
        } catch (RuntimeException error) {
            handler.removeCallbacks(unresponsive);
            if (phase[0] == 0) {
                phase[0] = 1;
                // 探活通道异常等同无回话，走延长窗不单次直弹。
                applyResult(version, WebStartupProbePolicy.Result.UNRESPONSIVE);
            }
        }
    }

    private void applyResult(int version, WebStartupProbePolicy.Result result) {
        // LOADED 落闩不看前台（框弹着时焦点在框上）；其余结果
        // 的前台门在策略里判，非前台顺延不计数不弹框。
        apply(WebStartupProbePolicy.onResult(
            state, result, isForeground(), elapsedMs()), version);
    }

    private void apply(WebStartupProbePolicy.Decision decision, int version) {
        state = decision.state;
        switch (decision.action) {
            case SCHEDULE_PROBE:
                handler.postDelayed(() -> probe(version), decision.delayMs);
                break;
            case DEFER_PROBE:
                // 顺延期间暂停探活窗时钟：非前台时长不算窗内等待，
                // 回前台后仍有完整窗多轮探活，不一超时就弹。
                armedAtMs += decision.delayMs;
                handler.postDelayed(() -> probe(version), decision.delayMs);
                break;
            case SHOW_DIALOG:
                show(version);
                break;
            case DISMISS_DIALOG:
                dismissDialog();
                break;
            default:
                break;
        }
    }

    /** 「稍后」真抑制：作废在飞回调，本 Activity 内不再弹。 */
    private void later() {
        state = WebStartupProbePolicy.onLater(state).state;
        probeVersion++;
        handler.removeCallbacksAndMessages(null);
        // 框由 NativeRecoveryDialog 在回调后关；版本已递增，
        // 迟到 false 回调到不了策略，更不会当场重弹。
    }

    private void show(int version) {
        // 策略已在同一主线程回合查过前台门才决定 SHOW，这里
        // 只防版本作废/重复弹/宿主已毁，不再二次查焦点。
        if (version != probeVersion || dialog != null
                || host.isFinishing() || host.isDestroyed()) return;
        PackageInfo info = WebViewCompat.getCurrentWebViewPackage(host);
        String webView = info == null ? "未找到 WebView 内核" : "WebView " + info.versionName;
        dialog = NativeRecoveryDialog.show(host,
            "栖间页面未加载",
            "可以重新打开安装包内的界面。不会清除聊天记录、记忆或配置。\n\n" + webView,
            "稍后", this::later,
            "重载内置界面", () -> {
                bridge.setServerAssetPath(Bridge.DEFAULT_WEB_ASSET_DIR);
                start(true);
            },
            true,
            dismissed -> { if (dismissed == dialog) dialog = null; });
    }
}
