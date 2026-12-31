package com.sulzhu.aihome;
import java.net.InetAddress;
import org.junit.Test;
import static org.junit.Assert.*;

public class PublicWebNetworkTest {
    @Test public void rejectsPrivateAndSpecialFamilies() throws Exception {
        for(String ip:new String[]{"127.0.0.1","10.0.0.1","172.16.0.1","192.168.1.1","169.254.169.254","100.64.0.1","::1","fc00::1","fe80::1","2002:a00:1::1","::ffff:10.0.0.1","64:ff9b::a00:1"})
            assertFalse(ip,PublicWebNetwork.publicAddress(InetAddress.getByName(ip).getAddress()));
        for(String ip:new String[]{"8.8.8.8","1.1.1.1","2606:4700:4700::1111"})
            assertTrue(ip,PublicWebNetwork.publicAddress(InetAddress.getByName(ip).getAddress()));
    }
    @Test public void blockedLiteralBeforeConnection() throws Exception {
        for(String url:new String[]{"http://127.0.0.1/","http://[::1]/","https://user:pass@example.com/","file:///etc/passwd","http://router.local/"}) {
            try { PublicWebNetwork.open(url,"{}"); fail(url); }
            catch(java.io.IOException expected) { }
        }
    }
}
