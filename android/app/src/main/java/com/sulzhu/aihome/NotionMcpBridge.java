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
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import javax.crypto.Cipher;
import javax.crypto.spec.GCMParameterSpec;

/** Production credentials stay in the Android Keystore-backed store, never in WebView or backups. */
public final class NotionMcpBridge {
    private static final String ORIGIN = "https://mcp.notion.com", RESOURCE = ORIGIN + "/mcp";
    private static final int PORT = 1456;
    private static final String REDIRECT = "http://localhost:" + PORT + "/auth/callback";
    private static final String VERSION = "2026-07-28";
    private static final List<String> READ_TOOLS = Arrays.asList("notion-search", "notion-fetch");
    // Explicit write allowlist; delete/restore/connector tools stay blocked.
    private static final List<String> ALLOWED_TOOLS = Arrays.asList("notion-search", "notion-fetch",
        "notion-create-pages", "notion-update-page", "notion-create-comment", "notion-move-pages",
        "notion-duplicate-page", "notion-create-database", "notion-update-database", "notion-update-data-source");
    private static final ScheduledExecutorService NETWORK = Executors.newSingleThreadScheduledExecutor();
    private static final ScheduledExecutorService TIMERS = Executors.newSingleThreadScheduledExecutor();
    private static final ThreadPoolExecutor RPC = new ThreadPoolExecutor(2,2,0,TimeUnit.SECONDS,new ArrayBlockingQueue<>(8));
    private static final ConcurrentHashMap<String,String> RESULTS = new ConcurrentHashMap<>();
    private static final Object LOCK = new Object();
    private static final Object CREDENTIAL_LOCK = new Object();
    private static final SecureRandom RANDOM = new SecureRandom();
    private static final byte[] AAD = "qijian.notion.mcp.v1".getBytes(StandardCharsets.UTF_8);
    private static Attempt pending;
    private final MainActivity activity;
    private final AtomicFile credentialFile;

    private static class Attempt {
        final String state = nonce(), verifier = nonce();
        OAuthLoopback receiver;
        String phase = "opening", message = "";
    }
    private static final class NotionError extends IOException {
        NotionError(String message) { super(message); }
    }
    private static final class Response {
        final int status; final String body;
        Response(int status, String body) { this.status = status; this.body = body; }
    }

    NotionMcpBridge(MainActivity activity) {
        this.activity = activity;
        credentialFile = new AtomicFile(new File(activity.getNoBackupFilesDir(), "notion-mcp"));
    }
    @JavascriptInterface public String begin() {
        synchronized (LOCK) {
            if (active(pending)) return "请先完成或取消正在进行的 Notion 授权";
            final Attempt attempt = new Attempt();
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
            synchronized (CREDENTIAL_LOCK) { credentialFile.delete(); }
        }
    }

    private void launch(Attempt attempt) {
        try {
            String clientId;
            synchronized (CREDENTIAL_LOCK) {
                JSONObject stored = load();
                clientId = stored.optString("clientId");
                if (clientId.isEmpty()) {
                    JSONObject request = new JSONObject().put("client_name","Qijian")
                        .put("redirect_uris",new org.json.JSONArray().put(REDIRECT))
                        .put("grant_types",new org.json.JSONArray().put("authorization_code").put("refresh_token"))
                        .put("response_types",new org.json.JSONArray().put("code"))
                        .put("token_endpoint_auth_method","none");
                    clientId = object(post("/register",request.toString(),"application/json",null,null,null),"注册栖间").getString("client_id");
                    store(stored.put("clientId",clientId));
                }
            }
            String challenge = encode(MessageDigest.getInstance("SHA-256").digest(attempt.verifier.getBytes(StandardCharsets.US_ASCII)));
            final String registeredId = clientId;
            Uri auth = Uri.parse(ORIGIN + "/authorize").buildUpon()
                .appendQueryParameter("resource",RESOURCE).appendQueryParameter("client_id",clientId)
                .appendQueryParameter("response_type","code").appendQueryParameter("redirect_uri",REDIRECT)
                .appendQueryParameter("state",attempt.state).appendQueryParameter("code_challenge",challenge)
                .appendQueryParameter("code_challenge_method","S256").appendQueryParameter("scope","default")
                .appendQueryParameter("prompt","consent").build();
            synchronized (LOCK) {
                if (pending != attempt || !active(attempt)) return;
                attempt.receiver = new OAuthLoopback(PORT, redirect -> accept(attempt, registeredId, redirect));
                attempt.phase = "waiting";
            }
            activity.runOnUiThread(() -> {
                synchronized (LOCK) {
                    if (pending != attempt || !"waiting".equals(attempt.phase)) return;
                    try { activity.startActivity(SubscriptionOAuthBridge.systemBrowserIntent(activity,auth.toString())); }
                    catch (RuntimeException missing) { fail(attempt,"找不到可用的系统浏览器"); }
                }
            });
        } catch(Exception error) { fail(attempt, friendly(error,"无法打开 Notion 授权，请检查网络后重试")); }
    }

