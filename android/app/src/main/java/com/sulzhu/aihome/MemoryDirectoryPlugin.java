package com.sulzhu.aihome;

import android.app.Activity;
import android.util.Base64;
import android.content.ContentResolver;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.UriPermission;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.provider.DocumentsContract;

import androidx.activity.result.ActivityResult;

import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.DigestInputStream;
import java.util.LinkedHashMap;
import java.util.Map;

@CapacitorPlugin(name = "QijianMemoryDirectory")
public class MemoryDirectoryPlugin extends Plugin {
    private static final String FOLDER = "Qijian_Memory";
    private static final String DIRECTORY = DocumentsContract.Document.MIME_TYPE_DIR;
    private static final int LIMIT = 64 * 1024 * 1024;
    private static final int GRANT = Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION;

    private SharedPreferences preferences() {
        return getContext().getSharedPreferences("qijian.memory.directory", Context.MODE_PRIVATE);
    }

    private ContentResolver resolver() {
        return getContext().getContentResolver();
    }

    private Uri tree() {
        String saved = preferences().getString("tree", "");
        if (saved.isEmpty()) return null;
        Uri tree = Uri.parse(saved);
        for (UriPermission permission : resolver().getPersistedUriPermissions()) {
            if (tree.equals(permission.getUri()) && permission.isReadPermission() && permission.isWritePermission()) return tree;
        }
        return null;
    }

    private Uri selectedRoot(Uri tree) {
        String root = preferences().getString("root", "");
        return DocumentsContract.buildDocumentUriUsingTree(tree, root.isEmpty() ? DocumentsContract.getTreeDocumentId(tree) : root);
    }

    @PluginMethod
    public void status(PluginCall call) {
        execute(() -> {
            Uri tree = tree();
            boolean bound = tree != null;
            if (bound) {
                try { children(tree, selectedRoot(tree)); }
                catch (Exception error) { bound = false; }
            }
            JSObject result = new JSObject().put("bound", bound);
            if (bound) result.put("binding", bindingId(tree, preferences().getString("root", "")))
                .put("path", preferences().getString("path", FOLDER));
            call.resolve(result);
        });
    }

