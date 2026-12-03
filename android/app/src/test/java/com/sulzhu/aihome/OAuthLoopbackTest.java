package com.sulzhu.aihome;

import org.junit.Test;
import java.io.InputStream;
import java.net.InetAddress;
import java.net.Socket;
import java.net.ServerSocket;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.atomic.AtomicInteger;
import static org.junit.Assert.*;

public class OAuthLoopbackTest {
    @Test public void callbackIsLocalExactAndNeverEchoesCode() throws Exception {
        int port;
        try (ServerSocket temporary = new ServerSocket(0, 1, InetAddress.getByName("127.0.0.1"))) {
            port=temporary.getLocalPort();
        }
        String authority="localhost:"+port, accepted="/auth/callback?code=local-test-code&state=right";
        AtomicInteger candidates=new AtomicInteger();
        try (OAuthLoopback receiver=new OAuthLoopback(port,redirect->{
            candidates.incrementAndGet();
            return ("http://"+authority+accepted).equals(redirect);
        })) {
            assertTrue(request(port, "GET", accepted, "wrong.invalid").startsWith("HTTP/1.1 400"));
            assertTrue(request(port, "POST", accepted, authority).startsWith("HTTP/1.1 400"));
            assertTrue(request(port, "GET", "/anything/else?code=bad", authority).startsWith("HTTP/1.1 400"));
            assertTrue(request(port, "GET", accepted.replace("right", "wrong"), authority).startsWith("HTTP/1.1 400"));
            String response=request(port,"GET",accepted,authority);
            assertTrue(response.startsWith("HTTP/1.1 200"));
            assertTrue(response.contains("Cache-Control: no-store"));
            assertTrue(response.contains("Referrer-Policy: no-referrer"));
            assertTrue(response.contains("qijian://subscription-return"));
            assertFalse(response.contains("local-test-code"));
            assertEquals(2,candidates.get());
        }
        try (Socket ignored=new Socket("127.0.0.1",port)) {
            fail("loopback server did not close");
        } catch (java.net.ConnectException expected) {}
    }

    private static String request(int port,String method,String target,String host) throws Exception {
        try (Socket socket=new Socket("127.0.0.1",port)) {
            socket.setSoTimeout(4000);
            socket.getOutputStream().write((method+" "+target+" HTTP/1.1\r\nHost: "+host+"\r\n\r\n").getBytes(StandardCharsets.US_ASCII));
            try (InputStream response=socket.getInputStream()) {
                return new String(response.readAllBytes(),StandardCharsets.UTF_8);
            }
        }
    }
}
