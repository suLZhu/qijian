package com.sulzhu.aihome;

import android.net.Uri;
import android.util.AtomicFile;
import android.util.Base64;
import android.webkit.JavascriptInterface;
import org.json.JSONObject;
import java.io.*;
import java.net.*;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.List;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Set;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;

/**
 * Gmail 官方远程 MCP。Google 凭据只存 Android Keystore 加密区，不进 WebView/备份。
 * 栖间不支持 MCP form elicitation，走官方回退端点 v1self；写操作由栖间工具权限
 * 把关（默认自动，用户明确要求，可改 ask/deny）。OAuth client 由用户在 Google Cloud Personal mode 自建（Desktop 类型，
 * 勾选 AI-powered agent），Client ID/Secret 在连接时填入并加密保存。
 */
public final class GmailMcpBridge {
    private static final String MCP_URL = "https://gmailmcp.googleapis.com/mcp/v1self";
    private static final String AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
    private static final String TOKEN_URL = "https://oauth2.googleapis.com/token";
    private static final int PORT = 1457;
    private static final String REDIRECT = "http://localhost:" + PORT + "/auth/callback";
    private static final String PROTOCOL = "2025-03-26";
    private static final String SCOPES = "https://www.googleapis.com/auth/gmail.readonly"
        + " https://www.googleapis.com/auth/gmail.compose"
        + " https://www.googleapis.com/auth/gmail.modify"
        + " https://www.googleapis.com/auth/gmail.settings.basic";
    // 用户明确全开：读、草稿、发送、回复、转发、标签、垃圾邮件、回收站、过滤器。
    private static final Set<String> ALLOWED_TOOLS = new HashSet<>(Arrays.asList(
        "search_threads", "get_thread", "get_message", "list_drafts", "get_draft", "list_labels", "list_filters",
        "create_draft", "update_draft", "send_message", "reply", "forward",
        "create_label", "update_label", "label_message", "label_thread", "unlabel_message", "unlabel_thread",
        "update_message_labels", "apply_sensitive_message_label", "apply_sensitive_thread_label",
        "mark_message_spam", "mark_thread_spam", "unmark_message_spam", "unmark_thread_spam",
        "trash_message", "trash_thread", "untrash_message", "untrash_thread", "create_filter"));
    private static final ScheduledExecutorService NETWORK = Executors.newSingleThreadScheduledExecutor();
    private static final ScheduledExecutorService TIMERS = Executors.newSingleThreadScheduledExecutor();
    private static final ThreadPoolExecutor RPC = new ThreadPoolExecutor(2,2,0,TimeUnit.SECONDS,new ArrayBlockingQueue<>(8));
    private static final ConcurrentHashMap<String,String> RESULTS = new ConcurrentHashMap<>();
    private static final Object LOCK = new Object();
    private static final Object CREDENTIAL_LOCK = new Object();
    private static final SecureRandom RANDOM = new SecureRandom();
    private static final byte[] AAD = "qijian.gmail.mcp.v1".getBytes(StandardCharsets.UTF_8);
    private static Attempt pending;
    private static String sessionId;
    private final MainActivity activity;
    private final AtomicFile credentialFile;

    private static class Attempt {
        final String state = nonce(), verifier = nonce();
        final String clientId, clientSecret;
        OAuthLoopback receiver;
        String phase = "opening", message = "";
        Attempt(String clientId, String clientSecret) { this.clientId = clientId; this.clientSecret = clientSecret; }
    }
    private static final class GmailError extends IOException {
        GmailError(String message) { super(message); }
    }
    private static final class Response {
        final int status; final String body; final String session;
        Response(int status, String body, String session) { this.status = status; this.body = body; this.session = session; }
    }