    private boolean accept(Attempt attempt, String clientId, String redirect) {
        synchronized (LOCK) {
            if (pending != attempt || !"waiting".equals(attempt.phase)) return false;
            try {
                Uri uri = Uri.parse(redirect);
                if (!REDIRECT.equals(uri.buildUpon().clearQuery().fragment(null).build().toString())
                    || uri.getFragment()!=null || !attempt.state.equals(one(uri,"state"))
                    || !ORIGIN.equals(one(uri,"iss"))) return false;
                if (one(uri,"error") != null) { fail(attempt,"Notion 授权被拒绝或取消"); return true; }
                final String code = one(uri,"code");
                if (code == null || code.isEmpty() || code.length() > 2048) return false;
                attempt.phase = "exchanging";
                close(attempt);
                NETWORK.execute(() -> exchange(attempt,clientId,code));
                return true;
            } catch (RuntimeException invalid) { return false; }
        }
    }
    private void exchange(Attempt attempt, String clientId, String code) {
        try {
            JSONObject tokens = token("authorization_code",clientId,"&redirect_uri="+Uri.encode(REDIRECT)
                +"&code="+Uri.encode(code)+"&code_verifier="+Uri.encode(attempt.verifier));
            JSONObject next = tokenRecord(tokens, new JSONObject().put("clientId",clientId))
                .put("workspaceId",tokens.optString("workspace_id"));
            // Probe the authenticated catalog without reading any user pages.
            JSONObject probe = rpc(next.getString("access"),new JSONObject().put("jsonrpc","2.0")
                .put("id",1).put("method","tools/list"),"tools/list","");
            org.json.JSONArray tools = probe.optJSONObject("result") == null ? null : probe.getJSONObject("result").optJSONArray("tools");
            boolean found = false;
            if (tools != null) for (int i=0;i<tools.length();i++) {
                JSONObject tool=tools.optJSONObject(i);
                if(tool!=null && READ_TOOLS.contains(tool.optString("name"))) { found=true; break; }
            }
            if (!found) throw new NotionError("Notion 没有返回可用的搜索或读页工具");
            synchronized (LOCK) {
                if (pending != attempt || !"exchanging".equals(attempt.phase)) return;
                synchronized (CREDENTIAL_LOCK) {
                    String previousWorkspace = load().optString("workspaceId");
                    if (!previousWorkspace.isEmpty() && !previousWorkspace.equals(next.optString("workspaceId")))
                        throw new NotionError("这不是原来的 Notion 工作区。若要切换，请先移除旧连接，再添加并绑定助手。");
                    store(next);
                }
                attempt.phase = "success";
            }
        } catch(Exception error) { fail(attempt,friendly(error,"Notion 授权未完成，请重新连接")); }
    }

