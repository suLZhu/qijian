package com.sulzhu.aihome;

import android.Manifest;
import android.app.ActivityManager;
import android.content.ContentResolver;
import android.content.ContentUris;
import android.content.ContentValues;
import android.database.Cursor;
import android.os.Environment;
import android.provider.MediaStore;
import android.app.Dialog;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.ColorDrawable;
import android.text.TextUtils;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.app.DownloadManager;
import android.app.NotificationManager;
import android.content.BroadcastReceiver;
import android.content.IntentFilter;
import androidx.core.content.FileProvider;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import androidx.core.content.ContextCompat;
import android.net.Uri;
import android.os.Build;
import android.os.PowerManager;
import android.provider.Settings;
import android.util.Log;
import android.webkit.JavascriptInterface;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * 注入到主 WebView 的 AiHomeSystem JS 接口（与 AiHomeOAuth 同一套桥）。
 * 设计边界：只做「检测真实状态 → 简短说明（前端） → 申请权限 / 跳转正确的系统设置页」，
 * 绝不假装能修改 Android 系统策略，也不接受前端传来的任意 Intent / 任意 URL。
 */
final class SystemBridge {
    private static final int REQ_NOTIFICATIONS = 4401;
    private final MainActivity activity;
    private String pendingUpdateUrl;
    private String pendingInstallApkPath;
    private boolean waitingInstallPermission;
    private Dialog activeUpdateDialog;
    // 195：当前更新下载 id（取消/重试用）；用户取消后轮询线程不再回报。
    private volatile long activeUpdateDownloadId = -1;
    private volatile boolean updateDownloadCancelled;
    private static final long UPDATE_STALL_MS = 45000;
    private static final int UPDATE_MAX_ATTEMPTS = 3;
    private final java.util.concurrent.ConcurrentHashMap<String, java.util.concurrent.atomic.AtomicBoolean> pendingModelRequests = new java.util.concurrent.ConcurrentHashMap<>();
    private static final int MODEL_BUFFER_CHARS = 24 * 1024 * 1024;
    private static final long MODEL_BUFFER_RETENTION_MS = 10 * 60 * 1000L;
    private final android.os.Handler modelBufferExpiry = new android.os.Handler(android.os.Looper.getMainLooper());
    private static final String MODEL_BUFFER_ERROR = "{\"type\":\"error\",\"message\":\"后台模型响应缓存已满，请保持应用在前台重试\"}";
    private final java.util.concurrent.ConcurrentHashMap<String, ModelStreamBuffer> modelEvents = new java.util.concurrent.ConcurrentHashMap<>();
    private final java.util.concurrent.ConcurrentHashMap<String, java.net.HttpURLConnection> streams = new java.util.concurrent.ConcurrentHashMap<>();

    SystemBridge(MainActivity activity) { this.activity = activity; GenerationDesktopBubble.bindChatActivity(activity); }

    private Context ctx() { return activity.getApplicationContext(); }

    @JavascriptInterface
    public boolean loadPosterSticker(String id, String url) {
        return PosterStickerLoader.load(activity, id, url);
    }

