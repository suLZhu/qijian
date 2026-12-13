package com.sulzhu.aihome;

import android.content.Intent;
import android.net.Uri;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.AtomicFile;
import android.util.Base64;
import android.webkit.JavascriptInterface;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.util.List;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/** External browser authorization. The PKCE verifier and unacknowledged result are device-only. */
public final class SubscriptionOAuthBridge {
    private static final String REDIRECT = "http://localhost:1455/auth/callback";
    private static final String CLIENT_ID = "app_EMoamEEZ73f0CkXaXp7hrann";
    private static final String AUTH_URL = "https://auth.openai.com/oauth/authorize";
    private static final String TOKEN_URL = "https://auth.openai.com/oauth/token";
    private static final String KEY_ALIAS = "qijian.oauth-attempt.v1";
    private static final long TTL = TimeUnit.MINUTES.toMillis(10);

    private static final Object LOCK = new Object();
    private static final ScheduledExecutorService TIMERS = Executors.newSingleThreadScheduledExecutor();
    private static final ScheduledExecutorService NETWORK = Executors.newSingleThreadScheduledExecutor();
    private static OAuthLoopback loopback;
    private static String receiverState = "";
    private static String inFlight = "";
    private final MainActivity activity;
    private final AtomicFile file;

    SubscriptionOAuthBridge(MainActivity activity) {
        this.activity = activity;
        file = new AtomicFile(new File(activity.getNoBackupFilesDir(), "subscription-oauth-attempt"));
    }

    @JavascriptInterface public boolean systemOAuthAvailable() { return true; }

    @JavascriptInterface public String login(String json) {
        synchronized (LOCK) {
            try {
                if (json == null || json.length() > 16000) return "授权配置无效";
                JSONObject cfg = new JSONObject(json);
                if (!"gpt".equals(cfg.optString("channelId"))) return "此渠道不支持此网页登录方式";
                JSONObject params = cfg.getJSONObject("tokenBody");
                String verifier = params.getString("code_verifier");
                String state = cfg.getString("state");
                String url = cfg.getString("url");
                Uri uri = Uri.parse(url);
                if (!AUTH_URL.equals(uri.buildUpon().clearQuery().fragment(null).build().toString()) ||
                    uri.getFragment() != null || !state.matches("[A-Za-z0-9_-]{20,128}") ||
                    !verifier.matches("[A-Za-z0-9._~-]{43,128}") ||
                    !state.equals(one(uri, "state")) || !CLIENT_ID.equals(one(uri, "client_id")) ||
                    !REDIRECT.equals(one(uri, "redirect_uri")) || !"code".equals(one(uri,"response_type")) ||
                    !"S256".equals(one(uri,"code_challenge_method"))) return "官方授权地址或 PKCE 配置无效";
                byte[] hash = MessageDigest.getInstance("SHA-256").digest(verifier.getBytes(StandardCharsets.US_ASCII));
                String challenge = encoder(hash);
                if (!challenge.equals(one(uri,"code_challenge"))) return "PKCE 校验失败";
                String target = cfg.optString("targetAccountId", "");
                if (target.length() > 256 || target.indexOf('\n') >= 0) return "账号标识无效";
                JSONObject existing = load();
                if (existing != null) return "请先完成或取消当前授权";
                JSONObject pending = new JSONObject().put("channelId","gpt").put("state",state)
                    .put("targetAccountId",target).put("url",url).put("verifier",verifier)
                    .put("expiresAt",System.currentTimeMillis()+TTL).put("status","pending");
                store(pending);
                restoreReceiver(pending);
                launch(url, state);
                return "";
            } catch (Exception error) { return "无法安全保存授权配置，请重新开始"; }
        }
    }

    @JavascriptInterface public String pending() {
        synchronized (LOCK) {
            JSONObject row = load();
            if (row == null) return "";
            try {
                JSONObject metadata = new JSONObject();
                for (String name : new String[]{"channelId","state","targetAccountId","url","expiresAt","status"}) {
                    metadata.put(name,row.get(name));
                }
                return metadata.put("callbackAvailable",receiverState.equals(row.getString("state"))).toString();
            } catch (Exception invalid) { return ""; }
        }
    }