    private static JSONObject token(String grant,String clientId,String extra) throws Exception {
        return object(post("/token","grant_type="+grant+"&resource="+Uri.encode(RESOURCE)
            +"&client_id="+Uri.encode(clientId)+extra,"application/x-www-form-urlencoded",null,null,null),
            "refresh_token".equals(grant)?"续期":"换取授权");
    }
    private static JSONObject tokenRecord(JSONObject tokens,JSONObject record) throws Exception {
        String access=tokens.optString("access_token"), refresh=tokens.optString("refresh_token");
        if (access.isEmpty() || !"bearer".equalsIgnoreCase(tokens.optString("token_type"))) throw new NotionError("Notion 未返回有效的授权凭证");
        if (refresh.isEmpty()) refresh=record.optString("refresh");
        if (refresh.isEmpty()) throw new NotionError("Notion 没有返回可用于续期的凭证");
        long expires=Math.max(0,Math.min(tokens.optLong("expires_in",0),TimeUnit.DAYS.toSeconds(365)));
        return record.put("access",access).put("refresh",refresh)
            .put("expires",expires==0?0:System.currentTimeMillis()+expires*1000);
    }
    @JavascriptInterface public String request(String body) {
        if (body == null || body.length()>128*1024) return "";
        String id=nonce();
        RESULTS.put(id,"");
        try {
            RPC.execute(()->{
                String result=performRequest(body);
                RESULTS.replace(id,result);
            });
            TIMERS.schedule(()->RESULTS.remove(id),90,TimeUnit.SECONDS);
            return id;
        } catch(RejectedExecutionException busy){RESULTS.remove(id);return "";}
    }
    @JavascriptInterface public String take(String id) {
        String result=RESULTS.get(id);
        if(result==null) return "{\"bridgeError\":\"Notion 请求已过期\"}";
        return result.isEmpty()?"":RESULTS.remove(id);
    }
    @JavascriptInterface public void forget(String id){if(id!=null)RESULTS.remove(id);}

    private String performRequest(String body) {
        try {
            if (body == null || body.length()>128*1024) throw new NotionError("Notion 请求大小超出限制");
            JSONObject packet=new JSONObject(body);
            String method=packet.getString("method");
            JSONObject params=packet.optJSONObject("params");
            String name=params==null?"":params.optString("name");
            if (!"tools/list".equals(method) && !("tools/call".equals(method)&&ALLOWED_TOOLS.contains(name)))
                throw new NotionError("Notion 该工具未开放（删除类工具不开放）");
            String access=access(null);
            try { return rpc(access,packet,method,name).toString(); }
            catch (NotionError error) {
                if (!"Notion MCP HTTP 401".equals(error.getMessage())) throw error;
                return rpc(access(access),packet,method,name).toString();
            }
        } catch(Exception error) {
            try { return new JSONObject().put("bridgeError",friendly(error,"Notion 连接失败，请检查网络后重试")).toString(); }
            catch(Exception ignored) { return "{}"; }
        }
    }