    GmailMcpBridge(MainActivity activity) {
        this.activity = activity;
        credentialFile = new AtomicFile(new File(activity.getNoBackupFilesDir(), "gmail-mcp"));
    }
    @JavascriptInterface public String begin(String clientId, String clientSecret) {
        synchronized (LOCK) {
            if (active(pending)) return "请先完成或取消正在进行的 Gmail 授权";
            String id = clientId == null ? "" : clientId.trim();
            if (id.isEmpty() || id.length() > 512) return "请先填 Google OAuth Client ID";
            String secret = clientSecret == null ? "" : clientSecret.trim();
            if (secret.length() > 512) return "Client Secret 太长";
            final Attempt attempt = new Attempt(id, secret);
            pending = attempt;
            TIMERS.schedule(() -> fail(attempt,"授权已过期，请重新连接"), 10, TimeUnit.MINUTES);
            NETWORK.execute(() -> launch(attempt));
            return "";
        }
    }
    @JavascriptInterface public String status() {
        synchronized (LOCK) {
            try {
                if (pending == null) return "{}";
                return new JSONObject().put("phase",pending.phase).put("message",pending.message).toString();
            } catch (Exception invalid) { return "{}"; }
        }
    }
    @JavascriptInterface public void acknowledge() {
        synchronized (LOCK) { if (pending != null && !active(pending)) pending = null; }
    }
    @JavascriptInterface public void cancel() {
        synchronized (LOCK) { if (pending != null) fail(pending,"已取消，原有连接保持不变"); }
    }
    @JavascriptInterface public boolean connected() {
        synchronized (CREDENTIAL_LOCK) {
            try { return !load().optString("access").isEmpty(); } catch (Exception invalid) { return false; }
        }
    }
    @JavascriptInterface public void disconnect() {
        synchronized (LOCK) {
            if (pending != null) { close(pending); pending = null; }
            sessionId = null;
            synchronized (CREDENTIAL_LOCK) { credentialFile.delete(); }
        }
    }

    private void launch(Attempt attempt) {
        try {
            String challenge = encode(MessageDigest.getInstance("SHA-256").digest(attempt.verifier.getBytes(StandardCharsets.US_ASCII)));
            Uri auth = Uri.parse(AUTH_URL).buildUpon()
                .appendQueryParameter("client_id",attempt.clientId)
                .appendQueryParameter("response_type","code").appendQueryParameter("redirect_uri",REDIRECT)
                .appendQueryParameter("scope",SCOPES)
                .appendQueryParameter("access_type","offline").appendQueryParameter("prompt","consent")
                .appendQueryParameter("state",attempt.state).appendQueryParameter("code_challenge",challenge)
                .appendQueryParameter("code_challenge_method","S256").build();
            synchronized (LOCK) {
                if (pending != attempt || !active(attempt)) return;
                attempt.receiver = new OAuthLoopback(PORT, redirect -> accept(attempt, redirect));
                attempt.phase = "waiting";
            }
            activity.runOnUiThread(() -> {
                synchronized (LOCK) {
                    if (pending != attempt || !"waiting".equals(attempt.phase)) return;
                    try { activity.startActivity(SubscriptionOAuthBridge.systemBrowserIntent(activity,auth.toString())); }
                    catch (RuntimeException missing) { fail(attempt,"找不到可用的系统浏览器"); }
                }
            });
        } catch(Exception error) { fail(attempt, friendly(error,"无法打开 Gmail 授权，请检查网络后重试")); }
    }

