package com.sulzhu.aihome;

import android.content.ContentResolver;
import android.content.ContentUris;
import android.content.ContentValues;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Environment;
import android.provider.MediaStore;
import androidx.webkit.WebViewFeature;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.util.Locale;
import java.util.UUID;

@CapacitorPlugin(name = "QijianPhoneFiles")
public class PhoneFilesPlugin extends Plugin {
    private static final String ROOT_LABEL = "下载/栖间/助手文件/";
    private static final String ROOT_PATH = Environment.DIRECTORY_DOWNLOADS + "/栖间/助手文件/";
    private static final Object STORE_LOCK = new Object();

    private boolean supported() {
        return Build.VERSION.SDK_INT >= 29
            && WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER)
            && !getBridge().getConfig().isUsingLegacyBridge();
    }

    @PluginMethod
    public void run(PluginCall call) {
        execute(() -> {
            try {
                if (!supported()) throw new IOException("此功能需要 Android 10 或以上版本及新版 Android System WebView");
                synchronized (STORE_LOCK) { call.resolve(operation(call)); }
            } catch (Exception e) {
                call.reject(e instanceof IOException || e instanceof IllegalArgumentException
                    ? (e.getMessage() == null ? "栖间文件操作失败" : e.getMessage()) : "栖间文件操作失败");
            }
        });
    }

    private JSObject operation(PluginCall call) throws Exception {
        String folder = PhoneTextFiles.folder(call.getString("assistant"));
        String path = ROOT_PATH + folder + "/";
        String label = ROOT_LABEL + folder + "/";
        String op = call.getString("operation","");
        if ("list".equals(op)) return list(path,label);
        String name = PhoneTextFiles.fileName(call.getString("name"));
        JSObject result = new JSObject().put("name",name).put("path",label + name);
        Uri existing = find(path,name);

        switch (op) {
            case "read": {
                if (existing == null) throw new IOException("没有找到此助手的文件");
                String text = read(existing);
                int start = Math.max(0,Math.min(text.length(),call.getInt("offset",0)));
                if (start > 0 && start < text.length() && Character.isLowSurrogate(text.charAt(start))) start--;
                int end = Math.min(text.length(),start+PhoneTextFiles.READ_CHARS);
                if (end < text.length() && end > start && Character.isLowSurrogate(text.charAt(end))) end--;
                return result.put("text",text.substring(start,end)).put("offset",start)
                    .put("nextOffset",end).put("hasMore",end<text.length());
            }
            case "create": {
                if (existing != null) throw new IOException("同名文件已存在；请换文件名或使用修改工具");
                write(path,name,PhoneTextFiles.textBytes(call.getString("content")),null,null);
                return result.put("created",true);
            }
            case "replace": {
                if (existing == null) throw new IOException("原文件不存在，不会自动新建");
                String text = read(existing);
                byte[] content = PhoneTextFiles.replace(text,call.getString("oldText"),call.getString("newText"));
                write(path,name,content,existing,text);
                return result.put("updated",true);
            }
            default: throw new IllegalArgumentException("未知的栖间文件操作");
        }
    }

    private ContentResolver resolver() { return getContext().getContentResolver(); }
    private Uri downloads() { return MediaStore.Downloads.EXTERNAL_CONTENT_URI; }
    private String scope() {
        return MediaStore.MediaColumns.RELATIVE_PATH + "=? AND " + MediaStore.MediaColumns.OWNER_PACKAGE_NAME + "=? AND " + MediaStore.MediaColumns.IS_PENDING + "=0";
    }
    private Uri find(String path,String name) {
        String pick = scope() + " AND " + MediaStore.MediaColumns.DISPLAY_NAME + "=?";
        try (Cursor cursor = resolver().query(downloads(),new String[]{MediaStore.MediaColumns._ID},pick,
            new String[]{path,getContext().getPackageName(),name},null)) {
            return cursor!=null && cursor.moveToFirst() ? ContentUris.withAppendedId(downloads(),cursor.getLong(0)) : null;
        }
    }
    private JSObject list(String path,String label) {
        JSArray names = new JSArray();
        boolean more = false;
        try (Cursor cursor = resolver().query(downloads(),new String[]{MediaStore.MediaColumns.DISPLAY_NAME},scope(),
            new String[]{path,getContext().getPackageName()},MediaStore.MediaColumns.DATE_MODIFIED + " DESC")) {
            while (cursor != null && cursor.moveToNext()) {
                String name = cursor.getString(0);
                try { PhoneTextFiles.fileName(name); } catch (IllegalArgumentException invalid) { continue; }
                if (names.length() >= 60) { more=true; break; }
                names.put(name);
            }
        }
        return new JSObject().put("folder",label).put("files",names).put("hasMore",more);
    }

    private String read(Uri source) throws IOException {
        try (InputStream in = resolver().openInputStream(source)) {
            if (in == null) throw new IOException("无法读取文件");
            ByteArrayOutputStream out = new ByteArrayOutputStream();
            byte[] buffer = new byte[4096];
            for (int length; (length=in.read(buffer))!=-1;) {
                if (out.size()+length>PhoneTextFiles.MAX_BYTES) throw new IOException("文件超过 64 KiB");
                out.write(buffer,0,length);
            }
            String text=StandardCharsets.UTF_8.newDecoder().decode(ByteBuffer.wrap(out.toByteArray())).toString();
            PhoneTextFiles.textBytes(text);
            return text;
        }
    }

    private String displayName(Uri uri) throws IOException {
        try (Cursor c = resolver().query(uri,new String[]{MediaStore.MediaColumns.DISPLAY_NAME},null,null,null)) {
            if (c == null || !c.moveToFirst()) throw new IOException("无法验证文件名");
            return c.getString(0);
        }
    }

    private void rename(Uri uri,String name,boolean publish) throws IOException {
        ContentValues values = new ContentValues();
        values.put(MediaStore.MediaColumns.DISPLAY_NAME,name);
        if (publish) values.put(MediaStore.MediaColumns.IS_PENDING,0);
        if (resolver().update(uri,values,null,null)!=1 || !name.equals(displayName(uri))) {
            throw new IOException("同名文件已被占用，未覆盖任何其他文件");
        }
    }

    private static String mime(String name) {
        String lower=name.toLowerCase(Locale.ROOT);
        if (lower.endsWith(".json"))return "application/json";
        if (lower.endsWith(".csv"))return "text/csv";
        if (lower.endsWith(".md"))return "text/markdown";
        return "text/plain";
    }

    // Fill a pending object fully before publishing. The old file is retained
    // as a recovery copy until the replacement has the exact requested name.
    private void write(String path,String name,byte[] bytes,Uri old,String expected) throws IOException {
        String suffix=UUID.randomUUID().toString()+name.substring(name.lastIndexOf('.'));
        ContentValues meta = new ContentValues();
        meta.put(MediaStore.MediaColumns.DISPLAY_NAME,"_qijian_staging_"+suffix);
        meta.put(MediaStore.MediaColumns.MIME_TYPE,mime(name));
        meta.put(MediaStore.MediaColumns.RELATIVE_PATH,path);
        meta.put(MediaStore.MediaColumns.IS_PENDING,1);
        Uri stage=resolver().insert(downloads(),meta);
        if (stage==null) throw new IOException("无法在栖间目录新建文件");
        boolean oldMoved=false, committed=false;
        try {
            try (OutputStream out=resolver().openOutputStream(stage,"wt")) {
                if (out==null)throw new IOException("无法写入栖间目录");
                out.write(bytes);
            }
            Uri latest=find(path,name);
            if (old==null ? latest!=null : !old.equals(latest)||!expected.equals(read(old)))
                throw new IOException("文件刚刚发生变化，未覆盖，请重新读取");
            if (old!=null) {
                oldMoved=true;
                rename(old,"_qijian_recovery_"+suffix,false);
            }
            rename(stage,name,true);
            Uri saved=find(path,name);
            if (saved==null || ContentUris.parseId(saved)!=ContentUris.parseId(stage))
                throw new IOException("文件未能放进栖间指定目录");
            committed=true;
        } finally {
            if (committed) {
                if (oldMoved) safeDelete(old);
            } else {
                safeDelete(stage);
                if (oldMoved) {
                    try { if (!name.equals(displayName(old))) rename(old,name,false); }
                    catch (Exception e) { throw new IOException("修改未完成；原内容仍保留为栖间目录中的 _qijian_recovery_ 文件"); }
                }
            }
        }
    }

    private void safeDelete(Uri uri) {
        try { resolver().delete(uri,null,null); } catch (Exception ignored) { }
    }
}