    @JavascriptInterface public String result(String state) {
        synchronized (LOCK) {
            JSONObject row = load();
            if (!matches(row,state)) return "";
            JSONObject result = row.optJSONObject("result");
            return result == null ? "" : result.toString();
        }
    }

    @JavascriptInterface public String reopen(String state) {
        synchronized (LOCK) {
            JSONObject row = load();
            if (!matches(row,state) || !"pending".equals(row.optString("status"))) return "没有可继续的网页登录";
            restoreReceiver(row);
            launch(row.optString("url"), state);
            return "";
        }
    }

    @JavascriptInterface public String submit(String state, String raw) {
        return accept(state, raw, false);
    }

    @JavascriptInterface public void complete(String state) {
        synchronized (LOCK) {
            JSONObject row = load();
            if (matches(row,state) && row.optJSONObject("result") != null) clear(state);
        }
    }

    @JavascriptInterface public void cancel(String state) {
        synchronized (LOCK) { if (matches(load(),state)) clear(state); }
    }

    @JavascriptInterface public String openDevice(String url) {
        try {
            Uri uri = Uri.parse(url);
            String host = uri.getHost();
            // Accept only the existing xAI verification host family, never an arbitrary intent URL.
            if (!"https".equals(uri.getScheme()) || host == null || uri.getUserInfo() != null ||
                (uri.getPort() != -1 && uri.getPort() != 443) ||
                !(host.equals("x.ai") || host.endsWith(".x.ai") || host.equals("grok.com") || host.endsWith(".grok.com"))) return "xAI 验证地址无效";
            Intent intent = systemBrowserIntent(activity,url);
            activity.startActivity(intent);
            return "";
        } catch (Exception malformed) { return "xAI 验证地址无效"; }
    }

    void restore() {
        TIMERS.execute(() -> {
            synchronized (LOCK) {
                JSONObject row = load();
                if (row == null) return;
                if ("pending".equals(row.optString("status"))) restoreReceiver(row);
                if ("exchanging".equals(row.optString("status")) && !row.optString("state").equals(inFlight)) {
                    queueExchange(row.optString("state"));
                }
            }
        });
    }

    private void launch(String url, String state) {
        activity.runOnUiThread(() -> {
            if (open(url)) return;
            synchronized (LOCK) {
                JSONObject row = load();
                if (matches(row,state) && "pending".equals(row.optString("status"))) {
                    finish(row,false,"找不到可用的系统浏览器",null);
                }
            }
        });
    }

    private boolean open(String url) {
        try {
            activity.startActivity(systemBrowserIntent(activity,url));
            return true;
        } catch (RuntimeException unavailable) { return false; }
    }

    static Intent systemBrowserIntent(MainActivity activity, String url) {
        Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
        intent.addCategory(Intent.CATEGORY_BROWSABLE);
        // A neutral HTTP URL resolves the default browser, without choosing a
        // provider-specific App Link handler for the real authorization URL.
        Intent browser = new Intent(Intent.ACTION_VIEW, Uri.parse("https://example.com/"));
        browser.addCategory(Intent.CATEGORY_BROWSABLE);
        android.content.pm.ResolveInfo resolved = activity.getPackageManager().resolveActivity(browser,
            android.content.pm.PackageManager.MATCH_DEFAULT_ONLY);
        if (resolved != null && resolved.activityInfo != null &&
            !"android".equals(resolved.activityInfo.packageName)) {
            intent.setPackage(resolved.activityInfo.packageName);
        }
        return intent;
    }

    private void restoreReceiver(JSONObject row) {
        String state = row.optString("state");
        if (state.equals(receiverState)) return;
        stopReceiver(receiverState);
        try {
            loopback = new OAuthLoopback(1455, redirect -> accept(state,redirect,true).isEmpty());
            receiverState = state;
            long delay = Math.max(0,row.optLong("expiresAt")-System.currentTimeMillis());
            TIMERS.schedule(() -> { synchronized (LOCK) {
                JSONObject current = load();
                stopReceiver(state);
                if (matches(current,state) && current.optLong("expiresAt") <= System.currentTimeMillis()) clear(state);
            }},delay,TimeUnit.MILLISECONDS);
        } catch (Exception portUnavailable) {
            // Manual callback paste remains available; do not redirect to another/unregistered address.
        }
    }