    private String access(String rejected) throws Exception {
        synchronized (CREDENTIAL_LOCK) {
            JSONObject record=load();
            String access=record.optString("access");
            if (access.isEmpty()) throw new NotionError("请先在 MCP 设置连接 Notion");
            long expires=record.optLong("expires");
            boolean stale=expires>0 && expires<=System.currentTimeMillis()+30000;
            if (!stale && (rejected==null || !rejected.equals(access))) return access;
            JSONObject refreshed=token("refresh_token",record.getString("clientId"),"&refresh_token="+Uri.encode(record.getString("refresh")));
            store(tokenRecord(refreshed,record));
            return record.getString("access");
        }
    }
    private static JSONObject rpc(String access,JSONObject packet,String method,String name) throws Exception {
        JSONObject params=packet.optJSONObject("params");
        if(params==null) params=new JSONObject();
        params.put("_meta",new JSONObject().put("io.modelcontextprotocol/protocolVersion",VERSION)
            .put("io.modelcontextprotocol/clientCapabilities",new JSONObject())
            .put("io.modelcontextprotocol/clientInfo",new JSONObject().put("name","Qijian").put("version","1.0")));
        packet.put("params",params);
        Response response=post("/mcp",packet.toString(),"application/json",access,method,name);
        if(response.status<200||response.status>=300) throw new NotionError("Notion MCP HTTP "+response.status);
        String text=response.body.trim();
        if(text.startsWith("{")) return new JSONObject(text);
        for(String line:text.split("\\r?\\n")) {
            if(!line.startsWith("data:")) continue;
            try {
                JSONObject data=new JSONObject(line.substring(5).trim());
                if(data.has("id")&&data.optString("id").equals(packet.optString("id"))) return data;
            } catch(Exception ignored) { }
        }
        throw new NotionError("Notion MCP 响应缺少工具结果");
    }
    private static JSONObject object(Response result,String action) throws Exception {
        if(result.status<200||result.status>=300)
            throw new NotionError("Notion "+action+"失败（HTTP "+result.status+"）"+("续期".equals(action)&&result.status==400?"，请重新授权":""));
        return new JSONObject(result.body);
    }
    private static Response post(String path,String body,String content,String access,String method,String name) throws Exception {
        HttpURLConnection connection=(HttpURLConnection)new URL(ORIGIN+path).openConnection();
        try {
            byte[] bytes=body.getBytes(StandardCharsets.UTF_8);
            connection.setInstanceFollowRedirects(false);
            connection.setRequestMethod("POST"); connection.setDoOutput(true);
            connection.setConnectTimeout(12000); connection.setReadTimeout(16000);
            connection.setRequestProperty("Content-Type",content);
            connection.setRequestProperty("Accept",access==null?"application/json":"application/json, text/event-stream");
            connection.setRequestProperty("User-Agent","Qijian-MCP/1.0");
            if(access!=null) {
                connection.setRequestProperty("Authorization","Bearer "+access);
                connection.setRequestProperty("MCP-Protocol-Version",VERSION);
                connection.setRequestProperty("Mcp-Method",method);
                if(name!=null&&!name.isEmpty()) connection.setRequestProperty("Mcp-Name",name);
            }
            connection.setFixedLengthStreamingMode(bytes.length);
            try(OutputStream out=connection.getOutputStream()){out.write(bytes);}
            int http=connection.getResponseCode();
            if(http<200||http>=300) return new Response(http,"");
            try(InputStream in=connection.getInputStream(); ByteArrayOutputStream out=new ByteArrayOutputStream()){
                byte[] buffer=new byte[4096];
                for(int n;(n=in.read(buffer))!=-1;){
                    if(out.size()+n>2*1024*1024) throw new NotionError("Notion 返回内容太长");
                    out.write(buffer,0,n);
                }
                return new Response(http,out.toString("UTF-8"));
            }
        } finally { connection.disconnect(); }
    }

    private JSONObject load() throws Exception {
        if(!credentialFile.getBaseFile().exists()) return new JSONObject();
        JSONObject stored=new JSONObject(new String(credentialFile.readFully(),StandardCharsets.UTF_8));
        Cipher cipher=Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.DECRYPT_MODE,SubscriptionOAuthBridge.key("qijian.notion.mcp.v1"),new GCMParameterSpec(128,Base64.decode(stored.getString("iv"),Base64.NO_WRAP)));
        cipher.updateAAD(AAD);
        return new JSONObject(new String(cipher.doFinal(Base64.decode(stored.getString("data"),Base64.NO_WRAP)),StandardCharsets.UTF_8));
    }
    private void store(JSONObject row) throws Exception {
        Cipher cipher=Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE,SubscriptionOAuthBridge.key("qijian.notion.mcp.v1"));
        cipher.updateAAD(AAD);
        JSONObject encrypted=new JSONObject().put("iv",Base64.encodeToString(cipher.getIV(),Base64.NO_WRAP))
            .put("data",Base64.encodeToString(cipher.doFinal(row.toString().getBytes(StandardCharsets.UTF_8)),Base64.NO_WRAP));
        FileOutputStream stream=credentialFile.startWrite();
        try { stream.write(encrypted.toString().getBytes(StandardCharsets.UTF_8)); credentialFile.finishWrite(stream); }
        catch(Exception failure){credentialFile.failWrite(stream);throw failure;}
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
    private static String friendly(Exception error,String fallback){return error instanceof NotionError?error.getMessage():fallback;}
}