    /** 保存用户确认的聊天海报；失败时返回原因，不伪报成功。 */
    @JavascriptInterface
    public String saveImageToGallery(String filename, String base64) {
        Uri uri = null;
        try {
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.Q) throw new Exception("Android 9 及以下暂不支持保存相册");
            if (base64 == null || base64.length() > 20000000) throw new Exception("图片过大");
            byte[] data = android.util.Base64.decode(base64, android.util.Base64.DEFAULT);
            if (data.length < 8 || data[0] != (byte) 0x89 || data[1] != 0x50 || data[2] != 0x4e || data[3] != 0x47) throw new Exception("图片格式无效");
            ContentResolver resolver = ctx().getContentResolver();
            ContentValues values = new ContentValues();
            values.put(MediaStore.MediaColumns.DISPLAY_NAME, "qijian-" + System.currentTimeMillis() + ".png");
            values.put(MediaStore.MediaColumns.MIME_TYPE, "image/png");
            values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/Qijian");
            values.put(MediaStore.MediaColumns.IS_PENDING, 1);
            uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values);
            if (uri == null) throw new Exception("无法创建相册图片");
            try (OutputStream out = resolver.openOutputStream(uri)) {
                if (out == null) throw new Exception("无法写入相册");
                out.write(data);
            }
            ContentValues done = new ContentValues(); done.put(MediaStore.MediaColumns.IS_PENDING, 0);
            if (resolver.update(uri, done, null, null) != 1) throw new Exception("无法完成相册保存");
            return new JSONObject().put("ok", true).toString();
        } catch (Exception error) {
            if (uri != null) try { ctx().getContentResolver().delete(uri, null, null); } catch (Exception ignored) {}
            try { return new JSONObject().put("ok", false).put("error", error.getMessage()).toString(); } catch (Exception ignored) { return "{\"ok\":false}"; }
        }
    }

    @JavascriptInterface
    public void clearWebCache() {
        activity.runOnUiThread(() -> {
            if (activity.getBridge() != null && activity.getBridge().getWebView() != null) {
                activity.getBridge().getWebView().clearCache(true);
            }
        });
    }

    @JavascriptInterface
    public String status() {
        try {
            Context c = ctx();
            return new JSONObject()
                .put("sdk", Build.VERSION.SDK_INT)
                .put("notifications", SystemNotifier.notificationsEnabled(c))
                .put("lockScreen", SystemNotifier.lockScreenAvailable(c))
                .put("background", !backgroundRestricted(c))
                .put("battery", ignoringBatteryOptimizations(c))
                .put("overlay", canDrawOverlay(c))
                .put("fullScreen", fullScreenAvailable(c))
                .toString();
        } catch (Exception e) {
            return "{}";
        }
    }

    @JavascriptInterface
    public void modelHttp(String id, String policy, String method, String url, String headersJson, String body) {
        modelHttpInternal(id, policy, method, url, headersJson, body, false);
    }

    @JavascriptInterface
    public void modelHttpBinary(String id, String policy, String method, String url, String headersJson, String body) {
        modelHttpInternal(id, policy, method, url, headersJson, body, true, false);
    }

    // 公开网页读页路（web_read/搜索）：3xx 原样交回 JS 逐跳校验跟随，
    // 连接前解析域名并拦截解析到内网的地址。模型接口仍走 modelHttp，
    // 带凭据绝不自动跟随跳转、也不拦用户自设的局域网模型地址。
    @JavascriptInterface
    public void modelHttpPublic(String id, String policy, String method, String url, String headersJson, String body) {
        modelHttpInternal(id, policy, method, url, headersJson, body, false, true);
    }

    // 域名解析通道：JS 本地模式没有 DNS，借这里解析供 web_read 连接前
    // 校验。同步返回 JSON；解析失败如实报 ok:false，JS 侧 fail-closed。
    @JavascriptInterface
    public String resolveHost(String host) {
        try {
            String name = host == null ? "" : host.trim();
            if (name.isEmpty()) throw new java.io.IOException("主机名为空");
            java.util.concurrent.FutureTask<java.net.InetAddress[]> task =
                    new java.util.concurrent.FutureTask<>(() -> java.net.InetAddress.getAllByName(name));
            new Thread(task, "aihome-resolve").start();
            java.net.InetAddress[] addresses = task.get(5, java.util.concurrent.TimeUnit.SECONDS);
            JSONArray list = new JSONArray();
            for (java.net.InetAddress address : addresses) list.put(address.getHostAddress());
            return new JSONObject().put("ok", true).put("addresses", list).toString();
        } catch (Exception e) {
            try {
                return new JSONObject().put("ok", false)
                        .put("error", "域名解析失败：" + (e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage()))
                        .toString();
            } catch (Exception ignored) { return "{\"ok\":false,\"error\":\"域名解析失败\"}"; }
        }
    }

    // 与 JS isPrivateIp 同口径的内网/保留地址判定（连接前复检用）。
    private static boolean isPrivateAddress(java.net.InetAddress address) {
        if (address.isLoopbackAddress() || address.isLinkLocalAddress()
                || address.isSiteLocalAddress() || address.isMulticastAddress()
                || address.isAnyLocalAddress()) return true;
        byte[] b = address.getAddress();
        if (b.length == 4) {
            int a = b[0] & 0xff, c = b[1] & 0xff, d = b[2] & 0xff;
            if (a == 0 || a >= 240) return true;
            if (a == 100 && c >= 64 && c <= 127) return true; // CGNAT
            if (a == 192 && c == 0) return true;
            if (a == 198 && (c == 18 || c == 19)) return true;
            if (a == 198 && c == 51 && d == 100) return true;
            if (a == 203 && c == 0 && d == 113) return true;
            return false;
        }
        if (b.length == 16) {
            int a = b[0] & 0xff;
            if ((a & 0xfe) == 0xfc) return true; // fc00::/7 唯一本地
            // IPv4-mapped ::ffff:a.b.c.d 按内嵌 IPv4 判
            boolean mapped = true;
            for (int i = 0; i < 10; i++) if (b[i] != 0) { mapped = false; break; }
            if (mapped && (b[10] & 0xff) == 0xff && (b[11] & 0xff) == 0xff) {
                try {
                    return isPrivateAddress(java.net.InetAddress.getByAddress(
                            new byte[]{b[12], b[13], b[14], b[15]}));
                } catch (Exception e) { return true; }
            }
            return false;
        }
        return true; // 认不出的地址形态 fail-closed
    }

    @JavascriptInterface
    public void publicWebHttp(String id, String url, String headersJson) {
        modelHttpInternal(id, "public-web", "GET", url, headersJson, "", false);
    }

    private final java.util.concurrent.ConcurrentHashMap<String, okhttp3.Call> publicWebCalls = new java.util.concurrent.ConcurrentHashMap<>();

    private void modelHttpInternal(String id, String policy, String method, String url, String headersJson, String body, boolean binary) {
        modelHttpInternal(id, policy, method, url, headersJson, body, binary, false);
    }

    private void modelHttpInternal(String id, String policy, String method, String url, String headersJson, String body, boolean binary, boolean publicManual) {
        if (id == null || id.isEmpty()) return;
        // Publish a cancellation flag before starting the worker, including while resolving the proxy.
        java.util.concurrent.atomic.AtomicBoolean cancelled = new java.util.concurrent.atomic.AtomicBoolean();
        pendingModelRequests.put(id, cancelled);
        ModelStreamBuffer mailbox = new ModelStreamBuffer(MODEL_BUFFER_CHARS);
        modelEvents.put(id, mailbox);
        new Thread(() -> {
            java.net.HttpURLConnection conn = null;
            try {
                if ("public-web".equals(policy)) {
                    if (!"GET".equals(method) || binary || !body.isEmpty()) throw new java.io.IOException("只读公开网页");
                    okhttp3.Call call = PublicWebNetwork.open(url, headersJson);
                    publicWebCalls.put(id, call);
                    if (cancelled.get()) { call.cancel(); return; }
                    try (okhttp3.Response response = call.execute()) {
                        JSONObject responseHeaders = new JSONObject();
                        for (String key : response.headers().names())
                            responseHeaders.put(key, android.text.TextUtils.join(", ", response.headers(key)));
                        emitHttpStream(id, new JSONObject().put("type", "start").put("status", response.code()).put("headers", responseHeaders));
                        // JS validates Location before starting the next independent request.
                        if (response.code() < 300 || response.code() >= 400) {
                            okhttp3.ResponseBody payload = response.body();
                            if (payload != null) try (InputStream in = payload.byteStream()) {
                                emitModelBody(id, in, cancelled, mailbox, 2_500_001);
                            }
                        }
                        if (!cancelled.get()) emitHttpStream(id, new JSONObject().put("type", "done"));
                    }
                    return;
                }
                if (!"POST".equals(method) && !"GET".equals(method)) throw new java.io.IOException("不支持的模型请求方法");
                java.net.URL target = new java.net.URL(url);
                if (publicManual) {
                    // 连接前紧挨着解析校验（JS 已查过一遍，这里收 TOCTOU
                    // 窗口；解析与连接仍是两次解析，极端 DNS rebinding
                    // 不能百分百排除，如实记 P2）。解析失败 fail-closed。
                    java.net.InetAddress[] addresses;
                    try {
                        addresses = java.net.InetAddress.getAllByName(target.getHost());
                    } catch (Exception e) {
                        throw new java.io.IOException("已拦截：无法确认 " + target.getHost() + " 的解析地址，本次不读");
                    }
                    if (addresses.length == 0)
                        throw new java.io.IOException("已拦截：" + target.getHost() + " 没有解析结果，本次不读");
                    for (java.net.InetAddress address : addresses) {
                        if (isPrivateAddress(address))
                            throw new java.io.IOException("已拦截：" + target.getHost() + " 解析到内网地址 " + address.getHostAddress());
                    }
                }
                conn = ModelNetwork.open(target, policy);
                streams.put(id, conn);
                if (cancelled.get()) return;
                conn.setRequestMethod(method);
                conn.setConnectTimeout(15000);
                boolean codexImage = "subscription".equals(policy)
                        && "chatgpt.com".equalsIgnoreCase(target.getHost())
                        && "/backend-api/codex/images/generations".equals(target.getPath());
                conn.setReadTimeout(codexImage ? 300000 : 120000);
                JSONObject headers = new JSONObject(headersJson);
                java.util.Iterator<String> keys = headers.keys();
                while (keys.hasNext()) {
                    String key = keys.next();
                    conn.setRequestProperty(key, headers.getString(key));
                }
                if ("POST".equals(method)) {
                    conn.setDoOutput(true);
                    if (binary && body.length() > 36 * 1024 * 1024) throw new java.io.IOException("上传文件过大");
                    byte[] out = binary ? android.util.Base64.decode(body, android.util.Base64.DEFAULT) : body.getBytes(StandardCharsets.UTF_8);
                    conn.setFixedLengthStreamingMode(out.length);
                    try (OutputStream os = conn.getOutputStream()) { os.write(out); }
                }
                int status = conn.getResponseCode();
                // 模型路 3xx 抛错（不带凭据跟随）；公开读页路把 3xx 与
                // Location 交回 JS，逐跳校验公开地址后由 JS 跟随。
                if (status >= 300 && status < 400 && !publicManual)
                    throw new java.io.IOException("上游返回重定向 HTTP " + status);
                JSONObject responseHeaders = new JSONObject();
                for (java.util.Map.Entry<String, java.util.List<String>> field : conn.getHeaderFields().entrySet()) {
                    if (field.getKey() != null) responseHeaders.put(field.getKey(), android.text.TextUtils.join(", ", field.getValue()));
                }
                emitHttpStream(id, new JSONObject().put("type", "start").put("status", status).put("headers", responseHeaders));
                if (status >= 300 && status < 400) {
                    // 跳转响应体不要：直接结束，JS 读 Location 跟下一跳。
                    if (!cancelled.get()) emitHttpStream(id, new JSONObject().put("type", "done"));
                    return;
                }
                try (InputStream in = status >= 400 ? conn.getErrorStream() : conn.getInputStream()) {
                    if (in != null) {
                        emitModelBody(id, in, cancelled, mailbox, Long.MAX_VALUE);
                    }
                }
                if (!cancelled.get()) emitHttpStream(id, new JSONObject().put("type", "done"));
            } catch (Exception e) {
                String label = "subscription".equals(policy) ? "经订阅代理请求失败：" : "直连请求失败：";
                try {
                    if (!cancelled.get()) emitHttpStream(id, new JSONObject().put("type", "error").put("message",
                        label + (e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage())));
                } catch (Exception ignored) { }
            } finally {
                streams.remove(id);
                publicWebCalls.remove(id);
                pendingModelRequests.remove(id);
                if (conn != null) conn.disconnect();
                // A renderer can navigate/reload and abandon a mailbox without
                // ever calling cancel. Do not retain its response indefinitely.
                if (modelEvents.get(id) == mailbox) {
                    modelBufferExpiry.postDelayed(() -> modelEvents.remove(id, mailbox), MODEL_BUFFER_RETENTION_MS);
                }
            }
        }, "aihome-model-http").start();
    }

    private void emitModelBody(String id, InputStream in, java.util.concurrent.atomic.AtomicBoolean cancelled,
            ModelStreamBuffer mailbox, long remaining) throws Exception {
        byte[] buf = new byte[8192];
        int n;
        while (remaining > 0 && !cancelled.get() && !mailbox.isTerminal()
                && (n = in.read(buf,0,(int)Math.min(buf.length,remaining))) != -1) {
            remaining -= n;
            String bytes = android.util.Base64.encodeToString(buf, 0, n, android.util.Base64.NO_WRAP);
            emitHttpStream(id, new JSONObject().put("type", "chunk").put("bytes", bytes));
        }
    }

    @JavascriptInterface
    public void httpStreamCancel(String id) {
        try {
            modelEvents.remove(id);
            java.util.concurrent.atomic.AtomicBoolean cancelled = pendingModelRequests.get(id);
            if (cancelled != null) cancelled.set(true);
            okhttp3.Call publicCall = publicWebCalls.remove(id);
            if (publicCall != null) publicCall.cancel();
            java.net.HttpURLConnection conn = streams.remove(id);
            if (conn != null) conn.disconnect();
        } catch (Exception ignored) { }
    }

    @JavascriptInterface
    public String takeModelStreamEvents(String id) {
        ModelStreamBuffer mailbox = modelEvents.get(id);
        if (mailbox == null) {
            return "[{\"type\":\"error\",\"message\":\"模型响应已不可用，请重新生成\"}]";
        }
        JSONArray batch = new JSONArray();
        for (String event : mailbox.drain(192 * 1024)) batch.put(event);
        if (mailbox.isFinished()) modelEvents.remove(id, mailbox);
        else if (mailbox.hasPending()) notifyModelEvents(id);
        return batch.toString();
    }

    private void notifyModelEvents(String id) {
        activity.evalJs("window.__aihomeModelStreamReady&&window.__aihomeModelStreamReady("
            + JSONObject.quote(id) + ")");
    }

    private void emitHttpStream(String id, JSONObject payload) {
        ModelStreamBuffer mailbox = modelEvents.get(id);
        if (mailbox == null) return;
        String type = payload.optString("type");
        if (mailbox.offer(payload.toString(), "done".equals(type) || "error".equals(type), MODEL_BUFFER_ERROR)) {
            notifyModelEvents(id);
        }
    }

    /** 兜底内置浏览器：只接受 http/https，交给 WebViewActivity。 */
    @JavascriptInterface
    public boolean openWebView(String url, String title) {
        try {
            java.net.URL u = new java.net.URL(url == null ? "" : url);
            String protocol = u.getProtocol();
            if (!"http".equalsIgnoreCase(protocol) && !"https".equalsIgnoreCase(protocol)) return false;
            Intent intent = new Intent(activity, WebViewActivity.class);
            intent.putExtra("url", url);
            intent.putExtra("title", title == null ? "" : title);
            activity.startActivity(intent);
            return true;
        } catch (Exception e) { return false; }
    }

    /** 当前安装包的版本名（versionName），供「关于栖间」显示。 */
    @JavascriptInterface
    public String appVersion() {
        try { return activity.getPackageManager().getPackageInfo(activity.getPackageName(), 0).versionName; } catch (Exception e) { return ""; }
    }

    /** 当前安装包 versionCode，供应用内更新与官方 release 比对。 */
    @JavascriptInterface
    public int appVersionCode() {
        try {
            if (Build.VERSION.SDK_INT >= 28) {
                return (int) activity.getPackageManager().getPackageInfo(activity.getPackageName(), 0).getLongVersionCode();
            }
            return activity.getPackageManager().getPackageInfo(activity.getPackageName(), 0).versionCode;
        } catch (Exception e) { return 0; }
    }

    private boolean canInstallPackages() {
        return Build.VERSION.SDK_INT < 26 || activity.getPackageManager().canRequestPackageInstalls();
    }

    private void requestInstallPermission() {
        try {
            Intent intent = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:" + activity.getPackageName()));
            activity.startActivity(intent);
        } catch (Exception e) {
            notifyUpdateProgress(0, "failed", "无法打开安装权限设置：" + e.getMessage());
            android.widget.Toast.makeText(ctx(), "无法打开安装权限设置，原因已显示在页面上", android.widget.Toast.LENGTH_LONG).show();
        }
    }

    private void notifyUpdateProgress(int percent, String state, String error) {
        notifyUpdateProgress(percent, state, error, "");
    }

    private void notifyUpdateProgress(int percent, String state, String error, String detail) {
        activity.evalJs("(function(){if(window.__aihomeUpdateProgress)window.__aihomeUpdateProgress("
            + percent + ",'" + state + "','" + jsSafe(error) + "','" + jsSafe(detail) + "')})();");
    }

    private static String jsSafe(String value) {
        return value == null ? "" : value.replace("\\", "\\\\").replace("'", "\\'")
            .replace("\n", " ").replace("\r", " ");
    }

    private static String formatBytes(long bytes) {
        if (bytes <= 0) return "0 MB";
        if (bytes < 1024L * 1024) return Math.max(1, Math.round(bytes / 1024.0)) + " KB";
        return String.format(java.util.Locale.US, "%.1f MB", bytes / 1024.0 / 1024.0);
    }

    private static String downloadFailureReason(int reason) {
        String known;
        switch (reason) {
            case 1000: known = "下载地址已失效（404）"; break;
            case 1001: known = "下载地址无法访问"; break;
            case 1002: known = "网络连接中断"; break;
            case 1004: known = "服务器返回了错误响应"; break;
            case 1005: known = "下载文件校验失败"; break;
            case 1006: known = "手机存储空间不足"; break;
            case 1007: known = "下载被系统取消"; break;
            case 1008: known = "下载文件无法写入"; break;
            case 1009: known = "下载地址跳转异常"; break;
            default: known = "系统下载出错"; break;
        }
        return "下载失败：" + known + "（代码 " + reason + "）";
    }

    private static String downloadPausedReason(int reason) {
        switch (reason) {
            case 1: return "等待网络恢复";
            case 2: return "等待可用网络";
            case 3: return "已排队等待下载";
            case 4: return "网络不稳定，系统暂停了下载";
            default: return "系统暂停了下载";
        }
    }

    /** 前端「取消」：停掉当前下载并清掉待办，页面立刻恢复可重试状态。 */
    @JavascriptInterface
    public void cancelAppUpdate() {
        updateDownloadCancelled = true;
        long id = activeUpdateDownloadId;
        activeUpdateDownloadId = -1;
        synchronized (this) {
            pendingUpdateUrl = null;
            pendingInstallApkPath = null;
            waitingInstallPermission = false;
        }
        if (id >= 0) {
            try {
                DownloadManager dm = (DownloadManager) ctx().getSystemService(Context.DOWNLOAD_SERVICE);
                if (dm != null) dm.remove(id);
            } catch (Exception ignored) { }
        }
        activity.runOnUiThread(() -> {
            if (activeUpdateDialog != null) activeUpdateDialog.dismiss();
        });
        notifyUpdateProgress(0, "cancelled", "");
    }

    /**
     * 官方仓库更新入口（181）：只认 github.com/suLZhu/qijian 的 release APK。
     * 确认弹窗 → 应用内下载（进度回调）→ 拉起安装；备份只按时间计划跑，更新不触发备份；
     * 没安装权限先去系统设置授权，回来自动继续。
     */
    @JavascriptInterface
    public void installAppUpdate(String apkUrl, String versionLabel, String notes) {
        final String url = apkUrl == null ? "" : apkUrl.trim();
        boolean official = url.startsWith("https://github.com/suLZhu/qijian/releases/download/")
            && url.toLowerCase().endsWith(".apk");
        if (!official) {
            android.widget.Toast.makeText(ctx(), "只接受官方仓库的更新包", android.widget.Toast.LENGTH_LONG).show();
            notifyUpdateProgress(0, "failed", "只接受官方仓库的更新包");
            return;
        }
        synchronized (this) {
            if (waitingInstallPermission && !canInstallPackages()) {
                // 上次卡在安装权限：再点更新直接重开授权页，不静默无反应。
                activity.runOnUiThread(() -> {
                    notifyUpdateProgress(0, "permission", "");
                    requestInstallPermission();
                });
                return;
            }
        }
        updateDownloadCancelled = false;
        activity.runOnUiThread(() -> showUpdateDialog(
            "发现新版本 " + (versionLabel == null || versionLabel.isEmpty() ? "" : versionLabel),
            notes == null || notes.isEmpty() ? "是否下载并安装？备份只按时间计划自动跑，更新前不自动备份；覆盖安装不丢数据，不要卸载。" : notes,
            url));
    }

    /** 读取系统剪贴板：长 API Key 直接粘贴，不用手打。 */
    @JavascriptInterface
    public String readClipboard() {
        try {
            ClipboardManager manager = (ClipboardManager) activity.getSystemService(Context.CLIPBOARD_SERVICE);
            if (manager == null || !manager.hasPrimaryClip()) return "";
            ClipData clip = manager.getPrimaryClip();
            if (clip == null || clip.getItemCount() == 0) return "";
            CharSequence text = clip.getItemAt(0).coerceToText(activity);
            return text == null ? "" : text.toString();
        } catch (Exception e) { return ""; }
    }

    /** Copy text explicitly selected in chat; don't show its contents in Android's clipboard overlay. */
    @JavascriptInterface
    public boolean writeClipboard(String text) {
        if (text == null || text.isEmpty() || text.length() > 1000000) return false;
        try {
            ClipboardManager manager = (ClipboardManager) activity.getSystemService(Context.CLIPBOARD_SERVICE);
            if (manager == null) return false;
            ClipData clip = ClipData.newPlainText("栖间消息", text);
            android.os.PersistableBundle extras = new android.os.PersistableBundle();
            extras.putBoolean("android.content.extra.IS_SENSITIVE", true);
            clip.getDescription().setExtras(extras);
            manager.setPrimaryClip(clip);
            return true;
        } catch (Exception e) { return false; }
    }

    // Custom Tabs use the current browser's own session. Qijian receives
    // neither the login result nor the browser's cookies.
    @JavascriptInterface
    public boolean openWidgetBrowser(String url) {
        try {
            if (url == null || url.length() > 2048) return false;
            URL parsed = new URL(url);
            if (!"https".equalsIgnoreCase(parsed.getProtocol()) || parsed.getUserInfo() != null ||
                parsed.getHost().isEmpty() || (parsed.getPort() != -1 && parsed.getPort() != 443)) return false;
            Intent ordinary = SubscriptionOAuthBridge.systemBrowserIntent(activity,url);
            String browser = ordinary.getPackage();
            if (browser == null) return false;
            Intent service = new Intent("android.support.customtabs.action.CustomTabsService").setPackage(browser);
            if (activity.getPackageManager().resolveService(service,0) == null) return false;
            Intent tab = new Intent(ordinary);
            // Matches the AndroidX CustomTabsIntent contract for a tab without a pre-bound session.
            android.os.Bundle extras = new android.os.Bundle();
            extras.putBinder("android.support.customtabs.extra.SESSION",null);
            extras.putInt("android.support.customtabs.extra.TITLE_VISIBILITY",1);
            tab.putExtras(extras);
            activity.runOnUiThread(() -> {
                try { activity.startActivity(tab); }
                catch (RuntimeException unsupported) {
                    try { activity.startActivity(ordinary); } catch (RuntimeException unavailable) { }
                }
            });
            return true;
        } catch (Exception unavailable) { return false; }
    }

    /** 外部 HTTPS 页面走同一个系统浏览器选择，不在站内 WebView 登录。 */
    @JavascriptInterface
    public void openUrl(String url) {
        try {
            java.net.URL u = new java.net.URL(url);
            if (!"https".equalsIgnoreCase(u.getProtocol()) || u.getUserInfo() != null ||
                (u.getPort() != -1 && u.getPort() != 443)) return;
            activity.runOnUiThread(() -> {
                try { activity.startActivity(SubscriptionOAuthBridge.systemBrowserIntent(activity,url)); }
                catch (RuntimeException ignored) { }
            });
        } catch (Exception ignored) { }
    }

    private static String readAll(java.io.InputStream in) throws java.io.IOException {
        java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
        return out.toString("UTF-8");
    }

    /** Android 14+ 全屏通知（锁屏弹层）需要单独授权；旧系统默认可用。 */
    private boolean fullScreenAvailable(Context c) {
        if (Build.VERSION.SDK_INT < 34) return true;
        try {
            NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
            return nm == null || nm.canUseFullScreenIntent();
        } catch (Exception e) { return false; }
    }

    // ── 应用锁：只暴露名单 / PIN / 无障碍状态，不做点击自动化 ──────────────
    @JavascriptInterface
    public String appLockStatus() {
        try {
            return new JSONObject()
                .put("accessibility", AppLockStore.accessibilityEnabled(ctx()))
                .put("hasPin", AppLockStore.hasPin(ctx()))
                .put("locked", AppLockStore.locked(ctx()).size())
                .toString();
        } catch (Exception e) { return "{}"; }
    }

    @JavascriptInterface
    public String appLockApps() {
        return AppLockStore.apps(ctx()).toString();
    }

    @JavascriptInterface
    public String appLockSetLocked(String pkg, boolean locked) {
        try {
            AppLockStore.setLocked(ctx(), pkg, locked);
            return new JSONObject().put("ok", true).toString();
        } catch (Exception e) { return "{\"ok\":false}"; }
    }

    @JavascriptInterface
    public String appLockSetExcluded(String pkg, boolean excluded) {
        try {
            AppLockStore.setExcluded(ctx(), pkg, excluded);
            return new JSONObject().put("ok", true).toString();
        } catch (Exception e) { return "{}"; }
    }

    @JavascriptInterface
    public String appLockSetPin(String pin) {
        try {
            boolean ok = AppLockStore.setPin(ctx(), pin);
            return new JSONObject().put("ok", ok).put("error", ok ? "" : "PIN 需要 4–32 位").toString();
        } catch (Exception e) { return "{\"ok\":false,\"error\":\"保存失败\"}"; }
    }

    @JavascriptInterface
    public void appLockOpenSettings() {
        AppLockStore.openAccessibilitySettings(ctx());
    }

    private boolean backgroundRestricted(Context c) {
        if (Build.VERSION.SDK_INT < 28) return false; // 老系统没有这个 API，不伪造「正常」以外的数据
        try {
            ActivityManager am = (ActivityManager) c.getSystemService(Context.ACTIVITY_SERVICE);
            return am != null && am.isBackgroundRestricted();
        } catch (Exception e) { return false; }
    }

    private boolean ignoringBatteryOptimizations(Context c) {
        try {
            PowerManager pm = (PowerManager) c.getSystemService(Context.POWER_SERVICE);
            if (pm == null) return false;
            // API < 23 没有电池优化概念，视为已豁免（不受限）。
            if (Build.VERSION.SDK_INT < 23) return true;
            return pm.isIgnoringBatteryOptimizations(c.getPackageName());
        } catch (Exception e) { return false; }
    }

    private boolean canDrawOverlay(Context c) {
        if (Build.VERSION.SDK_INT < 23) return true;
        try { return Settings.canDrawOverlays(c); } catch (Exception e) { return false; }
    }

    /** 字体大小：只接收一个倍数，夹范围与写 textZoom 都由 MainActivity 统一处理。 */
    @JavascriptInterface
    public boolean textZoom(final String json) {
        try {
            JSONObject o = new JSONObject(json == null ? "{}" : json);
            final float factor = (float) o.optDouble("factor", 1.0);
            activity.runOnUiThread(() -> activity.setAppFontFactor(factor));
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    /** 点击状态行：token 白名单，前端无法指定任意 Activity / URL。 */
    @JavascriptInterface
    public void open(final String json) {
        activity.runOnUiThread(() -> {
            String action = "";
            try { action = new JSONObject(json == null ? "{}" : json).optString("action", ""); }
            catch (Exception ignored) { }
            switch (action) {
                case "notification_permission":
                    requestNotificationPermission();
                    break;
                case "app_notification_settings":
                    start(new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                        .putExtra(Settings.EXTRA_APP_PACKAGE, ctx().getPackageName()));
                    break;
                case "battery_optimization_request":
                    start(new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS)
                        .setData(Uri.parse("package:" + ctx().getPackageName())));
                    break;
                case "battery_optimization_settings":
                    start(new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS));
                    break;
                case "overlay_permission":
                    start(new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION)
                        .setData(Uri.parse("package:" + ctx().getPackageName())));
                    break;
                case "full_screen_intent_permission":
                    if (Build.VERSION.SDK_INT >= 34) {
                        start(new Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT)
                            .setData(Uri.parse("package:" + ctx().getPackageName())));
                    } else {
                        appDetails();
                    }
                    break;
                case "autostart_settings":
                    // 厂商自启动白名单没有公开标准 Intent，统一落到本 App 的系统详情页。
                    appDetails();
                    break;
                case "app_details":
                default:
                    appDetails();
                    break;
            }
        });
    }

    private void requestNotificationPermission() {
        if (Build.VERSION.SDK_INT >= 33 && !SystemNotifier.notificationsEnabled(ctx())) {
            try {
                activity.requestPermissions(new String[] { Manifest.permission.POST_NOTIFICATIONS }, REQ_NOTIFICATIONS);
                return;
            } catch (Exception ignored) { }
        }
        start(new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
            .putExtra(Settings.EXTRA_APP_PACKAGE, ctx().getPackageName()));
    }

    private void appDetails() {
        start(new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS)
            .setData(Uri.parse("package:" + ctx().getPackageName())));
    }

    private void start(Intent intent) {
        try {
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            activity.startActivity(intent);
        } catch (Exception e) {
            try {
                Intent fallback = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS)
                    .setData(Uri.parse("package:" + ctx().getPackageName()))
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                activity.startActivity(fallback);
            } catch (Exception ignored) { }
        }
    }

    /** Chat generation owns a foreground service while a stream/tool loop is in flight. */
    @JavascriptInterface
    public boolean generation(String json) {
        try {
            JSONObject body = new JSONObject(json == null ? "{}" : json);
            String action = body.optString("action", "");
            Intent intent = new Intent(ctx(), GenerationService.class);
            if ("start".equals(action)) {
                intent.setAction(GenerationService.ACTION_START);
                intent.putExtra("assistantName", body.optString("assistantName", "栖间"));
                intent.putExtra("assistantId", body.optString("assistantId", ""));
                intent.putExtra("conversationId", body.optString("conversationId", ""));
                intent.putExtra("messageId", body.optString("messageId", ""));
                intent.putExtra("liveUpdate", body.optBoolean("liveUpdate", false));
                String owner = body.optString("messageId", "");
                if (owner.isEmpty()) return false;
                GenerationService.expect(owner);
                try { ContextCompat.startForegroundService(ctx(), intent); }
                catch (Exception e) {
                    GenerationService.forget(owner);
                    android.util.Log.w("AiHome:gen", "fgs_start_rejected " + e.getClass().getSimpleName());
                    return false;
                }
                return true;
            }
            if ("progress".equals(action)) {
                String owner = body.optString("messageId", "");
                String phase = body.optString("phase", "");
                activity.runOnUiThread(() -> GenerationService.updateProgress(owner, phase));
                return true;
            }
            if ("stop".equals(action)) {
                // Release only this generation; another assistant or timed task may still run.
                String owner = body.optString("messageId", "");
                boolean completed = body.optBoolean("completed", false);
                activity.runOnUiThread(() -> GenerationService.release(owner, completed));
                return true;
            }
        } catch (Exception ignored) { }
        return false;
    }

    @JavascriptInterface
    public boolean notify(String json) {
        try { return SystemNotifier.post(ctx(), new JSONObject(json == null ? "{}" : json)); }
        catch (Exception e) { return false; }
    }

    @JavascriptInterface
    public void clearConversationNotifications(String assistantId, String conversationId) {
        SystemNotifier.clearConversation(ctx(), assistantId, conversationId);
    }

    @JavascriptInterface
    public void syncChannels(String json) {
        try {
            JSONObject body = new JSONObject(json == null ? "{}" : json);
            JSONArray channels = body.optJSONArray("channels");
            SystemNotifier.ensureChannels(ctx(), channels == null ? new JSONArray() : channels);
        } catch (Exception ignored) { }
    }

    /** 冷启动时页面还没装载：先把 payload 存住，等 JS 来取，取走即清空。 */
    @JavascriptInterface
    public String pendingOpen() {
        return SystemStore.takePendingOpen(ctx());
    }

    @JavascriptInterface
    public String deliveredKeys() {
        JSONArray out = new JSONArray();
        for (String key : SystemStore.deliveredKeys(ctx())) out.put(key);
        return out.toString();
    }

    // ── 备份文件：固定写到手机「下载/栖间/」，Android 10+ 走 MediaStore，免存储权限 ──
    // 分块流式桥（212MB 真机整串过桥 OOM 修复）：JS 按 ≤512K 字符切片，
    // Java 会话持有 OutputStream/InputStream 增量读写，整份内容永不以
    // String+byte[] 双份形态进 Java 堆。旧 saveBackup/readBackup 整串
    // 方法保留兼容旧 JS，但内部同样分块写、读只许小文件。
    private static final String BACKUP_DIR_NAME = "栖间";
    private static final String POOL_DIR_NAME = "图片";
    private static final long BACKUP_SESSION_TTL_MS = 15 * 60 * 1000L;
    private static final int BACKUP_READ_CHUNK_BYTES = 384 * 1024;
    private static final int BACKUP_WRITE_CHUNK_MAX_CHARS = 2 * 1024 * 1024;
    private static final int BACKUP_LEGACY_READ_MAX_CHARS = 8 * 1024 * 1024;
    private final java.util.concurrent.ConcurrentHashMap<String, BackupWriteSession> backupWriteSessions =
        new java.util.concurrent.ConcurrentHashMap<>();
    private final java.util.concurrent.ConcurrentHashMap<String, BackupReadSession> backupReadSessions =
        new java.util.concurrent.ConcurrentHashMap<>();

    private static final class BackupWriteSession {
        final String id;
        final String name;
        final long createdAt = System.currentTimeMillis();
        Uri uri;
        File file;
        OutputStream out;
        long bytes;
        boolean finished;
        boolean pool;
        BackupWriteSession(String id, String name) { this.id = id; this.name = name; }
    }

    private static final class BackupReadSession {
        final String id;
        final String name;
        final long createdAt = System.currentTimeMillis();
        InputStream in;
        long bytes;
        boolean finished;
        boolean pool;
        BackupReadSession(String id, String name) { this.id = id; this.name = name; }
    }

    private Uri findBackup(String name) throws Exception { return findInBackupDir(name, null, false); }
    // 池文件只认已提交（IS_PENDING=0）的行：写入中断留下的 pending
    // 行内容不完整，认它已存在会让这张图永远不重写、备份假完整。
    private Uri findPoolFile(String name) throws Exception { return findInBackupDir(name, POOL_DIR_NAME, true); }
    private Uri findInBackupDir(String name, String subDir, boolean committedOnly) throws Exception {
        if (Build.VERSION.SDK_INT < 29) return null;
        ContentResolver resolver = ctx().getContentResolver();
        String[] projection = { MediaStore.MediaColumns._ID };
        String selection = MediaStore.MediaColumns.DISPLAY_NAME + "=? AND "
            + MediaStore.MediaColumns.RELATIVE_PATH + "=?"
            + (committedOnly ? " AND " + MediaStore.MediaColumns.IS_PENDING + "=0" : "");
        String[] args = { name, Environment.DIRECTORY_DOWNLOADS + "/" + BACKUP_DIR_NAME
            + (subDir == null ? "/" : "/" + subDir + "/") };
        try (Cursor cursor = resolver.query(MediaStore.Downloads.EXTERNAL_CONTENT_URI, projection, selection, args, null)) {
            if (cursor == null) throw new Exception("无法确认备份目录");
            if (cursor.moveToFirst()) {
                long id = cursor.getLong(0);
                return ContentUris.withAppendedId(MediaStore.Downloads.EXTERNAL_CONTENT_URI, id);
            }
        }
        return null;
    }

    // 结构化错误：errorCode 供 JS 分类（capacity 才腾挪，oom/io 不误触发），
    // error 带真实异常类名与短消息，不再只剩笼统 Java exception。
    private static String backupErrorCode(Throwable e) {
        if (e instanceof OutOfMemoryError) return "oom";
        String message = e.getMessage() == null ? "" : e.getMessage();
        String lower = message.toLowerCase(java.util.Locale.ROOT);
        if (lower.contains("enospc") || lower.contains("no space") || message.contains("空间不足")) return "capacity";
        if (message.contains("分块读取")) return "too_large";
        if (e instanceof java.io.FileNotFoundException) return "not_found";
        return "io";
    }

    private String backupErrorJson(Throwable e, boolean cleanupHandled) {
        String code = backupErrorCode(e);
        try { Log.e("AiHome:backup", "backup bridge error code=" + code, e); } catch (Throwable ignored) { }
        String message = e.getMessage() == null ? "" : e.getMessage();
        if (message.length() > 240) message = message.substring(0, 240);
        try {
            return new JSONObject().put("ok", false).put("cleanupHandled", cleanupHandled)
                .put("errorCode", code)
                .put("error", e.getClass().getSimpleName() + (message.isEmpty() ? "" : "：" + message)).toString();
        } catch (Throwable ignored) {
            return "{\"ok\":false,\"cleanupHandled\":" + cleanupHandled + ",\"errorCode\":\"" + code + "\",\"error\":\"保存失败\"}";
        }
    }

    private String backupErrorJson(String code, String message, boolean cleanupHandled) {
        try {
            return new JSONObject().put("ok", false).put("cleanupHandled", cleanupHandled)
                .put("errorCode", code).put("error", message).toString();
        } catch (Throwable ignored) {
            return "{\"ok\":false,\"cleanupHandled\":" + cleanupHandled + ",\"errorCode\":\"" + code + "\",\"error\":\"保存失败\"}";
        }
    }

    private String backupCollision(String name) {
        try {
            return new JSONObject().put("ok", false).put("collision", true).put("cleanupHandled", true)
                .put("errorCode", "collision")
                .put("error", "备份文件已存在，未覆盖：" + name).toString();
        } catch (Throwable ignored) { return "{\"ok\":false,\"collision\":true,\"cleanupHandled\":true,\"errorCode\":\"collision\"}"; }
    }

    private File backupDir() {
        File dir = new File(Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS), BACKUP_DIR_NAME);
        if (!dir.exists()) dir.mkdirs();
        return dir;
    }

    private static String safeBackupName(String filename) {
        String name = filename == null ? "" : filename.trim();
        name = name.replaceAll("[\\\\/:*?\"<>|]", "_");
        if (name.isEmpty()) return "";
        if (!name.endsWith(".json")) name += ".json";
        if (name.length() > 120) name = name.substring(0, 116) + ".json";
        return name;
    }

    private static void closeQuietly(OutputStream out) {
        if (out != null) try { out.close(); } catch (Throwable ignored) { }
    }

    private static void closeQuietly(InputStream in) {
        if (in != null) try { in.close(); } catch (Throwable ignored) { }
    }

    // 关流并删 pending 残文件；删没删掉如实返回，绝不假报 cleanupHandled。
    private boolean deletePendingBackup(BackupWriteSession session) {
        closeQuietly(session.out);
        session.out = null;
        boolean handled = true;
        if (session.uri != null) {
            try {
                if (ctx().getContentResolver().delete(session.uri, null, null) <= 0) handled = false;
            } catch (Throwable ignored) { handled = false; }
            session.uri = null;
        }
        if (session.file != null) {
            try {
                if (session.file.exists() && !session.file.delete()) handled = false;
            } catch (Throwable ignored) { handled = false; }
            session.file = null;
        }
        return handled;
    }

    // 会话泄漏清理：JS 崩掉/页面重载留下的会话超时后关流删残文件，
    // 不让 pending 文件一直占空间。每次 begin 时顺手扫。
    private void sweepExpiredBackupSessions() {
        long now = System.currentTimeMillis();
        for (java.util.Map.Entry<String, BackupWriteSession> entry : backupWriteSessions.entrySet()) {
            BackupWriteSession session = entry.getValue();
            if (now - session.createdAt > BACKUP_SESSION_TTL_MS
                && backupWriteSessions.remove(entry.getKey(), session)) {
                synchronized (session) {
                    if (!session.finished) { session.finished = true; deletePendingBackup(session); }
                }
            }
        }
        for (java.util.Map.Entry<String, BackupReadSession> entry : backupReadSessions.entrySet()) {
            BackupReadSession session = entry.getValue();
            if (now - session.createdAt > BACKUP_SESSION_TTL_MS
                && backupReadSessions.remove(entry.getKey(), session)) {
                synchronized (session) {
                    if (!session.finished) { session.finished = true; closeQuietly(session.in); session.in = null; }
                }
            }
        }
    }

    private void checkBackupSpace(long expectedBytes) throws java.io.IOException {
        if (expectedBytes <= 0) return;
        long available = -1;
        try {
            android.os.StatFs stat = new android.os.StatFs(
                Environment.getExternalStoragePublicDirectory(Environment.DIRECTORY_DOWNLOADS).getPath());
            available = stat.getAvailableBytes();
        } catch (Throwable ignored) { /* 查不到可用空间不拦写入，写时 ENOSPC 会结构化报 capacity */ }
        if (available >= 0 && available < expectedBytes) throw new java.io.IOException(
            "手机存储空间不足：备份约 " + (expectedBytes / 1048576) + "MB，可用约 " + (available / 1048576) + "MB");
    }

    @JavascriptInterface
    public String saveBackupBegin(String filename, long expectedBytes) {
        BackupWriteSession session = null;
        try {
            sweepExpiredBackupSessions();
            String name = safeBackupName(filename);
            if (name.isEmpty()) return backupErrorJson("invalid", "文件名无效", true);
            if (backupWriteSessions.size() >= 4)
                return backupErrorJson("session", "备份写入会话过多，请稍后重试", true);
            checkBackupSpace(expectedBytes);
            session = new BackupWriteSession(java.util.UUID.randomUUID().toString(), name);
            if (Build.VERSION.SDK_INT >= 29) {
                ContentResolver resolver = ctx().getContentResolver();
                // 异名碰撞检查在 begin：绝不覆盖已有恢复点。
                if (findBackup(name) != null) return backupCollision(name);
                ContentValues values = new ContentValues();
                values.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
                values.put(MediaStore.MediaColumns.MIME_TYPE, "application/json");
                values.put(MediaStore.MediaColumns.RELATIVE_PATH, Environment.DIRECTORY_DOWNLOADS + "/" + BACKUP_DIR_NAME);
                values.put(MediaStore.MediaColumns.IS_PENDING, 1);
                session.uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                if (session.uri == null) throw new java.io.IOException("无法创建备份文件");
                OutputStream raw = resolver.openOutputStream(session.uri);
                if (raw == null) throw new java.io.IOException("无法写入备份文件");
                session.out = new java.io.BufferedOutputStream(raw, 65536);
            } else {
                File file = new File(backupDir(), name);
                if (!file.createNewFile()) return backupCollision(name);
                session.file = file;
                session.out = new java.io.BufferedOutputStream(new FileOutputStream(file), 65536);
            }
            backupWriteSessions.put(session.id, session);
            return new JSONObject().put("ok", true).put("id", session.id).put("name", name).toString();
        } catch (Throwable e) {
            boolean cleanupHandled = session == null || deletePendingBackup(session);
            return backupErrorJson(e, cleanupHandled);
        }
    }

    @JavascriptInterface
    public String saveBackupChunk(String id, String chunk) {
        BackupWriteSession session = id == null ? null : backupWriteSessions.get(id);
        if (session == null) return backupErrorJson("session", "备份写入会话已失效", false);
        synchronized (session) {
            if (session.finished) return backupErrorJson("session", "备份写入会话已结束", true);
            try {
                String text = chunk == null ? "" : chunk;
                if (text.length() > BACKUP_WRITE_CHUNK_MAX_CHARS)
                    throw new IllegalArgumentException("备份分块过大：" + text.length());
                // JS 切片保证不切开代理对，逐块 UTF-8 编码与整串编码逐字一致。
                byte[] bytes = text.getBytes(StandardCharsets.UTF_8);
                session.out.write(bytes);
                session.bytes += bytes.length;
                return new JSONObject().put("ok", true).put("bytes", session.bytes).toString();
            } catch (Throwable e) {
                // 块失败（含 OOM Error）立即 abort：关流删 pending 残文件，
                // 旧恢复点一份不动，清理结果如实回报。
                session.finished = true;
                backupWriteSessions.remove(session.id, session);
                boolean cleanupHandled = deletePendingBackup(session);
                return backupErrorJson(e, cleanupHandled);
            }
        }
    }

    @JavascriptInterface
    public String saveBackupCommit(String id) {
        BackupWriteSession session = id == null ? null : backupWriteSessions.remove(id);
        if (session == null) return backupErrorJson("session", "备份写入会话已失效", false);
        synchronized (session) {
            if (session.finished) return backupErrorJson("session", "备份写入会话已结束", true);
            session.finished = true;
            try {
                session.out.flush();
                session.out.close();
                session.out = null;
                String name = session.name;
                if (session.uri != null) {
                    ContentResolver resolver = ctx().getContentResolver();
                    ContentValues done = new ContentValues();
                    done.put(MediaStore.MediaColumns.IS_PENDING, 0);
                    if (resolver.update(session.uri, done, null, null) <= 0)
                        throw new java.io.IOException("备份文件未能提交");
                    // MediaStore 竞态下可能加后缀：回读实际文件名给 JS 校验。
                    try (Cursor cursor = resolver.query(session.uri,
                        new String[]{MediaStore.MediaColumns.DISPLAY_NAME}, null, null, null)) {
                        if (cursor == null || !cursor.moveToFirst() || cursor.getString(0) == null)
                            throw new java.io.IOException("无法确认新备份文件名");
                        name = cursor.getString(0);
                    }
                    session.uri = null;
                } else {
                    session.file = null;
                }
                Log.i("AiHome:gen", "backup_saved name=" + name + " bytes=" + session.bytes);
                return new JSONObject().put("ok", true).put("name", name).put("bytes", session.bytes)
                    .put("path", "下载/" + BACKUP_DIR_NAME + "/" + (session.pool ? POOL_DIR_NAME + "/" : "") + name).toString();
            } catch (Throwable e) {
                boolean cleanupHandled = deletePendingBackup(session);
                return backupErrorJson(e, cleanupHandled);
            }
        }
    }

    @JavascriptInterface
    public String saveBackupAbort(String id) {
        BackupWriteSession session = id == null ? null : backupWriteSessions.remove(id);
        if (session == null) {
            try {
                return new JSONObject().put("ok", false).put("cleanupHandled", false)
                    .put("errorCode", "session").put("alreadyGone", true)
                    .put("error", "备份写入会话已失效").toString();
            } catch (Throwable ignored) { return backupErrorJson("session", "备份写入会话已失效", false); }
        }
        synchronized (session) {
            if (session.finished) {
                try {
                    return new JSONObject().put("ok", true).put("cleanupHandled", true).toString();
                } catch (Throwable ignored) { return "{\"ok\":true,\"cleanupHandled\":true}"; }
            }
            session.finished = true;
            boolean cleanupHandled = deletePendingBackup(session);
            try {
                JSONObject result = new JSONObject().put("ok", cleanupHandled)
                    .put("cleanupHandled", cleanupHandled);
                if (!cleanupHandled) result.put("errorCode", "io").put("error", "备份残文件未能删除：" + session.name);
                return result.toString();
            } catch (Throwable ignored) {
                return "{\"ok\":" + cleanupHandled + ",\"cleanupHandled\":" + cleanupHandled + "}";
            }
        }
    }

    // 旧整串写入口保留兼容旧 JS：内容已整串过桥无法避免，但 Java 侧
    // 不再整份 getBytes，改走分块会话增量写。catch Throwable，OOM 不逃逸。
    @JavascriptInterface
    public String saveBackup(String filename, String content) {
        String text = content == null ? "" : content;
        String id = null;
        try {
            JSONObject begin = new JSONObject(saveBackupBegin(filename, text.length()));
            if (!begin.optBoolean("ok")) return begin.toString();
            id = begin.getString("id");
            int offset = 0;
            while (offset < text.length()) {
                int end = Math.min(offset + 512 * 1024, text.length());
                if (end < text.length() && Character.isHighSurrogate(text.charAt(end - 1))) end--;
                JSONObject chunk = new JSONObject(saveBackupChunk(id, text.substring(offset, end)));
                if (!chunk.optBoolean("ok")) return chunk.toString();
                offset = end;
            }
            return saveBackupCommit(id);
        } catch (Throwable e) {
            boolean cleanupHandled = id == null;
            if (id != null) {
                try { cleanupHandled = new JSONObject(saveBackupAbort(id)).optBoolean("cleanupHandled"); }
                catch (Throwable ignored) { cleanupHandled = false; }
            }
            return backupErrorJson(e, cleanupHandled);
        }
    }

    @JavascriptInterface
    public String listBackups() {
        JSONArray files = new JSONArray();
        try {
            if (Build.VERSION.SDK_INT >= 29) {
                ContentResolver resolver = ctx().getContentResolver();
                String[] projection = { MediaStore.MediaColumns.DISPLAY_NAME, MediaStore.MediaColumns.SIZE, MediaStore.MediaColumns.DATE_MODIFIED };
                String selection = MediaStore.MediaColumns.RELATIVE_PATH + "=?";
                String[] args = { Environment.DIRECTORY_DOWNLOADS + "/" + BACKUP_DIR_NAME + "/" };
                try (Cursor cursor = resolver.query(MediaStore.Downloads.EXTERNAL_CONTENT_URI, projection, selection, args,
                    MediaStore.MediaColumns.DATE_MODIFIED + " DESC")) {
                    if (cursor == null) throw new Exception("备份目录查询无结果，无法确认现有文件");
                    while (cursor.moveToNext()) {
                        String name = cursor.getString(0);
                        if (name == null || !name.toLowerCase().endsWith(".json")) continue;
                        files.put(new JSONObject().put("name", name)
                            .put("size", cursor.getLong(1))
                            .put("modifiedAt", cursor.getLong(2) * 1000L));
                    }
                }
            } else {
                File[] list = backupDir().listFiles();
                if (list == null) throw new Exception("无法读取备份目录");
                {
                    java.util.Arrays.sort(list, (a, b) -> Long.compare(b.lastModified(), a.lastModified()));
                    for (File file : list) {
                        if (!file.isFile() || !file.getName().toLowerCase().endsWith(".json")) continue;
                        files.put(new JSONObject().put("name", file.getName())
                            .put("size", file.length()).put("modifiedAt", file.lastModified()));
                    }
                }
            }
            return new JSONObject().put("ok", true).put("files", files).toString();
        } catch (Throwable e) {
            try {
                return new JSONObject().put("ok", false).put("errorCode", backupErrorCode(e))
                    .put("error", e.getMessage() == null ? "读取失败" : e.getMessage()).put("files", files).toString();
            } catch (Throwable ignored) { return "{\"ok\":false,\"files\":[]}"; }
        }
    }

    private InputStream openBackupInput(String name) throws Exception {
        if (Build.VERSION.SDK_INT >= 29) {
            Uri uri = findBackup(name);
            if (uri == null) throw new java.io.FileNotFoundException("找不到备份文件");
            InputStream in = ctx().getContentResolver().openInputStream(uri);
            if (in == null) throw new java.io.IOException("无法读取备份文件");
            return new java.io.BufferedInputStream(in, 65536);
        }
        return new java.io.BufferedInputStream(new FileInputStream(new File(backupDir(), name)), 65536);
    }

    @JavascriptInterface
    public String readBackupBegin(String filename) {
        BackupReadSession session = null;
        try {
            sweepExpiredBackupSessions();
            String name = safeBackupName(filename);
            if (name.isEmpty()) return backupErrorJson("invalid", "文件名无效", true);
            if (backupReadSessions.size() >= 4)
                return backupErrorJson("session", "备份读取会话过多，请稍后重试", true);
            session = new BackupReadSession(java.util.UUID.randomUUID().toString(), name);
            session.in = openBackupInput(name);
            backupReadSessions.put(session.id, session);
            return new JSONObject().put("ok", true).put("id", session.id).put("name", name).toString();
        } catch (Throwable e) {
            if (session != null) { closeQuietly(session.in); session.in = null; }
            return backupErrorJson(e, true);
        }
    }

    // 块以 base64 回传：避免 UTF-8 多字节在块界被切坏，也避免
    // JSONObject 把整份 content 再复制一份。JS 用 TextDecoder 流式解码。
    @JavascriptInterface
    public String readBackupChunk(String id) {
        BackupReadSession session = id == null ? null : backupReadSessions.get(id);
        if (session == null) return backupErrorJson("session", "备份读取会话已失效", true);
        synchronized (session) {
            if (session.finished) return backupErrorJson("session", "备份读取会话已结束", true);
            try {
                byte[] buffer = new byte[BACKUP_READ_CHUNK_BYTES];
                int total = 0;
                boolean eof = false;
                while (total < buffer.length) {
                    int n = session.in.read(buffer, total, buffer.length - total);
                    if (n < 0) { eof = true; break; }
                    total += n;
                }
                session.bytes += total;
                if (eof) {
                    session.finished = true;
                    backupReadSessions.remove(session.id, session);
                    closeQuietly(session.in);
                    session.in = null;
                }
                String data = total == 0 ? ""
                    : android.util.Base64.encodeToString(buffer, 0, total, android.util.Base64.NO_WRAP);
                return new JSONObject().put("ok", true).put("data", data)
                    .put("eof", eof).put("bytes", session.bytes).toString();
            } catch (Throwable e) {
                session.finished = true;
                backupReadSessions.remove(session.id, session);
                closeQuietly(session.in);
                session.in = null;
                return backupErrorJson(e, true);
            }
        }
    }

    @JavascriptInterface
    public String readBackupEnd(String id) {
        BackupReadSession session = id == null ? null : backupReadSessions.remove(id);
        if (session != null) {
            synchronized (session) {
                session.finished = true;
                closeQuietly(session.in);
                session.in = null;
            }
        }
        try { return new JSONObject().put("ok", true).toString(); }
        catch (Throwable ignored) { return "{\"ok\":true}"; }
    }

    // 旧整串读入口保留兼容，仅小文件：整份 String+JSONObject 复制正是
    // 212MB 读回 OOM 的根源，大文件明确拒绝并指路分块读，不硬塞。
    @JavascriptInterface
    public String readBackup(String filename) {
        try {
            String name = safeBackupName(filename);
            StringBuilder content = new StringBuilder();
            try (InputStream in = openBackupInput(name);
                 java.io.Reader reader = new InputStreamReader(in, StandardCharsets.UTF_8)) {
                char[] buffer = new char[8192];
                int n;
                while ((n = reader.read(buffer)) > 0) {
                    if (content.length() + n > BACKUP_LEGACY_READ_MAX_CHARS)
                        throw new java.io.IOException("旧版整串读取仅支持小文件，大备份请用分块读取");
                    content.append(buffer, 0, n);
                }
            }
            return new JSONObject().put("ok", true).put("name", name).put("content", content.toString()).toString();
        } catch (Throwable e) {
            return backupErrorJson(e, true);
        }
    }

    @JavascriptInterface
    public String deleteBackup(String filename) {
        try {
            String name = safeBackupName(filename);
            if (Build.VERSION.SDK_INT >= 29) {
                Uri uri = findBackup(name);
                if (uri == null) throw new java.io.FileNotFoundException("找不到备份文件");
                // 删除行数必须核（scan77 P2）：delete 返回 0 是没删掉，
                // 不能假报成功让轮换以为旧份已清。
                if (ctx().getContentResolver().delete(uri, null, null) <= 0)
                    throw new java.io.IOException("删除失败（未删除任何文件）");
                if (findBackup(name) != null) throw new java.io.IOException("删除后文件仍在");
            } else {
                File file = new File(backupDir(), name);
                if (!file.exists()) throw new java.io.FileNotFoundException("找不到备份文件");
                if (!file.delete() || file.exists()) throw new java.io.IOException("删除失败");
            }
            return new JSONObject().put("ok", true).toString();
        } catch (Throwable e) {
            return backupErrorJson(e, true);
        }
    }


    // ── 图片池：下载/栖间/图片/ 二进制分块，.nomedia 不进相册 ──
    // 文件名只认 <sha256>.<ext> / .nomedia / .pending-*，防路径穿越。
    // 同哈希已存在直接报 exists 不重写（去重增量）；写入走
    // IS_PENDING=1，commit 才可见，中断由会话超时清理 pending 行。
    private File poolDir() {
        File dir = new File(backupDir(), POOL_DIR_NAME);
        if (!dir.exists()) dir.mkdirs();
        return dir;
    }
    private static boolean safePoolName(String name) {
        return name != null && (name.equals(".nomedia")
            || name.matches("[a-f0-9]{64}\\.[a-z0-9]{2,4}")
            || name.matches("\\.pending-[A-Za-z0-9-]{8,80}"));
    }
    private static String poolMime(String name, String mime) {
        if (mime != null && mime.matches("[a-z]+/[a-z0-9.+-]+")) return mime;
        if (name.endsWith(".jpg")) return "image/jpeg";
        if (name.endsWith(".png")) return "image/png";
        if (name.endsWith(".webp")) return "image/webp";
        if (name.endsWith(".gif")) return "image/gif";
        if (name.endsWith(".mp3")) return "audio/mpeg";
        if (name.endsWith(".m4a")) return "audio/mp4";
        if (name.endsWith(".wav")) return "audio/wav";
        if (name.endsWith(".ogg")) return "audio/ogg";
        return "application/octet-stream";
    }

    // 清同名 pending 残行（上次写入被杀留下的）：不先清，insert
    // 同名会被 MediaStore 改名成「hash (1).png」，恢复按哈希名
    // 找不到图。只删 pending 行，已提交的同名文件不动。
    private void deletePendingPoolRows(String name) throws Exception {
        if (Build.VERSION.SDK_INT < 29) return;
        ContentResolver resolver = ctx().getContentResolver();
        String selection = MediaStore.MediaColumns.DISPLAY_NAME + "=? AND "
            + MediaStore.MediaColumns.RELATIVE_PATH + "=? AND "
            + MediaStore.MediaColumns.IS_PENDING + "=1";
        String[] args = { name, Environment.DIRECTORY_DOWNLOADS + "/" + BACKUP_DIR_NAME
            + "/" + POOL_DIR_NAME + "/" };
        try (Cursor cursor = resolver.query(MediaStore.Downloads.EXTERNAL_CONTENT_URI,
            new String[]{MediaStore.MediaColumns._ID}, selection, args, null)) {
            if (cursor == null) throw new Exception("无法确认图片池目录");
            while (cursor.moveToNext()) {
                Uri uri = ContentUris.withAppendedId(
                    MediaStore.Downloads.EXTERNAL_CONTENT_URI, cursor.getLong(0));
                resolver.delete(uri, null, null);
            }
        }
    }

    @JavascriptInterface
    public String ensurePoolNomedia() {
        try {
            if (findPoolFile(".nomedia") != null
                || new File(poolDir(), ".nomedia").exists())
                return new JSONObject().put("ok", true).put("exists", true).toString();
            // 路一：直写文件（部分机型/旧系统可写公共下载目录）。
            // .nomedia 只要真在目录里，媒体扫描就跳过，不依赖索引行。
            try {
                File direct = new File(poolDir(), ".nomedia");
                if (direct.createNewFile() && direct.exists())
                    return new JSONObject().put("ok", true).put("via", "file").toString();
            } catch (Throwable ignored) { /* 分区存储下走 MediaStore */ }
            if (Build.VERSION.SDK_INT < 29)
                return backupErrorJson("io", ".nomedia 未能以原名落盘", true);
            // 路二：MediaStore insert 不带 MIME_TYPE。旧实现带
            // application/octet-stream，无扩展名的 .nomedia 被系统
            // 补扩展/改名，提交后按原名查不到，备份每回中止（240）。
            deletePendingPoolRows(".nomedia");
            ContentResolver resolver = ctx().getContentResolver();
            ContentValues values = new ContentValues();
            values.put(MediaStore.MediaColumns.DISPLAY_NAME, ".nomedia");
            values.put(MediaStore.MediaColumns.RELATIVE_PATH,
                Environment.DIRECTORY_DOWNLOADS + "/" + BACKUP_DIR_NAME + "/" + POOL_DIR_NAME);
            values.put(MediaStore.MediaColumns.IS_PENDING, 1);
            Uri uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
            if (uri == null) return backupErrorJson("io", ".nomedia 创建失败（MediaStore 未返回）", true);
            try {
                OutputStream raw = resolver.openOutputStream(uri);
                if (raw != null) raw.close();
                ContentValues commit = new ContentValues();
                commit.put(MediaStore.MediaColumns.IS_PENDING, 0);
                resolver.update(uri, commit, null, null);
                if (findPoolFile(".nomedia") != null)
                    return new JSONObject().put("ok", true).put("via", "mediastore").toString();
                // 被改名：查实际名，试着改回 .nomedia 再验。
                String actual = null;
                try (Cursor cursor = resolver.query(uri,
                    new String[]{MediaStore.MediaColumns.DISPLAY_NAME}, null, null, null)) {
                    if (cursor != null && cursor.moveToFirst()) actual = cursor.getString(0);
                }
                ContentValues rename = new ContentValues();
                rename.put(MediaStore.MediaColumns.DISPLAY_NAME, ".nomedia");
                try { resolver.update(uri, rename, null, null); } catch (Throwable ignored) { }
                if (findPoolFile(".nomedia") != null
                    || new File(poolDir(), ".nomedia").exists())
                    return new JSONObject().put("ok", true).put("via", "mediastore-rename").toString();
                // 改不回：清掉改名残行不留垃圾，明示实际名进诊断。
                try { resolver.delete(uri, null, null); } catch (Throwable ignored) { }
                return backupErrorJson("io",
                    ".nomedia 未能以原名落盘（系统改名为 " + (actual == null ? "未知" : actual) + "）", true);
            } catch (Throwable e) {
                try { resolver.delete(uri, null, null); } catch (Throwable ignored) { }
                throw e;
            }
        } catch (Throwable e) {
            return backupErrorJson(e, true);
        }
    }

    @JavascriptInterface
    public String savePoolBegin(String filename, String mime, long expectedBytes) {
        BackupWriteSession session = null;
        try {
            sweepExpiredBackupSessions();
            String name = filename == null ? "" : filename.trim();
            if (!safePoolName(name)) return backupErrorJson("invalid", "图片池文件名无效", true);
            if (backupWriteSessions.size() >= 4)
                return backupErrorJson("session", "写入会话过多，请稍后重试", true);
            checkBackupSpace(expectedBytes);
            // 同哈希已存在：去重跳过，不覆盖。
            if (Build.VERSION.SDK_INT >= 29) {
                if (findPoolFile(name) != null)
                    return new JSONObject().put("ok", true).put("exists", true).put("name", name).toString();
            } else if (new File(poolDir(), name).exists()) {
                return new JSONObject().put("ok", true).put("exists", true).put("name", name).toString();
            }
            session = new BackupWriteSession(java.util.UUID.randomUUID().toString(), name);
            session.pool = true;
            if (Build.VERSION.SDK_INT >= 29) {
                // 续跑：先清同名 pending 残行再 insert，防改名。
                deletePendingPoolRows(name);
                ContentResolver resolver = ctx().getContentResolver();
                ContentValues values = new ContentValues();
                values.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
                values.put(MediaStore.MediaColumns.MIME_TYPE, poolMime(name, mime));
                values.put(MediaStore.MediaColumns.RELATIVE_PATH,
                    Environment.DIRECTORY_DOWNLOADS + "/" + BACKUP_DIR_NAME + "/" + POOL_DIR_NAME);
                values.put(MediaStore.MediaColumns.IS_PENDING, 1);
                session.uri = resolver.insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
                if (session.uri == null) throw new java.io.IOException("无法创建图片池文件");
                OutputStream raw = resolver.openOutputStream(session.uri);
                if (raw == null) throw new java.io.IOException("无法写入图片池文件");
                session.out = new java.io.BufferedOutputStream(raw, 65536);
            } else {
                File file = new File(poolDir(), name);
                if (!file.createNewFile())
                    return new JSONObject().put("ok", true).put("exists", true).put("name", name).toString();
                session.file = file;
                session.out = new java.io.BufferedOutputStream(new FileOutputStream(file), 65536);
            }
            backupWriteSessions.put(session.id, session);
            return new JSONObject().put("ok", true).put("id", session.id).put("name", name).toString();
        } catch (Throwable e) {
            boolean cleanupHandled = session == null || deletePendingBackup(session);
            return backupErrorJson(e, cleanupHandled);
        }
    }

    @JavascriptInterface
    public String savePoolChunk(String id, String base64Chunk) {
        BackupWriteSession session = id == null ? null : backupWriteSessions.get(id);
        if (session == null || !session.pool) return backupErrorJson("session", "图片池写入会话已失效", false);
        synchronized (session) {
            if (session.finished) return backupErrorJson("session", "图片池写入会话已结束", true);
            try {
                byte[] bytes = android.util.Base64.decode(base64Chunk == null ? "" : base64Chunk,
                    android.util.Base64.NO_WRAP);
                if (bytes.length > 2 * 1024 * 1024)
                    throw new IllegalArgumentException("图片池分块过大：" + bytes.length);
                session.out.write(bytes);
                session.bytes += bytes.length;
                return new JSONObject().put("ok", true).put("bytes", session.bytes).toString();
            } catch (Throwable e) {
                session.finished = true;
                backupWriteSessions.remove(session.id, session);
                boolean cleanupHandled = deletePendingBackup(session);
                return backupErrorJson(e, cleanupHandled);
            }
        }
    }

    @JavascriptInterface
    public String savePoolCommit(String id) {
        BackupWriteSession session = id == null ? null : backupWriteSessions.get(id);
        if (session == null || !session.pool) return backupErrorJson("session", "图片池写入会话已失效", false);
        return saveBackupCommit(id);
    }

    @JavascriptInterface
    public String savePoolAbort(String id) {
        BackupWriteSession session = id == null ? null : backupWriteSessions.get(id);
        if (session != null && !session.pool) return backupErrorJson("session", "图片池写入会话已失效", false);
        return saveBackupAbort(id);
    }

    @JavascriptInterface
    public String listPool() {
        JSONArray files = new JSONArray();
        try {
            if (Build.VERSION.SDK_INT >= 29) {
                ContentResolver resolver = ctx().getContentResolver();
                String[] projection = { MediaStore.MediaColumns.DISPLAY_NAME, MediaStore.MediaColumns.SIZE, MediaStore.MediaColumns.DATE_MODIFIED };
                // 只列已提交文件：pending 残行不算池里有这张图。
                String selection = MediaStore.MediaColumns.RELATIVE_PATH + "=? AND "
                    + MediaStore.MediaColumns.IS_PENDING + "=0";
                String[] args = { Environment.DIRECTORY_DOWNLOADS + "/" + BACKUP_DIR_NAME + "/" + POOL_DIR_NAME + "/" };
                try (Cursor cursor = resolver.query(MediaStore.Downloads.EXTERNAL_CONTENT_URI, projection, selection, args,
                    MediaStore.MediaColumns.DATE_MODIFIED + " DESC")) {
                    if (cursor == null) throw new Exception("图片池目录查询无结果，无法确认现有文件");
                    while (cursor.moveToNext()) {
                        String name = cursor.getString(0);
                        if (name == null) continue;
                        files.put(new JSONObject().put("name", name)
                            .put("size", cursor.getLong(1))
                            .put("modifiedAt", cursor.getLong(2) * 1000L));
                    }
                }
            } else {
                File[] list = poolDir().listFiles();
                if (list == null) throw new Exception("无法读取图片池目录");
                for (File file : list) {
                    if (!file.isFile()) continue;
                    files.put(new JSONObject().put("name", file.getName())
                        .put("size", file.length()).put("modifiedAt", file.lastModified()));
                }
            }
            return new JSONObject().put("ok", true).put("files", files).toString();
        } catch (Throwable e) {
            try {
                return new JSONObject().put("ok", false).put("errorCode", backupErrorCode(e))
                    .put("error", e.getMessage() == null ? "读取失败" : e.getMessage()).put("files", files).toString();
            } catch (Throwable ignored) { return "{\"ok\":false,\"files\":[]}"; }
        }
    }

    private InputStream openPoolInput(String name) throws Exception {
        if (Build.VERSION.SDK_INT >= 29) {
            Uri uri = findPoolFile(name);
            if (uri == null) throw new java.io.FileNotFoundException("找不到图片池文件");
            InputStream in = ctx().getContentResolver().openInputStream(uri);
            if (in == null) throw new java.io.IOException("无法读取图片池文件");
            return new java.io.BufferedInputStream(in, 65536);
        }
        return new java.io.BufferedInputStream(new FileInputStream(new File(poolDir(), name)), 65536);
    }

    // Verify pool bytes where they live. The WebView receives only a small
    // receipt, not base64 copies of every unchanged image on every backup.
    private final java.util.concurrent.ConcurrentHashMap<String, String> poolVerificationResults =
        new java.util.concurrent.ConcurrentHashMap<>();
    private static final String POOL_VERIFY_PENDING = "{\"pending\":true}";

    @JavascriptInterface
    public synchronized String beginPoolVerification(String filename, String expectedHash) {
        try {
            final String name = filename == null ? "" : filename.trim();
            if (!safePoolName(name) || expectedHash == null || !expectedHash.matches("[a-fA-F0-9]{64}"))
                return backupErrorJson("invalid", "图片池校验参数无效", true);
            if (poolVerificationResults.size() >= 4)
                return backupErrorJson("session", "图片池校验任务过多", true);
            final String id = java.util.UUID.randomUUID().toString();
            poolVerificationResults.put(id, POOL_VERIFY_PENDING);
            // Bound abandoned jobs; never publish into a cancelled/expired slot.
            modelBufferExpiry.postDelayed(() -> poolVerificationResults.remove(id), 300000L);
            new Thread(() -> {
                String result;
                try (InputStream input = openPoolInput(name)) {
                    java.security.MessageDigest digest = java.security.MessageDigest.getInstance("SHA-256");
                    byte[] buffer = new byte[65536];
                    long total = 0;
                    int size;
                    while ((size = input.read(buffer)) != -1) {
                        if (size > 0) { digest.update(buffer, 0, size); total += size; }
                    }
                    StringBuilder hex = new StringBuilder(64);
                    for (byte b : digest.digest()) {
                        int n = b & 0xff;
                        if (n < 16) hex.append('0');
                        hex.append(Integer.toHexString(n));
                    }
                    result = new JSONObject().put("ok", true)
                        .put("match", total > 0 && hex.toString().equalsIgnoreCase(expectedHash))
                        .put("bytes", total).toString();
                } catch (Throwable e) { result = backupErrorJson(e, true); }
                poolVerificationResults.replace(id, POOL_VERIFY_PENDING, result);
            }, "qijian-pool-verify").start();
            return new JSONObject().put("ok", true).put("id", id).toString();
        } catch (Throwable e) { return backupErrorJson(e, true); }
    }

    @JavascriptInterface
    public String takePoolVerification(String id) {
        if (id == null) return backupErrorJson("session", "校验会话无效", true);
        String result = poolVerificationResults.get(id);
        if (result == null) return backupErrorJson("session", "校验会话已失效", true);
        if (!POOL_VERIFY_PENDING.equals(result)) poolVerificationResults.remove(id, result);
        return result;
    }

    @JavascriptInterface
    public String readPoolBegin(String filename) {
        BackupReadSession session = null;
        try {
            sweepExpiredBackupSessions();
            String name = filename == null ? "" : filename.trim();
            if (!safePoolName(name)) return backupErrorJson("invalid", "图片池文件名无效", true);
            if (backupReadSessions.size() >= 4)
                return backupErrorJson("session", "读取会话过多，请稍后重试", true);
            session = new BackupReadSession(java.util.UUID.randomUUID().toString(), name);
            session.pool = true;
            session.in = openPoolInput(name);
            backupReadSessions.put(session.id, session);
            return new JSONObject().put("ok", true).put("id", session.id).put("name", name).toString();
        } catch (Throwable e) {
            if (session != null) { closeQuietly(session.in); session.in = null; }
            return backupErrorJson(e, true);
        }
    }

    @JavascriptInterface
    public String readPoolChunk(String id) {
        BackupReadSession session = id == null ? null : backupReadSessions.get(id);
        if (session == null || !session.pool) return backupErrorJson("session", "图片池读取会话已失效", true);
        return readBackupChunk(id);
    }

    @JavascriptInterface
    public String readPoolEnd(String id) { return readBackupEnd(id); }

    @JavascriptInterface
    public String deletePool(String filename) {
        try {
            String name = filename == null ? "" : filename.trim();
            if (!safePoolName(name)) return backupErrorJson("invalid", "图片池文件名无效", true);
            if (Build.VERSION.SDK_INT >= 29) {
                Uri uri = findPoolFile(name);
                if (uri == null) throw new java.io.FileNotFoundException("找不到图片池文件");
                if (ctx().getContentResolver().delete(uri, null, null) <= 0)
                    throw new java.io.IOException("删除失败（未删除任何文件）");
                if (findPoolFile(name) != null) throw new java.io.IOException("删除后文件仍在");
            } else {
                File file = new File(poolDir(), name);
                if (!file.exists()) throw new java.io.FileNotFoundException("找不到图片池文件");
                if (!file.delete() || file.exists()) throw new java.io.IOException("删除失败");
            }
            return new JSONObject().put("ok", true).toString();
        } catch (Throwable e) {
            return backupErrorJson(e, true);
        }
    }

    /** 通知点击：MainActivity 的 onCreate / onNewIntent 都会转到这里。 */
    void handleOpenIntent(Intent intent) {
        if (intent == null || !intent.getBooleanExtra(SystemNotifier.EXTRA_FROM_NOTIFICATION, false)) return;
        String raw = intent.getStringExtra(SystemNotifier.EXTRA_PAYLOAD);
        if (raw == null || raw.isEmpty()) return;
        // 真机证据：通知被点击，原生层最先捕获（JS 侧的 notification_tapped 由 onOpen 补记）。
        Log.i("AiHome:gen", "notification_tapped");
        try {
            SystemStore.setPendingOpen(ctx(), new JSONObject(raw));
        } catch (Exception ignored) { }
        intent.removeExtra(SystemNotifier.EXTRA_FROM_NOTIFICATION);
    }

    /** 应用内检查更新：manifest JSON = {versionCode,versionName,apkUrl,notes}，下载后拉起系统安装器。 */
    @JavascriptInterface
    public void checkAppUpdate(String manifestUrl) {
        final String url = manifestUrl == null ? "" : manifestUrl.trim();
        if (!url.startsWith("http://") && !url.startsWith("https://")) {
            android.widget.Toast.makeText(ctx(), "更新地址必须是 http(s)", android.widget.Toast.LENGTH_SHORT).show();
            return;
        }
        new Thread(() -> {
            try {
                HttpURLConnection conn = (HttpURLConnection) new URL(url).openConnection();
                conn.setConnectTimeout(10000);
                conn.setReadTimeout(10000);
                conn.setRequestProperty("Accept", "application/json");
                StringBuilder sb = new StringBuilder();
                try (BufferedReader br = new BufferedReader(new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8))) {
                    String line;
                    while ((line = br.readLine()) != null) sb.append(line);
                }
                JSONObject j = new JSONObject(sb.toString());
                final int latest = j.optInt("versionCode", 0);
                final String name = j.optString("versionName", "");
                final String apkUrl = j.optString("apkUrl", "");
                final String notes = j.optString("notes", "");
                int current;
                if (Build.VERSION.SDK_INT >= 28) {
                    current = (int) activity.getPackageManager().getPackageInfo(activity.getPackageName(), 0).getLongVersionCode();
                } else {
                    current = activity.getPackageManager().getPackageInfo(activity.getPackageName(), 0).versionCode;
                }
                if (latest <= 0 || apkUrl.isEmpty()) {
                    activity.runOnUiThread(() -> android.widget.Toast.makeText(ctx(), "更新配置不完整", android.widget.Toast.LENGTH_SHORT).show());
                    return;
                }
                if (latest <= current) {
                    activity.runOnUiThread(() -> android.widget.Toast.makeText(ctx(), "已是最新版本（" + current + "）", android.widget.Toast.LENGTH_SHORT).show());
                    return;
                }
                activity.runOnUiThread(() -> showUpdateDialog(
                    "发现新版本 " + (name.isEmpty() ? String.valueOf(latest) : name),
                    notes.isEmpty() ? "是否下载并安装？" : notes, apkUrl));
            } catch (Exception e) {
                activity.runOnUiThread(() -> android.widget.Toast.makeText(ctx(), "检查更新失败：" + e.getMessage(), android.widget.Toast.LENGTH_LONG).show());
            }
        }).start();
    }

    private int dialogSize(int id) { return activity.getResources().getDimensionPixelSize(id); }

    private Button updateDialogButton(String text, boolean primary, AppLockPalette palette) {
        Button button = new Button(activity);
        button.setText(text);
        button.setAllCaps(false);
        button.setSingleLine(true);
        button.setTextColor(AppLockPalette.readable(palette.text, palette.panel));
        button.setTextSize(TypedValue.COMPLEX_UNIT_PX, dialogSize(R.dimen.qijian_dialog_caption_size));
        if (primary) button.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        button.setMinWidth(0);
        button.setMinimumWidth(0);
        button.setMinHeight(dialogSize(R.dimen.qijian_dialog_action_height));
        button.setMinimumHeight(dialogSize(R.dimen.qijian_dialog_action_height));
        button.setPadding(0, 0, 0, 0);
        button.setStateListAnimator(null);
        button.setBackgroundTintList(null);
        button.setBackground(palette.panelAction(dialogSize(R.dimen.qijian_dialog_radius),
                dialogSize(R.dimen.qijian_dialog_line), primary));
        return button;
    }

    // App-owned confirmation only. Android's permission and installer prompts
    // remain OS-controlled; backup and download still use their original path.
    private void showUpdateDialog(String titleText, String notes, String apkUrl) {
        // 195：不许静默 return——用户点了按钮没反应、页面卡 0% 就是这么来的。
        if (activity.isFinishing() || activity.isDestroyed()) {
            notifyUpdateProgress(0, "failed", "页面正在关闭，无法弹出更新确认，请重新打开栖间后再试");
            return;
        }
        if (activeUpdateDialog != null) {
            notifyUpdateProgress(0, "confirming", "");
            return;
        }
        synchronized (this) {
            if (pendingUpdateUrl != null) {
                notifyUpdateProgress(0, "waiting", "");
                return;
            }
        }
        final int wrap = ViewGroup.LayoutParams.WRAP_CONTENT;
        final int match = ViewGroup.LayoutParams.MATCH_PARENT;
        final int padding = dialogSize(R.dimen.qijian_dialog_padding);
        final int gap = dialogSize(R.dimen.qijian_dialog_gap);
        final int bodySize = dialogSize(R.dimen.qijian_dialog_caption_size);
        final AppLockPalette palette = AppLockPalette.load(activity);
        final Dialog dialog = new Dialog(activity);
        dialog.requestWindowFeature(Window.FEATURE_NO_TITLE);
        dialog.setCancelable(true);
        dialog.setCanceledOnTouchOutside(true);
        final LinearLayout content = new LinearLayout(activity);
        content.setOrientation(LinearLayout.VERTICAL);
        content.setPadding(padding, padding, padding, padding);
        content.setBackground(palette.panelOutline(dialogSize(R.dimen.qijian_dialog_radius),
                dialogSize(R.dimen.qijian_dialog_line), false));

        TextView title = new TextView(activity);
        title.setText(titleText);
        title.setTextColor(AppLockPalette.readable(palette.text, palette.panel));
        title.setTextSize(TypedValue.COMPLEX_UNIT_PX, dialogSize(R.dimen.qijian_dialog_title_size));
        title.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        title.setSingleLine(true);
        title.setEllipsize(TextUtils.TruncateAt.END);
        content.addView(title, new LinearLayout.LayoutParams(match, wrap));

        TextView body = new TextView(activity);
        body.setText(notes);
        body.setTextColor(AppLockPalette.readable(palette.muted, palette.panel));
        body.setTextSize(TypedValue.COMPLEX_UNIT_PX, bodySize);
        body.setHorizontallyScrolling(false);
        ScrollView details = new ScrollView(activity) {
            @Override protected void onMeasure(int width, int height) {
                // Small messages wrap tightly; full release notes remain readable by scrolling.
                final int max = bodySize * 6;
                final int available = MeasureSpec.getMode(height) == MeasureSpec.UNSPECIFIED
                        ? max : Math.min(max, MeasureSpec.getSize(height));
                super.onMeasure(width, MeasureSpec.makeMeasureSpec(available, MeasureSpec.AT_MOST));
            }
        };
        details.addView(body, new ScrollView.LayoutParams(match, wrap));
        LinearLayout.LayoutParams bodyLayout = new LinearLayout.LayoutParams(match, wrap);
        bodyLayout.topMargin = gap;
        content.addView(details, bodyLayout);

        LinearLayout actions = new LinearLayout(activity);
        actions.setOrientation(LinearLayout.HORIZONTAL);
        Button cancel = updateDialogButton("稍后", false, palette);
        Button update = updateDialogButton("更新", true, palette);
        actions.addView(cancel, new LinearLayout.LayoutParams(0, wrap, 1f));
        LinearLayout.LayoutParams updateLayout = new LinearLayout.LayoutParams(0, wrap, 1f);
        updateLayout.leftMargin = gap;
        actions.addView(update, updateLayout);
        LinearLayout.LayoutParams actionsLayout = new LinearLayout.LayoutParams(match, wrap);
        actionsLayout.topMargin = gap;
        content.addView(actions, actionsLayout);

        cancel.setOnClickListener(view -> { dialog.dismiss(); notifyUpdateProgress(0, "cancelled", ""); });
        update.setOnClickListener(view -> {
            if (activeUpdateDialog != dialog || !update.isEnabled()) return;
            update.setEnabled(false);
            dialog.dismiss();
            startUpdateDownload(apkUrl);
        });
        dialog.setOnDismissListener(ignored -> { if (activeUpdateDialog == dialog) activeUpdateDialog = null; });
        dialog.setContentView(content);
        activeUpdateDialog = dialog;
        dialog.show();
        notifyUpdateProgress(0, "confirming", "");
        Window window = dialog.getWindow();
        if (window != null) {
            window.setBackgroundDrawable(new ColorDrawable(Color.TRANSPARENT));
            window.getDecorView().setElevation(0);
            window.setGravity(Gravity.CENTER);
            window.addFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND);
            WindowManager.LayoutParams windowLayout = window.getAttributes();
            windowLayout.width = Math.min(dialogSize(R.dimen.qijian_dialog_max_width),
                    Math.round(activity.getResources().getDisplayMetrics().widthPixels * .85f));
            windowLayout.height = wrap;
            windowLayout.dimAmount = Color.alpha(palette.scrim) / 255f;
            window.setAttributes(windowLayout);
        }
    }

    // 199 顾惟定：备份直接按时间备份，安装/更新不自动备份。
    // 确认后直接下载安装，不再被备份卡住；自动备份只按时间计划跑（每日聊天文字+记忆/每周完整）。
    private void startUpdateDownload(String apkUrl) {
        if (!canInstallPackages()) {
            // REQUEST_INSTALL_PACKAGES：先授权再下载，免得下完装不了。
            synchronized (this) { pendingUpdateUrl = apkUrl; waitingInstallPermission = true; }
            notifyUpdateProgress(0, "permission", "");
            android.widget.Toast.makeText(ctx(), "请允许栖间安装应用，允许后回到栖间继续更新", android.widget.Toast.LENGTH_LONG).show();
            requestInstallPermission();
            return;
        }
        synchronized (this) { pendingUpdateUrl = null; }
        downloadAndInstall(apkUrl);
    }

    // 兼容旧前端的空实现：更新前备份已取消，调用不再拦截下载。
    @JavascriptInterface
    public void completeUpdateBackup(boolean ok, String error) { }

    private void downloadAndInstall(String apkUrl) {
        downloadAndInstall(apkUrl, 1);
    }

    // 195：进度每 tick 真实上报（总量未知也报已下载字节，不再假卡 0%）；
    // 排队/暂停也回报；字节 45 秒没涨判定卡住，取消并自动重试（最多 3 次），
    // 次数用完把原因常驻显示在页面上，不许只闪 toast。
    private void downloadAndInstall(String apkUrl, int attempt) {
        if (updateDownloadCancelled) return;
        try {
            File dir = ctx().getExternalFilesDir(android.os.Environment.DIRECTORY_DOWNLOADS);
            if (dir == null) dir = ctx().getFilesDir();
            if (!dir.exists()) dir.mkdirs();
            final File apk = new File(dir, "qijian-update.apk");
            if (apk.exists()) apk.delete();
            DownloadManager.Request req = new DownloadManager.Request(Uri.parse(apkUrl));
            req.setTitle("栖间更新");
            req.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
            req.setDestinationUri(Uri.fromFile(apk));
            DownloadManager dm = (DownloadManager) ctx().getSystemService(Context.DOWNLOAD_SERVICE);
            if (dm == null) throw new IllegalStateException("系统下载服务不可用");
            final long id = dm.enqueue(req);
            activeUpdateDownloadId = id;
            notifyUpdateProgress(-1, "waiting", "", attempt > 1 ? "第 " + attempt + " 次尝试" : "");
            new Thread(() -> {
                long lastDone = -1;
                long lastProgressAt = System.currentTimeMillis();
                int emptyTicks = 0;
                while (!updateDownloadCancelled && activeUpdateDownloadId == id) {
                    try { Thread.sleep(500); } catch (InterruptedException e) { return; }
                    try (Cursor cursor = dm.query(new DownloadManager.Query().setFilterById(id))) {
                        if (cursor == null || !cursor.moveToFirst()) {
                            // 旧版这里静默 return，页面永远停在 0%。
                            if (++emptyTicks >= 20) {
                                failOrRetryDownload(apkUrl, attempt, dm, id,
                                    "系统下载服务没有返回这个下载的进度，已自动重试仍无响应");
                                return;
                            }
                            continue;
                        }
                        emptyTicks = 0;
                        int status = cursor.getInt(cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS));
                        long done = cursor.getLong(cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_BYTES_DOWNLOADED_SO_FAR));
                        long total = cursor.getLong(cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_TOTAL_SIZE_BYTES));
                        int reason = cursor.getInt(cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_REASON));
                        long now = System.currentTimeMillis();
                        if (done > lastDone) { lastDone = done; lastProgressAt = now; }
                        int percent = total > 0 ? (int) Math.min(99, done * 100 / total) : -1;
                        String detail = total > 0
                            ? formatBytes(done) + " / " + formatBytes(total)
                            : (done > 0 ? "已下载 " + formatBytes(done) : "");
                        if (status == DownloadManager.STATUS_SUCCESSFUL) {
                            activeUpdateDownloadId = -1;
                            notifyUpdateProgress(100, "installing", "", detail);
                            return;
                        }
                        if (status == DownloadManager.STATUS_FAILED) {
                            failOrRetryDownload(apkUrl, attempt, dm, id, downloadFailureReason(reason));
                            return;
                        }
                        if (now - lastProgressAt >= UPDATE_STALL_MS) {
                            failOrRetryDownload(apkUrl, attempt, dm, id,
                                "下载卡住了：" + (UPDATE_STALL_MS / 1000) + " 秒没有任何进展"
                                    + (status == DownloadManager.STATUS_PAUSED ? "（" + downloadPausedReason(reason) + "）" : ""));
                            return;
                        }
                        if (status == DownloadManager.STATUS_PENDING) {
                            notifyUpdateProgress(percent, "waiting", "", detail);
                        } else if (status == DownloadManager.STATUS_PAUSED) {
                            notifyUpdateProgress(percent, "paused", "",
                                (detail.isEmpty() ? "" : detail + " · ") + downloadPausedReason(reason));
                        } else {
                            notifyUpdateProgress(percent, "downloading", "", detail);
                        }
                    } catch (Exception e) {
                        failOrRetryDownload(apkUrl, attempt, dm, id,
                            "读取下载进度失败：" + (e.getMessage() == null ? e.toString() : e.getMessage()));
                        return;
                    }
                }
            }).start();
            BroadcastReceiver receiver = new BroadcastReceiver() {
                @Override public void onReceive(Context context, Intent intent) {
                    if (intent.getLongExtra(DownloadManager.EXTRA_DOWNLOAD_ID, -1) != id) return;
                    try { activity.unregisterReceiver(this); } catch (Exception ignored) { }
                    if (updateDownloadCancelled) return;
                    // 下载失败时文件不完整，不能拉起安装器。
                    try (Cursor cursor = dm.query(new DownloadManager.Query().setFilterById(id))) {
                        if (cursor != null && cursor.moveToFirst()
                            && cursor.getInt(cursor.getColumnIndexOrThrow(DownloadManager.COLUMN_STATUS)) != DownloadManager.STATUS_SUCCESSFUL) return;
                    } catch (Exception ignored) { }
                    installApk(apk);
                }
            };
            if (Build.VERSION.SDK_INT >= 33) {
                activity.registerReceiver(receiver, new IntentFilter(DownloadManager.ACTION_DOWNLOAD_COMPLETE), Context.RECEIVER_EXPORTED);
            } else {
                activity.registerReceiver(receiver, new IntentFilter(DownloadManager.ACTION_DOWNLOAD_COMPLETE));
            }
            android.widget.Toast.makeText(ctx(), "开始下载更新…", android.widget.Toast.LENGTH_SHORT).show();
        } catch (Exception e) {
            failOrRetryDownload(apkUrl, attempt, null, -1,
                "下载失败：" + (e.getMessage() == null ? e.toString() : e.getMessage()));
        }
    }

    private void failOrRetryDownload(String apkUrl, int attempt, DownloadManager dm, long id, String error) {
        if (updateDownloadCancelled) return;
        if (dm != null && id >= 0) {
            try { dm.remove(id); } catch (Exception ignored) { }
        }
        if (attempt < UPDATE_MAX_ATTEMPTS) {
            notifyUpdateProgress(0, "retrying", "",
                error + "，正在自动重试（第 " + (attempt + 1) + "/" + UPDATE_MAX_ATTEMPTS + " 次）…");
            new Thread(() -> {
                try { Thread.sleep(1500); } catch (InterruptedException e) { return; }
                activity.runOnUiThread(() -> downloadAndInstall(apkUrl, attempt + 1));
            }).start();
            return;
        }
        activeUpdateDownloadId = -1;
        String message = error + "。已自动重试 " + UPDATE_MAX_ATTEMPTS + " 次仍失败，点「重新下载并安装」再试，或检查网络后重试。";
        notifyUpdateProgress(0, "failed", message);
        activity.runOnUiThread(() -> android.widget.Toast.makeText(ctx(),
            "更新下载失败，原因已显示在页面上", android.widget.Toast.LENGTH_LONG).show());
    }

    private void installApk(File apk) {
        if (!canInstallPackages()) {
            synchronized (this) { pendingInstallApkPath = apk.getAbsolutePath(); waitingInstallPermission = true; }
            notifyUpdateProgress(100, "permission", "");
            requestInstallPermission();
            return;
        }
        try {
            Uri uri = FileProvider.getUriForFile(ctx(), activity.getPackageName() + ".fileprovider", apk);
            Intent i = new Intent(Intent.ACTION_VIEW)
                .setDataAndType(uri, "application/vnd.android.package-archive")
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
            activity.startActivity(i);
        } catch (Exception e) {
            notifyUpdateProgress(0, "failed", "无法拉起安装器：" + e.getMessage() + "。安装包已下载，可点「重新下载并安装」重试。");
            android.widget.Toast.makeText(ctx(), "无法拉起安装器，原因已显示在页面上", android.widget.Toast.LENGTH_LONG).show();
        }
    }

    /** 从系统设置页返回 / 解锁回来：刷新状态列表，并补一次通知点击消费。 */
    void onResume() {
        String resumeApk = null;
        String resumeUrl = null;
        synchronized (this) {
            if (waitingInstallPermission && canInstallPackages()) {
                waitingInstallPermission = false;
                resumeApk = pendingInstallApkPath;
                pendingInstallApkPath = null;
                if (resumeApk == null) { resumeUrl = pendingUpdateUrl; pendingUpdateUrl = null; }
            }
        }
        if (resumeApk != null) installApk(new File(resumeApk));
        else if (resumeUrl != null) startUpdateDownload(resumeUrl);
        activity.evalJs("(function(){" 
            + "if(window.__aihomeSystemStatusChanged)window.__aihomeSystemStatusChanged();"
            + "if(window.__aihomeSystemResume)window.__aihomeSystemResume();"
            + "})();");
    }
}