    private String accept(String state, String raw, boolean loopbackOnly) {
        synchronized (LOCK) {
            JSONObject row = load();
            if (!matches(row,state) || !"pending".equals(row.optString("status"))) return "没有待完成的授权，请重新登录";
            if (raw == null || raw.length() > 4096) return "回调地址过长或为空";
            try {
                raw = raw.trim();
                String code = raw;
                if (code.startsWith("sk-") || code.startsWith("xai-") || code.startsWith("eyJ"))
                    return "请粘贴授权码或回调链接，不要粘贴访问令牌";
                if (loopbackOnly || !code.matches("[A-Za-z0-9._~-]{8,1024}")) {
                    Uri uri = Uri.parse(raw);
                    if (!REDIRECT.equals(uri.buildUpon().clearQuery().fragment(null).build().toString()) ||
                        uri.getFragment() != null) return "请粘贴官方 localhost 回调完整地址或授权码";
                    if (!state.equals(one(uri,"state"))) return "授权状态不匹配，请使用本次登录的回调";
                    if (one(uri,"error") != null) {
                        finish(row,false,"授权被拒绝或取消，请重新登录",null);
                        return "";
                    }
                    code = one(uri,"code");
                }
                if (code == null || !code.matches("[A-Za-z0-9._~-]{8,1024}")) return "没有可用的授权码";
                // A pasted bare code has no state in it. Only this attempt's verified PKCE verifier can redeem it.
                row.put("code",code).put("status","exchanging");
                store(row);
                stopReceiver(state);
                queueExchange(state);
                return "";
            } catch (Exception malformed) { return "无法保存授权回调，请重新尝试"; }
        }
    }

    private void queueExchange(String state) {
        if (state.equals(inFlight)) return;
        inFlight = state;
        NETWORK.execute(() -> exchange(state));
    }

    private void exchange(String state) {
        JSONObject row;
        synchronized (LOCK) { row = load(); }
        JSONObject payload = null;
        String error = "";
        HttpURLConnection connection = null;
        try {
            if (!matches(row,state)) return;
            String body = "grant_type=authorization_code&client_id=" + Uri.encode(CLIENT_ID)
                + "&redirect_uri=" + Uri.encode(REDIRECT) + "&code=" + Uri.encode(row.getString("code"))
                + "&code_verifier=" + Uri.encode(row.getString("verifier"));
            byte[] bytes = body.getBytes(StandardCharsets.UTF_8);
            connection = ModelNetwork.open(new URL(TOKEN_URL),"subscription");
            connection.setInstanceFollowRedirects(false);
            connection.setRequestMethod("POST");
            connection.setRequestProperty("Content-Type","application/x-www-form-urlencoded");
            connection.setRequestProperty("Accept","application/json");
            connection.setDoOutput(true);
            connection.setConnectTimeout(15000);
            connection.setReadTimeout(20000);
            connection.setFixedLengthStreamingMode(bytes.length);
            try (OutputStream stream = connection.getOutputStream()) { stream.write(bytes); }
            int http = connection.getResponseCode();
            if (http<200 || http>=300) {
                error = "官方令牌接口返回 HTTP " + http + "，请检查代理或重新登录";
            } else {
                try (InputStream stream = connection.getInputStream()) {
                    JSONObject tokens = new JSONObject(read(stream));
                    String access = tokens.optString("access_token");
                    if (access.isEmpty()) error = "官方令牌接口没有返回 access_token";
                    else payload = new JSONObject().put("token",access).put("refreshToken",tokens.optString("refresh_token"))
                        .put("expiresIn",tokens.optLong("expires_in",0)).put("idToken",tokens.optString("id_token"));
                }
            }
        } catch (Exception failed) {
            error = "经订阅代理换取令牌失败，请检查代理后重新登录";
        } finally {
            if (connection != null) connection.disconnect();
            synchronized (LOCK) {
                if (state.equals(inFlight)) inFlight="";
                JSONObject current = load();
                if (matches(current,state) && "exchanging".equals(current.optString("status"))) {
                    finish(current,payload!=null,error,payload);
                }
            }
        }
    }