    private boolean accept(Attempt attempt, String redirect) {
        synchronized (LOCK) {
            if (pending != attempt || !"waiting".equals(attempt.phase)) return false;
            try {
                Uri uri = Uri.parse(redirect);
                if (!REDIRECT.equals(uri.buildUpon().clearQuery().fragment(null).build().toString())
                    || uri.getFragment()!=null || !attempt.state.equals(one(uri,"state"))) return false;
                String iss = one(uri,"iss");
                if (iss != null && !"https://accounts.google.com".equals(iss)) return false;
                if (one(uri,"error") != null) { fail(attempt,"Gmail 授权被拒绝或取消"); return true; }
                final String code = one(uri,"code");
                if (code == null || code.isEmpty() || code.length() > 2048) return false;
                attempt.phase = "exchanging";
                close(attempt);
                NETWORK.execute(() -> exchange(attempt,code));
                return true;
            } catch (RuntimeException invalid) { return false; }
        }
    }
    private void exchange(Attempt attempt, String code) {
        try {
            JSONObject tokens = token("authorization_code",attempt.clientId,attempt.clientSecret,
                "&redirect_uri="+Uri.encode(REDIRECT)+"&code="+Uri.encode(code)
                +"&code_verifier="+Uri.encode(attempt.verifier));
            JSONObject next = tokenRecord(tokens, new JSONObject()
                .put("clientId",attempt.clientId).put("clientSecret",attempt.clientSecret));
            // Probe the authenticated catalog without reading any mail.
            sessionId = null;
            JSONObject probe = rpc(next.getString("access"),new JSONObject().put("jsonrpc","2.0")
                .put("id","qijian-probe").put("method","tools/list").put("params",new JSONObject()));
            org.json.JSONArray tools = probe.optJSONObject("result") == null ? null : probe.getJSONObject("result").optJSONArray("tools");
            boolean found = false;
            if (tools != null) for (int i=0;i<tools.length();i++) {
                JSONObject tool=tools.optJSONObject(i);
                if(tool!=null && "search_threads".equals(bare(tool.optString("name")))) { found=true; break; }
            }
            if (!found) throw new GmailError("Gmail 没有返回可用的邮件工具，请确认已启用 Gmail API 与 Gmail MCP API，且 OAuth client 勾选了 AI-powered agent");
            synchronized (LOCK) {
                if (pending != attempt || !"exchanging".equals(attempt.phase)) return;
                synchronized (CREDENTIAL_LOCK) { store(next); }
                attempt.phase = "success";
            }
        } catch(Exception error) { fail(attempt,friendly(error,"Gmail 授权未完成，请重新连接")); }
    }

    private static JSONObject token(String grant,String clientId,String clientSecret,String extra) throws Exception {
        String body = "grant_type="+grant+"&client_id="+Uri.encode(clientId)+extra
            + (clientSecret == null || clientSecret.isEmpty() ? "" : "&client_secret="+Uri.encode(clientSecret));
        Response result = post(TOKEN_URL,body,"application/x-www-form-urlencoded",null,null);
        if(result.status<200||result.status>=300)
            throw new GmailError("Gmail "+("refresh_token".equals(grant)?"续期":"换取授权")+"失败（HTTP "+result.status+"）"
                +("refresh_token".equals(grant)&&result.status==400?"，请重新授权":""));
        return new JSONObject(result.body);
    }
    private static JSONObject tokenRecord(JSONObject tokens,JSONObject record) throws Exception {
        String access=tokens.optString("access_token"), refresh=tokens.optString("refresh_token");
        if (access.isEmpty() || !"bearer".equalsIgnoreCase(tokens.optString("token_type"))) throw new GmailError("Google 未返回有效的授权凭证");
        if (refresh.isEmpty()) refresh=record.optString("refresh");
        if (refresh.isEmpty()) throw new GmailError("Google 没有返回可用于续期的凭证，请重新授权");
        long expires=Math.max(0,Math.min(tokens.optLong("expires_in",0),TimeUnit.DAYS.toSeconds(365)));
        return record.put("access",access).put("refresh",refresh)
            .put("expires",expires==0?0:System.currentTimeMillis()+expires*1000);
    }
    @JavascriptInterface public String request(String body) {
        if (body == null || body.length()>256*1024) return "";
        String id=nonce();
        RESULTS.put(id,"");
        try {
            RPC.execute(()->{
                String result=performRequest(body);
                RESULTS.replace(id,result);
            });
            TIMERS.schedule(()->RESULTS.remove(id),120,TimeUnit.SECONDS);
            return id;
        } catch(RejectedExecutionException busy){RESULTS.remove(id);return "";}
    }
    @JavascriptInterface public String take(String id) {
        String result=RESULTS.get(id);
        if(result==null) return "{\"bridgeError\":\"Gmail 请求已过期\"}";
        return result.isEmpty()?"":RESULTS.remove(id);
    }
    @JavascriptInterface public void forget(String id){if(id!=null)RESULTS.remove(id);}

