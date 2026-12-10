package com.sulzhu.aihome;

import android.app.Activity;
import android.content.pm.PackageInfo;
import android.os.Handler;
import android.os.Looper;
import android.webkit.WebView;
import androidx.appcompat.app.AlertDialog;
import androidx.webkit.WebViewCompat;
import com.getcapacitor.Bridge;

/** A native fallback when the HTML error screen cannot start at all. */
final class WebStartupRecovery {
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Activity host;
    private final Bridge bridge;
    private int probeVersion;
    private AlertDialog dialog;

    WebStartupRecovery(Activity host, Bridge bridge) {
        this.host = host;
        this.bridge = bridge;
    }

    void stop() {
        probeVersion++;
        handler.removeCallbacksAndMessages(null);
        if (dialog != null) {
            dialog.dismiss();
            dialog = null;
        }
    }

    void start() {
        stop();
        final int version = probeVersion;
        handler.postDelayed(() -> probe(version, true), 8500);
    }

    private void probe(int version, boolean mayRetry) {
        if (version != probeVersion || host.isFinishing() || host.isDestroyed()) return;
        WebView view = bridge.getWebView();
        if (view == null) {
            show(version);
            return;
        }
        Runnable unresponsive = () -> show(version);
        handler.postDelayed(unresponsive, 2500);
        try {
            view.evaluateJavascript("(function(){var r=document.getElementById('root');"
                + "return !!((r && (r.children.length || r.textContent.trim()))||document.getElementById('qijian-boot-recovery'));})()", result -> {
                    handler.removeCallbacks(unresponsive);
                    if (version != probeVersion) return;
                    if ("true".equals(result)) {
                        if (dialog != null) { dialog.dismiss(); dialog = null; }
                    } else if (mayRetry) {
                        handler.postDelayed(() -> probe(version, false), 1700);
                    } else {
                        show(version);
                    }
                });
        } catch (RuntimeException error) {
            handler.removeCallbacks(unresponsive);
            show(version);
        }
    }

    private void show(int version) {
        if (version != probeVersion || dialog != null || host.isFinishing() || host.isDestroyed()) return;
        PackageInfo info = WebViewCompat.getCurrentWebViewPackage(host);
        String webView = info == null ? "未找到 WebView 内核" : "WebView " + info.versionName;
        dialog = new AlertDialog.Builder(host)
            .setTitle("栖间页面未加载")
            .setMessage("可以重新打开安装包内的界面。不会清除聊天记录、记忆或配置。\n\n" + webView)
            .setNegativeButton("稍后", (d, w) -> {})
            .setPositiveButton("重载内置界面", (d, w) -> {
                bridge.setServerAssetPath(Bridge.DEFAULT_WEB_ASSET_DIR);
                start();
            })
            .create();
        dialog.setOnDismissListener(d -> { if (d == dialog) dialog = null; });
        dialog.show();
    }
}
