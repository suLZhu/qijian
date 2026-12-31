package com.sulzhu.aihome;

import android.graphics.BitmapFactory;
import android.graphics.ImageDecoder;
import android.graphics.drawable.Animatable;
import android.graphics.drawable.Drawable;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.util.Base64;
import android.util.LruCache;
import android.widget.ImageView;
import android.widget.TextView;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.URL;
import java.nio.ByteBuffer;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import javax.net.ssl.HttpsURLConnection;

/** Small images only, loaded independently of the chat UI thread. */
final class MiniChatStickers {
    private static final int MAX_BYTES = 768 * 1024;
    private static final ThreadPoolExecutor worker = new ThreadPoolExecutor(2, 2,
        15, TimeUnit.SECONDS, new ArrayBlockingQueue<>(12), new ThreadPoolExecutor.DiscardPolicy());
    static { worker.allowCoreThreadTimeOut(true); }
    private final Handler main = new Handler(Looper.getMainLooper());
    private final LruCache<String, byte[]> cache = new LruCache<String, byte[]>(2 * 1024 * 1024) {
        @Override protected int sizeOf(String key, byte[] value) { return value.length + key.length()*2; }
    };

    void load(String source, int maxSide, ImageView image, TextView fallback) {
        if (source.isEmpty() || source.length() > 180_000) return;
        loadBounded(source,maxSide,image,fallback);
    }

    // Avatars use the profile's existing local raster budget; no remote fetch.
    void loadAvatar(String source, int maxSide, ImageView image, android.view.View fallback) {
        if (source.length()>400*1024 || !source.startsWith("data:image/")) return;
        loadBounded(source,maxSide,image,fallback);
    }

    private void loadBounded(String source, int maxSide, ImageView image, android.view.View fallback) {
        worker.execute(() -> {
            if (!image.isAttachedToWindow()) return;
            try {
                byte[] bytes = cache.get(source);
                if (bytes == null) {
                    bytes = read(source);
                    if (bytes == null) return;
                    cache.put(source, bytes);
                }
                Drawable drawable = decode(bytes, maxSide, image);
                if (drawable == null) return;
                main.post(() -> {
                    if (!image.isAttachedToWindow()) return;
                    image.setImageDrawable(drawable);
                    fallback.setVisibility(android.view.View.GONE);
                    if (drawable instanceof Animatable) {
                        Animatable animation=(Animatable)drawable;
                        image.addOnAttachStateChangeListener(new android.view.View.OnAttachStateChangeListener() {
                            @Override public void onViewAttachedToWindow(android.view.View v) { animation.start(); }
                            @Override public void onViewDetachedFromWindow(android.view.View v) { animation.stop(); }
                        });
                        animation.start();
                    }
                });
            } catch (Exception ignored) { /* Keep the placeholder when the image is unavailable. */ }
        });
    }

    private static byte[] read(String source) throws Exception {
        if (source.startsWith("data:image/")) {
            int comma=source.indexOf(',');
            if (comma<0 || !source.substring(0,comma).matches("data:image/(png|jpeg|webp|gif);base64")) return null;
            return Base64.decode(source.substring(comma+1),Base64.NO_WRAP);
        }
        if (!source.startsWith("https://") || source.length()>8192) return null;
        URL url=new URL(source);
        if (url.getUserInfo()!=null || url.getHost().isEmpty()) return null;
        HttpsURLConnection request=(HttpsURLConnection)url.openConnection();
        request.setInstanceFollowRedirects(false);
        request.setConnectTimeout(3200);
        request.setReadTimeout(3200);
        request.setRequestProperty("Accept","image/*");
        try {
            if (request.getResponseCode()!=200 || request.getContentLength()>MAX_BYTES) return null;
            try (InputStream input=request.getInputStream(); ByteArrayOutputStream output=new ByteArrayOutputStream()) {
                byte[] chunk=new byte[8192];
                int count;
                long start=android.os.SystemClock.elapsedRealtime();
                while ((count=input.read(chunk))!=-1) {
                    if (output.size()+count>MAX_BYTES || android.os.SystemClock.elapsedRealtime()-start>4500) return null;
                    output.write(chunk,0,count);
                }
                return output.toByteArray();
            }
        } finally { request.disconnect(); }
    }

    private static Drawable decode(byte[] bytes, int limit, ImageView image) throws Exception {
        if (Build.VERSION.SDK_INT>=28) {
            return ImageDecoder.decodeDrawable(ImageDecoder.createSource(ByteBuffer.wrap(bytes)),(decoder,info,source)->{
                int w=info.getSize().getWidth(), h=info.getSize().getHeight();
                if (w<1||h<1||w>4096||h>4096) throw new IllegalArgumentException("Unsupported sticker size");
                float ratio=Math.min(1f,(float)limit/Math.max(w,h));
                decoder.setTargetSize(Math.max(1,Math.round(w*ratio)),Math.max(1,Math.round(h*ratio)));
            });
        }
        BitmapFactory.Options options=new BitmapFactory.Options();
        options.inJustDecodeBounds=true;
        BitmapFactory.decodeByteArray(bytes,0,bytes.length,options);
        if (options.outWidth<1||options.outHeight<1||options.outWidth>4096||options.outHeight>4096) return null;
        options.inSampleSize=1;
        while(Math.max(options.outWidth,options.outHeight)/options.inSampleSize>limit*2) options.inSampleSize*=2;
        options.inJustDecodeBounds=false;
        android.graphics.Bitmap bitmap=BitmapFactory.decodeByteArray(bytes,0,bytes.length,options);
        return bitmap==null?null:new android.graphics.drawable.BitmapDrawable(image.getResources(),bitmap);
    }
}
