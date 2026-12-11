package com.sulzhu.qijian.nativeprobe;

import com.sun.net.httpserver.HttpsConfigurator;
import com.sun.net.httpserver.HttpsServer;
import javax.net.ssl.*;
import java.security.KeyStore;
import java.net.InetSocketAddress;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import org.json.JSONObject;

/** JVM smoke against an ephemeral loopback TLS fixture. Never contacts a real provider. */
public class MockHttpsSmoke {
    public static void main(String[] args) throws Exception {
        char[] password="localtestonly".toCharArray();
        KeyStore ks=KeyStore.getInstance("PKCS12");
        try(var in=Files.newInputStream(Path.of(args[0]))){ks.load(in,password);}
        KeyManagerFactory keys=KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm());
        keys.init(ks,password);
        TrustManagerFactory trust=TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm());
        trust.init(ks);
        SSLContext context=SSLContext.getInstance("TLS");
        context.init(keys.getKeyManagers(),trust.getTrustManagers(),null);
        HttpsURLConnection.setDefaultSSLSocketFactory(context.getSocketFactory());
        HttpsServer server=HttpsServer.create(new InetSocketAddress("127.0.0.1",0),0);
        server.setHttpsConfigurator(new HttpsConfigurator(context));
        server.createContext("/v1/chat/completions",ex->{
            try{
                var request=new JSONObject(new String(ex.getRequestBody().readAllBytes(),StandardCharsets.UTF_8));
                boolean valid="POST".equals(ex.getRequestMethod())
                    &&"Bearer fixture".equals(ex.getRequestHeaders().getFirst("Authorization"))
                    &&"native-test".equals(request.getString("model"))
                    &&"测试发送".equals(request.getJSONArray("messages").getJSONObject(0).getString("content"));
                byte[] reply="{\"choices\":[{\"message\":{\"content\":\"收到测试\"}}]}".getBytes(StandardCharsets.UTF_8);
                ex.sendResponseHeaders(valid?200:400,reply.length);ex.getResponseBody().write(reply);
            }catch(Exception e){ex.sendResponseHeaders(500,-1);}finally{ex.close();}
        });
        server.createContext("/redirect/chat/completions",ex->{
            ex.getResponseHeaders().set("Location","/v1/chat/completions");ex.sendResponseHeaders(307,-1);ex.close();
        });
        server.start();
        try{
            String base="https://localhost:"+server.getAddress().getPort();
            String reply=ModelClient.send(ModelClient.endpoint(base+"/v1"),"fixture","native-test",Collections.emptyList(),"测试发送");
            if(!reply.equals("收到测试"))throw new AssertionError("model reply mismatch");
            try{ModelClient.send(ModelClient.endpoint(base+"/redirect"),"fixture","native-test",Collections.emptyList(),"测试发送");throw new AssertionError("redirect accepted");}
            catch(java.io.IOException expected){if(!expected.getMessage().contains("307"))throw expected;}
            System.out.println("PASS: actual HTTPS request/response and redirects blocked using local mock");
        }finally{server.stop(0);}
    }
}
