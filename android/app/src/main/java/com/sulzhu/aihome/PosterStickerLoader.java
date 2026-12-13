package com.sulzhu.aihome;

import android.graphics.BitmapFactory;
import android.os.SystemClock;
import android.util.Base64;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.URI;
import javax.net.ssl.HttpsURLConnection;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import org.json.JSONObject;

/** The poster canvas needs actual bytes, including for catalog CDNs that don't allow CORS. */
final class PosterStickerLoader {
    private static final int MAX_BYTES = 2 * 1024 * 1024;
    private static final ThreadPoolExecutor IO = new ThreadPoolExecutor(4, 4, 20, TimeUnit.SECONDS, new ArrayBlockingQueue<>(16));
    static { IO.allowCoreThreadTimeOut(true); }

    private PosterStickerLoader() {}

    static boolean load(MainActivity activity, String id, String value) {
        if (id == null || !id.matches("[a-zA-Z0-9-]{10,80}") || value == null || value.length() > 2048) return false;
        try {
            URI uri = new URI(value);
            if (!allowed(uri)) return false;
            IO.execute(() -> {
                String data = read(uri);
                activity.evalJs("window.dispatchEvent(new CustomEvent('qijian:poster-sticker',{detail:{id:"
                    + JSONObject.quote(id) + ",data:" + JSONObject.quote(data) + "}}))");
            });
            return true;
        } catch (Exception ignored) { return false; }
    }

    private static boolean allowed(URI uri) {
        if (!"https".equals(uri.getScheme()) || uri.getRawUserInfo() != null || uri.getPort() != -1) return false;
        String host = uri.getHost(), path = uri.getRawPath(), query = uri.getRawQuery();
        if (path == null || host == null) return false;
        switch (host) {
            case "pic1.imgdb.cn":
                return query == null && path.matches("/(?:i|item)/[a-zA-Z0-9]+\\.(?:jpg|jpeg|png|gif|webp)");
            case "i.postimg.cc":
                return query == null && path.matches("/[a-zA-Z0-9]+/[a-zA-Z0-9_.%()-]+\\.(?:jpg|jpeg|png|gif|webp)");
            case "mmbiz.qpic.cn":
                return path.matches("/(?:sz_)?mmbiz_(?:jpg|png|gif)/[a-zA-Z0-9]+/(?:0|640)")
                    && (query == null || query.matches("wx_fmt=(?:jpeg|jpg|png|gif|webp)(?:&from=appmsg)?(?:&tp=webp)?(?:&wxfrom=5)?(?:&wx_lazy=1)?"));
            default: return false;
        }
    }

    private static String read(URI uri) {
        HttpsURLConnection conn = null;
        try {
            // Do not follow redirects or forward credentials, cookies, or chat data.
            conn = (HttpsURLConnection) uri.toURL().openConnection();
            conn.setInstanceFollowRedirects(false);
            conn.setUseCaches(false);
            conn.setRequestProperty("Cookie", "");
            conn.setRequestProperty("Accept", "image/webp,image/png,image/jpeg,image/gif");
            conn.setConnectTimeout(3000);
            conn.setReadTimeout(3400);
            long deadline = SystemClock.elapsedRealtime() + 6800;
            if (conn.getResponseCode() != 200 || conn.getContentLength() > MAX_BYTES) return "";
            ByteArrayOutputStream bytes = new ByteArrayOutputStream();
            try (InputStream in = conn.getInputStream()) {
                byte[] chunk = new byte[8192];
                int n;
                while ((n = in.read(chunk)) != -1) {
                    if (bytes.size()+n > MAX_BYTES || SystemClock.elapsedRealtime() > deadline) return "";
                    bytes.write(chunk, 0, n);
                }
            }
            byte[] image = bytes.toByteArray();
            BitmapFactory.Options options = new BitmapFactory.Options();
            options.inJustDecodeBounds = true;
            BitmapFactory.decodeByteArray(image, 0, image.length, options);
            if (options.outWidth < 1 || options.outHeight < 1 || options.outWidth > 4096 || options.outHeight > 4096
                || options.outMimeType == null || !options.outMimeType.matches("image/(?:png|jpeg|gif|webp)")) return "";
            return "data:" + options.outMimeType + ";base64," + Base64.encodeToString(image, Base64.NO_WRAP);
        } catch (Exception ignored) { return ""; }
        finally { if (conn != null) conn.disconnect(); }
    }
}