    private String performRequest(String body) {
        try {
            if (body == null || body.length()>256*1024) throw new GmailError("Gmail 请求大小超出限制");
            JSONObject packet=new JSONObject(body);
            String method=packet.getString("method");
            JSONObject params=packet.optJSONObject("params");
            String name=params==null?"":params.optString("name");
            if (!"tools/list".equals(method) && !("tools/call".equals(method)&&ALLOWED_TOOLS.contains(bare(name))))
                throw new GmailError("Gmail 该工具未开放");
            String access=access(null);
            try { return rpc(access,packet).toString(); }
            catch (GmailError error) {
                if ("Gmail MCP HTTP 401".equals(error.getMessage())) {
                    sessionId = null;
                    return rpc(access(access),packet).toString();
                }
                if ("Gmail MCP HTTP 404".equals(error.getMessage())) {
                    // Session expired server-side; re-initialize once.
                    sessionId = null;
                    return rpc(access,packet).toString();
                }
                throw error;
            }
        } catch(Exception error) {
            try { return new JSONObject().put("bridgeError",friendly(error,"Gmail 连接失败，请检查网络后重试")).toString(); }
            catch(Exception ignored) { return "{}"; }
        }
    }

    private String access(String rejected) throws Exception {
        synchronized (CREDENTIAL_LOCK) {
            JSONObject record=load();
            String access=record.optString("access");
            if (access.isEmpty()) throw new GmailError("请先在 MCP 设置连接 Gmail");
            long expires=record.optLong("expires");
            boolean stale=expires>0 && expires<=System.currentTimeMillis()+30000;
            if (!stale && (rejected==null || !rejected.equals(access))) return access;
            JSONObject refreshed=token("refresh_token",record.getString("clientId"),record.optString("clientSecret"),
                "&refresh_token="+Uri.encode(record.getString("refresh")));
            store(tokenRecord(refreshed,record));
            return record.getString("access");
        }
    }
    private static synchronized void ensureSession(String access) throws Exception {
        if (sessionId != null) return;
        JSONObject init = new JSONObject().put("jsonrpc","2.0").put("id","qijian-init").put("method","initialize")
            .put("params",new JSONObject().put("protocolVersion",PROTOCOL)
                .put("capabilities",new JSONObject())
                .put("clientInfo",new JSONObject().put("name","Qijian").put("version","1.0")));
        Response response = post(MCP_URL,init.toString(),"application/json",access,null);
        if(response.status<200||response.status>=300) throw new GmailError("Gmail MCP HTTP "+response.status);
        JSONObject data = parseSse(response.body,"qijian-init");
        if (data == null || !data.has("result")) throw new GmailError("Gmail MCP 初始化失败");
        sessionId = response.session;
        JSONObject ready = new JSONObject().put("jsonrpc","2.0").put("method","notifications/initialized");
        post(MCP_URL,ready.toString(),"application/json",access,sessionId);
    }
    private static JSONObject rpc(String access,JSONObject packet) throws Exception {
        ensureSession(access);
        Response response=post(MCP_URL,packet.toString(),"application/json",access,sessionId);
        if(response.status<200||response.status>=300) throw new GmailError("Gmail MCP HTTP "+response.status);
        JSONObject data = parseSse(response.body,packet.optString("id"));
        if (data == null) throw new GmailError("Gmail MCP 响应缺少工具结果");
        return data;
    }
    private static JSONObject parseSse(String body,String id) {
        String text=body.trim();
        if(text.startsWith("{")) {
            try { return new JSONObject(text); } catch(Exception ignored) { return null; }
        }
        for(String line:text.split("\\r?\\n")) {
            if(!line.startsWith("data:")) continue;
            try {
                JSONObject data=new JSONObject(line.substring(5).trim());
                if(data.has("id")&&data.optString("id").equals(id)) return data;
            } catch(Exception ignored) { }
        }
        return null;
    }
    private static Response post(String url,String body,String content,String access,String session) throws Exception {
        HttpURLConnection connection=(HttpURLConnection)new URL(url).openConnection();
        try {
            byte[] bytes=body.getBytes(StandardCharsets.UTF_8);
            connection.setInstanceFollowRedirects(false);
            connection.setRequestMethod("POST"); connection.setDoOutput(true);
            connection.setConnectTimeout(12000); connection.setReadTimeout(60000);
            connection.setRequestProperty("Content-Type",content);
            connection.setRequestProperty("Accept",access==null?"application/json":"application/json, text/event-stream");
            connection.setRequestProperty("User-Agent","Qijian-MCP/1.0");
            if(access!=null) {
                connection.setRequestProperty("Authorization","Bearer "+access);
                connection.setRequestProperty("MCP-Protocol-Version",PROTOCOL);
                if(session!=null&&!session.isEmpty()) connection.setRequestProperty("Mcp-Session-Id",session);
            }
            connection.setFixedLengthStreamingMode(bytes.length);
            try(OutputStream out=connection.getOutputStream()){out.write(bytes);}
            int http=connection.getResponseCode();
            String sid=connection.getHeaderField("Mcp-Session-Id");
            if(sid==null) sid=connection.getHeaderField("mcp-session-id");
            if(http<200||http>=300) return new Response(http,"",sid);
            try(InputStream in=connection.getInputStream(); ByteArrayOutputStream out=new ByteArrayOutputStream()){
                byte[] buffer=new byte[4096];
                for(int n;(n=in.read(buffer))!=-1;){
                    if(out.size()+n>4*1024*1024) throw new GmailError("Gmail 返回内容太长");
                    out.write(buffer,0,n);
                }
                return new Response(http,out.toString("UTF-8"),sid);
            }
        } finally { connection.disconnect(); }
    }