    @PluginMethod
    public void bind(PluginCall call) {
        Intent intent = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE);
        intent.addFlags(GRANT | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION | Intent.FLAG_GRANT_PREFIX_URI_PERMISSION);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            intent.putExtra(DocumentsContract.EXTRA_INITIAL_URI,
                DocumentsContract.buildDocumentUri("com.android.externalstorage.documents", "primary:Documents"));
        }
        startActivityForResult(call, intent, "directoryPicked");
    }

    @ActivityCallback
    private void directoryPicked(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Intent intent = result.getData();
        if (result.getResultCode() != Activity.RESULT_OK || intent == null || intent.getData() == null) {
            call.resolve(new JSObject().put("cancelled", true));
            return;
        }
        execute(() -> {
            Uri chosen = intent.getData();
            Uri prior = tree();
            try {
                if ((intent.getFlags() & GRANT) != GRANT) throw new IOException("目录未授予读写权限");
                resolver().takePersistableUriPermission(chosen, GRANT);
                String id = DocumentsContract.getTreeDocumentId(chosen);
                Uri root = DocumentsContract.buildDocumentUriUsingTree(chosen, id);
                String name = displayName(root);
                if (!FOLDER.equals(name)) root = directory(chosen, root, FOLDER, true);
                children(chosen,root);
                String rootId = DocumentsContract.getDocumentId(root);
                String path = rootId.startsWith("primary:") ? rootId.substring("primary:".length()) : (FOLDER.equals(name) ? name : name + "/" + FOLDER);
                if (!preferences().edit().putString("tree", chosen.toString()).putString("root",rootId).putString("path",path).commit()) throw new IOException("目录绑定未保存");
                if (prior != null && !prior.equals(chosen)) release(prior);
                call.resolve(new JSObject().put("bound",true).put("binding",bindingId(chosen, rootId)).put("path",path));
            } catch (Exception error) {
                if (!chosen.equals(prior)) release(chosen);
                call.reject("无法绑定固定目录，请选择可写的 Documents 或已有 Qijian_Memory 目录");
            }
        });
    }

    private void release(Uri uri) {
        try { resolver().releasePersistableUriPermission(uri, GRANT); } catch (Exception ignored) {}
    }

    private String displayName(Uri document) throws IOException {
        try (Cursor cursor = resolver().query(document, new String[]{DocumentsContract.Document.COLUMN_DISPLAY_NAME}, null, null, null)) {
            if (cursor == null || !cursor.moveToFirst()) throw new IOException("目录不可用");
            return cursor.getString(0);
        }
    }

    private Map<String, Uri> children(Uri tree, Uri parent) throws IOException {
        Uri childUri = DocumentsContract.buildChildDocumentsUriUsingTree(tree, DocumentsContract.getDocumentId(parent));
        Map<String, Uri> entries = new LinkedHashMap<>();
        try (Cursor cursor = resolver().query(childUri, new String[]{DocumentsContract.Document.COLUMN_DOCUMENT_ID, DocumentsContract.Document.COLUMN_DISPLAY_NAME}, null, null, null)) {
            if (cursor == null) throw new IOException("固定目录不可读取");
            while (cursor.moveToNext()) {
                String name = cursor.getString(1);
                if (entries.put(name, DocumentsContract.buildDocumentUriUsingTree(tree,cursor.getString(0))) != null) throw new IOException("目录存在重名条目");
            }
        }
        return entries;
    }

    private Uri directory(Uri tree, Uri parent, String name, boolean create) throws Exception {
        Uri found = children(tree,parent).get(name);
        if (found != null) {
            try (Cursor cursor = resolver().query(found,new String[]{DocumentsContract.Document.COLUMN_MIME_TYPE},null,null,null)) {
                if (cursor == null || !cursor.moveToFirst() || !DIRECTORY.equals(cursor.getString(0))) throw new IOException("存储路径不是目录");
            }
            return found;
        }
        if (!create) return null;
        Uri created = DocumentsContract.createDocument(resolver(),parent,DIRECTORY,name);
        if (created == null || !name.equals(displayName(created))) throw new IOException("无法创建存储子目录");
        return created;
    }

    private String[] location(PluginCall call, boolean file, boolean binary) throws IOException {
        String path = call.getString("path","");
        String[] parts = path.split("/", -1);
        if (parts.length < 1 || parts.length > 3 || !(binary ? parts.length == 3 && parts[0].equals("albums") : parts[0].matches("logs|snapshots|backups"))) throw new IOException("存储路径无效");
        if ((file && parts.length < 2) || (!file && parts.length > 2)) throw new IOException("存储路径无效");
        if (parts.length == 3 && !parts[0].equals("logs") && !binary) throw new IOException("存储路径无效");
        for (int i = 1; i < parts.length; i++) {
            boolean leaf = file && i == parts.length - 1;
            if (binary) {
                if (!parts[i].matches(leaf ? "[a-f0-9-]{36}-[a-f0-9]{64}\\.(jpg|png|webp|gif)" : "assistant-[a-f0-9]{32}"))
                    throw new IOException("相册路径无效");
                continue;
            }
            if (!parts[i].matches(leaf ? "[A-Za-z0-9_-]{1,160}\\.(json|jsonl)" : "[A-Za-z0-9_-]{1,100}")) throw new IOException("文件名无效");
        }
        return parts;
    }

    private String bindingId(Uri tree, String rootId) {
        return tree.getAuthority() + "@" + rootId;
    }

    private Uri verifiedTree(PluginCall call) throws IOException {
        Uri tree = tree();
        if (tree == null || !(bindingId(tree, preferences().getString("root", ""))).equals(call.getString("binding"))) throw new IOException("目录权限已变化，请重新绑定");
        return tree;
    }

    @PluginMethod
    public void list(PluginCall call) {
        execute(() -> {
            try {
                Uri tree = verifiedTree(call);
                Uri parent = selectedRoot(tree);
                for (String part : location(call,false,false)) {
                    parent = directory(tree,parent,part,false);
                    if (parent == null) { call.resolve(new JSObject().put("entries",new JSArray())); return; }
                }
                JSArray entries = new JSArray();
                for (String name : children(tree,parent).keySet()) entries.put(name);
                call.resolve(new JSObject().put("entries",entries));
            } catch (Exception error) { call.reject(error.getMessage()); }
        });
    }

    @PluginMethod
    public void read(PluginCall call) { fileOperation(call,"read"); }
    @PluginMethod
    public void write(PluginCall call) { fileOperation(call,"write"); }
    @PluginMethod
    public void remove(PluginCall call) { fileOperation(call,"remove"); }

    private void fileOperation(PluginCall call, String action) {
        execute(() -> {
            Uri created = null;
            try {
                Uri tree = verifiedTree(call);
                String[] parts = location(call,true,false);
                Uri parent = selectedRoot(tree);
                for (int i=0;i<parts.length-1;i++) {
                    parent = directory(tree,parent,parts[i],action.equals("write"));
                    if (parent == null) { call.resolve(new JSObject().put("missing",true)); return; }
                }
                String name = parts[parts.length-1];
                Uri file = children(tree,parent).get(name);
                if (action.equals("read")) {
                    call.resolve(file == null ? new JSObject().put("missing",true) : new JSObject().put("content",readFile(file)));
                    return;
                }
                if (action.equals("remove")) {
                    if (file != null && !DocumentsContract.deleteDocument(resolver(),file)) throw new IOException("无法轮换旧文件");
                    call.resolve();
                    return;
                }
                String text = call.getString("content","");
                byte[] bytes = text.getBytes(StandardCharsets.UTF_8);
                if (bytes.length > LIMIT) throw new IOException("文件超过固定目录单文件上限");
                if (file != null) {
                    if (!text.equals(readFile(file))) throw new IOException("已存在同名文件且内容不同");
                    call.resolve();
                    return;
                }
                created = DocumentsContract.createDocument(resolver(),parent,"application/octet-stream",name);
                if (created == null || !name.equals(displayName(created))) throw new IOException("文件提供方改变了文件名");
                try (OutputStream stream = resolver().openOutputStream(created,"wt")) {
                    if (stream == null) throw new IOException("文件不可写");
                    stream.write(bytes);
                }
                if (!text.equals(readFile(created))) throw new IOException("文件写入校验失败");
                call.resolve();
            } catch (Exception error) {
                if (created != null) try { DocumentsContract.deleteDocument(resolver(),created); } catch (Exception ignored) {}
                call.reject(error.getMessage());
            }
        });
    }

    @PluginMethod
    public void hasBinary(PluginCall call) { albumOperation(call,"has"); }
    @PluginMethod
    public void readBinary(PluginCall call) { albumOperation(call,"read"); }
    @PluginMethod
    public void writeBinary(PluginCall call) { albumOperation(call,"write"); }

    private static final int PHOTO_LIMIT = 12 * 1024 * 1024;

    private void albumOperation(PluginCall call, String action) {
        execute(() -> {
            Uri created = null;
            try {
                Uri tree = verifiedTree(call);
                String[] path = location(call,true,true);
                Uri root = directory(tree,selectedRoot(tree),path[0],action.equals("write"));
                Uri parent = root == null ? null : directory(tree,root,path[1],action.equals("write"));
                Uri existing = parent == null ? null : children(tree,parent).get(path[2]);
                String expected = path[2].substring(37,101);
                if (action.equals("has")) {
                    if (existing != null && !expected.equals(photoDigest(existing,null))) throw new IOException("相册原件校验失败");
                    call.resolve(new JSObject().put("exists",existing != null));
                    return;
                }
                if (action.equals("read")) {
                    if (existing == null) { call.resolve(new JSObject().put("missing",true)); return; }
                    ByteArrayOutputStream buffer = new ByteArrayOutputStream();
                    if (!expected.equals(photoDigest(existing,buffer))) throw new IOException("相册原件校验失败");
                    call.resolve(new JSObject().put("content",Base64.encodeToString(buffer.toByteArray(),Base64.NO_WRAP)));
                    return;
                }
                if (existing != null) {
                    if (!expected.equals(photoDigest(existing,null))) throw new IOException("相册存在损坏的同名原件");
                    call.resolve();
                    return;
                }
                String text = call.getString("content","");
                if (text.length() > (PHOTO_LIMIT / 3) * 4 || text.isEmpty()) throw new IOException("照片超过大小上限");
                byte[] bytes = Base64.decode(text,Base64.NO_WRAP);
                if (bytes.length > PHOTO_LIMIT || !expected.equals(hex(MessageDigest.getInstance("SHA-256").digest(bytes)))) throw new IOException("相册写入校验失败");
                String extension = path[2].substring(path[2].lastIndexOf('.')+1);
                String mime = "image/" + (extension.equals("jpg") ? "jpeg" : extension);
                created = DocumentsContract.createDocument(resolver(),parent,mime,path[2]);
                if (created == null || !path[2].equals(displayName(created))) throw new IOException("照片提供方修改了文件名");
                try (OutputStream stream = resolver().openOutputStream(created,"wt")) {
                    if (stream == null) throw new IOException("相册目录不可写");
                    stream.write(bytes);
                }
                if (!expected.equals(photoDigest(created,null))) throw new IOException("相册原件回读校验失败");
                call.resolve();
            } catch (Exception error) {
                if (created != null) try { DocumentsContract.deleteDocument(resolver(),created); } catch (Exception ignored) {}
                call.reject(error.getMessage());
            }
        });
    }

    private String photoDigest(Uri uri, ByteArrayOutputStream output) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        InputStream input = resolver().openInputStream(uri);
        if (input == null) throw new IOException("相册原件不可读取");
        try (DigestInputStream stream = new DigestInputStream(input,digest)) {
            byte[] buffer = new byte[8192];
            int count = 0;
            int size;
            while ((size=stream.read(buffer)) != -1) {
                count += size;
                if (count > PHOTO_LIMIT) throw new IOException("照片超过大小上限");
                if (output != null) output.write(buffer,0,size);
            }
            return hex(digest.digest());
        }
    }

    private String hex(byte[] bytes) {
        char[] digits = "0123456789abcdef".toCharArray();
        StringBuilder value = new StringBuilder(bytes.length * 2);
        for (byte item : bytes) value.append(digits[(item & 255) >>> 4]).append(digits[item & 15]);
        return value.toString();
    }

    private String readFile(Uri file) throws IOException {
        try (InputStream stream = resolver().openInputStream(file); ByteArrayOutputStream buffer = new ByteArrayOutputStream()) {
            if (stream == null) throw new IOException("文件不可读取");
            byte[] chunk = new byte[8192];
            int size;
            while ((size = stream.read(chunk)) != -1) {
                if (buffer.size() > LIMIT - size) throw new IOException("文件超过固定目录单文件上限");
                buffer.write(chunk,0,size);
            }
            return new String(buffer.toByteArray(),StandardCharsets.UTF_8);
        }
    }
}
