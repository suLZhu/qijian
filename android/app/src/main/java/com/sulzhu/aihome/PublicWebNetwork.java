package com.sulzhu.aihome;

import java.io.IOException;
import java.net.InetAddress;
import java.net.Proxy;
import java.net.UnknownHostException;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.TimeUnit;
import okhttp3.Call;
import okhttp3.ConnectionPool;
import okhttp3.Dns;
import okhttp3.HttpUrl;
import okhttp3.OkHttpClient;
import okhttp3.Request;
import org.json.JSONObject;

/** Credential-free reader. DNS returns only validated addresses to the actual connector. */
final class PublicWebNetwork {
    private PublicWebNetwork() {}
    private static final OkHttpClient CLIENT = new OkHttpClient.Builder()
        .proxy(Proxy.NO_PROXY).followRedirects(false).followSslRedirects(false)
        .retryOnConnectionFailure(false).connectionPool(new ConnectionPool(0, 1, TimeUnit.SECONDS))
        .connectTimeout(15, TimeUnit.SECONDS).readTimeout(20, TimeUnit.SECONDS)
        .callTimeout(25, TimeUnit.SECONDS)
        .dns(host -> {
            List<InetAddress> addresses = Dns.SYSTEM.lookup(host);
            if (addresses.isEmpty()) throw new UnknownHostException("网页 DNS 无结果");
            for (InetAddress address : addresses) if (!publicAddress(address.getAddress()))
                throw new UnknownHostException("网页 DNS 指向非公网地址");
            return addresses;
        }).build();

    static boolean publicAddress(byte[] ip) {
        if (ip.length == 4) {
            int a=ip[0]&255,b=ip[1]&255,c=ip[2]&255;
            return !(a==0||a==10||a==127||a>=224||a==169&&b==254||
                a==172&&b>=16&&b<=31||a==192&&b==168||a==100&&b>=64&&b<=127||
                a==192&&(b==0||b==88&&c==99)||a==198&&(b==18||b==19||b==51&&c==100)||
                a==203&&b==0&&c==113);
        }
        // Fail closed for non-global IPv6 and embedded/tunnel address families.
        if (ip.length != 16) return false;
        int a=ip[0]&255,b=ip[1]&255,c=ip[2]&255,d=ip[3]&255;
        return (a&0xe0)==0x20 && !(a==0x20&&b==0x02) &&
            !(a==0x20&&b==0x01&&(c<2||c==0x0d&&d==0xb8));
    }

    static Call open(String raw, String headerJson) throws IOException {
        HttpUrl target=HttpUrl.parse(raw);
        if(target==null||!target.username().isEmpty()||!target.password().isEmpty())
            throw new IOException("网页地址无效或包含凭据");
        String host=target.host().toLowerCase(Locale.ROOT).replaceAll("\\.$","");
        if(host.equals("localhost")||host.equals("metadata.google.internal")||
            host.equals("metadata.google")||host.equals("instance-data")||!host.contains(".")&&!host.contains(":"))
            throw new IOException("只允许公开网页");
        for(String suffix:new String[]{".local",".internal",".intranet",".lan",".home",".corp"})
            if(host.endsWith(suffix))throw new IOException("已拦截本地地址");
        // OkHttp bypasses Dns for literal addresses: validate those separately.
        if(host.contains(":")||host.matches("[0-9.]+"))
            if(!publicAddress(InetAddress.getByName(host).getAddress()))throw new IOException("已拦截非公网地址");
        Request.Builder request=new Request.Builder().url(target).get();
        try {
            JSONObject headers=new JSONObject(headerJson);
            for(String name:new String[]{"accept","accept-language","user-agent"})
                if(headers.has(name))request.header(name,headers.getString(name));
        } catch(Exception error) { throw new IOException("网页请求头无效",error); }
        return CLIENT.newCall(request.build());
    }
}