    private JSONObject load() throws Exception {
        if(!credentialFile.getBaseFile().exists()) return new JSONObject();
        JSONObject stored=new JSONObject(new String(credentialFile.readFully(),StandardCharsets.UTF_8));
        Cipher cipher=Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE,SubscriptionOAuthBridge.key("qijian.gmail.mcp.v1"),new GCMParameterSpec(128,Base64.decode(stored.getString("iv"),Base64.NO_WRAP)));
        cipher.updateAAD(AAD);
        return new JSONObject(new String(cipher.doFinal(Base64.decode(stored.getString("data"),Base64.NO_WRAP)),StandardCharsets.UTF_8));
    }
    private void store(JSONObject row) throws Exception {
        Cipher cipher=Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE,SubscriptionOAuthBridge.key("qijian.gmail.mcp.v1"));
        cipher.updateAAD(AAD);
        JSONObject encrypted=new JSONObject().put("iv",Base64.encodeToString(cipher.getIV(),Base64.NO_WRAP))
            .put("data",Base64.encodeToString(cipher.doFinal(row.toString().getBytes(StandardCharsets.UTF_8)),Base64.NO_WRAP));
        FileOutputStream stream=credentialFile.startWrite();
        try { stream.write(encrypted.toString().getBytes(StandardCharsets.UTF_8)); credentialFile.finishWrite(stream); }
        catch(Exception failure){credentialFile.failWrite(stream);throw failure;}
    }
    private static String bare(String name) {
        if (name == null) return "";
        if (name.startsWith("gmail.") || name.startsWith("gmail_")) return name.substring(6);
        return name;
    }
    private static String one(Uri uri,String key) {
        List<String> values=uri.getQueryParameters(key);
        if(values.size()>1) throw new IllegalArgumentException();
        return values.isEmpty()?null:values.get(0);
    }
    private static String nonce(){byte[] bytes=new byte[32];RANDOM.nextBytes(bytes);return encode(bytes);}
    private static String encode(byte[] bytes){return Base64.encodeToString(bytes,Base64.URL_SAFE|Base64.NO_PADDING|Base64.NO_WRAP);}
    private static boolean active(Attempt a){return a!=null&&!"success".equals(a.phase)&&!"error".equals(a.phase);}
    private static void close(Attempt a){if(a.receiver!=null){a.receiver.close();a.receiver=null;}}
    private static void fail(Attempt a,String message){
        synchronized(LOCK){if(pending==a&&active(a)){close(a);a.phase="error";a.message=message;}}
    }
    private static String friendly(Exception error,String fallback){return error instanceof GmailError?error.getMessage():fallback;}
}