    private void finish(JSONObject row, boolean ok, String error, JSONObject payload) {
        try {
            JSONObject result = payload != null ? payload : new JSONObject().put("error",error);
            row.remove("code");
            row.remove("verifier");
            row.put("status",ok?"success":"error").put("result",result.put("ok",ok));
            // Give the resumed UI time to durably acknowledge the result.
            row.put("expiresAt",System.currentTimeMillis()+TTL);
            store(row);
            String state = row.optString("state");
            stopReceiver(state);
            TIMERS.schedule(() -> { synchronized (LOCK) { load(); } }, TTL, TimeUnit.MILLISECONDS);
        } catch (Exception failure) { clear(row.optString("state")); }
    }

    private static String one(Uri uri,String name) {
        List<String> values = uri.getQueryParameters(name);
        if (values.size()>1) throw new IllegalArgumentException("Duplicate parameter");
        return values.isEmpty()?null:values.get(0);
    }

    private static boolean matches(JSONObject row,String state) {
        return row!=null && state!=null && !state.isEmpty() && state.equals(row.optString("state"));
    }

    private static void stopReceiver(String state) {
        if (receiverState.equals(state) && loopback!=null) {
            loopback.close();
            loopback=null;
            receiverState="";
        }
    }

    private void clear(String state) {
        stopReceiver(state);
        file.delete();
    }

    private JSONObject load() {
        try {
            if (!file.getBaseFile().exists()) return null;
            JSONObject packet = new JSONObject(new String(file.readFully(),StandardCharsets.UTF_8));
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE,key(),new GCMParameterSpec(128,Base64.decode(packet.getString("iv"),Base64.NO_WRAP)));
            byte[] plaintext = cipher.doFinal(Base64.decode(packet.getString("data"),Base64.NO_WRAP));
            JSONObject row = new JSONObject(new String(plaintext,StandardCharsets.UTF_8));
            if (row.optLong("expiresAt") <= System.currentTimeMillis()) {
                clear(row.optString("state")); return null;
            }
            return row;
        } catch (Exception invalid) {
            file.delete();
            return null;
        }
    }

    private void store(JSONObject row) throws Exception {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE,key());
        byte[] data = cipher.doFinal(row.toString().getBytes(StandardCharsets.UTF_8));
        JSONObject packet = new JSONObject().put("iv",Base64.encodeToString(cipher.getIV(),Base64.NO_WRAP))
            .put("data",Base64.encodeToString(data,Base64.NO_WRAP));
        FileOutputStream output = file.startWrite();
        try {
            output.write(packet.toString().getBytes(StandardCharsets.UTF_8));
            file.finishWrite(output);
        } catch (Exception failure) { file.failWrite(output); throw failure; }
    }

    private static SecretKey key() throws Exception { return key(KEY_ALIAS); }

    static synchronized SecretKey key(String alias) throws Exception {
        KeyStore keyStore = KeyStore.getInstance("AndroidKeyStore");
        keyStore.load(null);
        if (keyStore.containsAlias(alias)) return (SecretKey) keyStore.getKey(alias,null);
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES,"AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(alias,KeyProperties.PURPOSE_ENCRYPT|KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256).build());
        return generator.generateKey();
    }

    private static String encoder(byte[] bytes) {
        return Base64.encodeToString(bytes,Base64.URL_SAFE|Base64.NO_PADDING|Base64.NO_WRAP);
    }

    private static String read(InputStream stream) throws Exception {
        ByteArrayOutputStream output = new ByteArrayOutputStream();
        byte[] buffer = new byte[4096];
        for (int size; (size=stream.read(buffer))!=-1;) {
            if (output.size()+size>256*1024) throw new IllegalArgumentException("Response too large");
            output.write(buffer,0,size);
        }
        return new String(output.toByteArray(),StandardCharsets.UTF_8);
    }
}
