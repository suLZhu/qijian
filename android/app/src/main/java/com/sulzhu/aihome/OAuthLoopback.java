package com.sulzhu.aihome;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.Locale;

/** Single-purpose HTTP redirect receiver; it never listens on interfaces outside this device. */
final class OAuthLoopback implements AutoCloseable {
    interface Callback { boolean accept(String redirect); }

    private final List<ServerSocket> sockets = new ArrayList<>();
    private final String host;
    private final Callback callback;

    OAuthLoopback(int port, Callback callback) throws IOException {
        this.host = "localhost:" + port;
        this.callback = callback;
        IOException last = null;
        for (String address : new String[]{"127.0.0.1", "::1"}) {
            ServerSocket server = new ServerSocket();
            try {
                server.setReuseAddress(true);
                server.bind(new InetSocketAddress(InetAddress.getByName(address), port), 4);
                sockets.add(server);
            } catch (IOException failure) {
                last = failure;
                server.close();
            }
        }
        if (sockets.isEmpty()) throw new IOException("Loopback unavailable", last);
        for (ServerSocket server : sockets) {
            Thread worker = new Thread(() -> serve(server), "oauth-loopback");
            worker.setDaemon(true);
            worker.start();
        }
    }

    private void serve(ServerSocket server) {
        while (!server.isClosed()) try (Socket socket = server.accept()) {
            socket.setSoTimeout(2000);
            if (!socket.getInetAddress().isLoopbackAddress()) continue;
            BufferedInputStream in = new BufferedInputStream(socket.getInputStream());
            String line = line(in);
            if (line == null) continue;
            String[] request = line.split(" ", -1);
            String headerHost = "";
            boolean ended = false;
            for (int n = 0; n < 32; n++) {
                String header = line(in);
                if (header == null) break;
                if (header.isEmpty()) { ended = true; break; }
                if (header.toLowerCase(Locale.ROOT).startsWith("host:")) {
                    if (!headerHost.isEmpty()) break;
                    headerHost = header.substring(5).trim();
                }
            }
            boolean accepted = ended && host.equalsIgnoreCase(headerHost) && request.length == 3
                && "GET".equals(request[0]) && ("HTTP/1.0".equals(request[2]) || "HTTP/1.1".equals(request[2]))
                && request[1].startsWith("/auth/callback?")
                && callback.accept("http://" + host + request[1]);
            String text = accepted
                ? "栖间已收到授权回调。<a href='qijian://subscription-return'>返回栖间</a>查看结果。"
                : "未收到有效的栖间授权回调。";
            byte[] body = ("<!doctype html><meta charset=utf-8><meta name=viewport content='width=device-width'><title>栖间</title><p>" + text + "</p>").getBytes(StandardCharsets.UTF_8);
            String response = (accepted ? "HTTP/1.1 200 OK" : "HTTP/1.1 400 Bad Request")
                + "\r\nContent-Type: text/html; charset=utf-8\r\nConnection: close\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\n"
                + "Content-Security-Policy: default-src 'none'; frame-ancestors 'none'\r\nContent-Length: " + body.length + "\r\n\r\n";
            socket.getOutputStream().write(response.getBytes(StandardCharsets.US_ASCII));
            socket.getOutputStream().write(body);
        } catch (IOException | RuntimeException ignored) {
            // Invalid or closed client. Continue accepting until the attempt expires.
        }
    }

    private static String line(BufferedInputStream in) throws IOException {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        for (int i = 0; i < 8192; i++) {
            int b = in.read();
            if (b < 0) return null;
            if (b == '\n') return bytes.toString("US-ASCII");
            if (b != '\r') bytes.write(b);
        }
        throw new IOException("HTTP line too long");
    }

    @Override public void close() {
        for (ServerSocket server : sockets) try { server.close(); } catch (IOException ignored) {}
    }
}
