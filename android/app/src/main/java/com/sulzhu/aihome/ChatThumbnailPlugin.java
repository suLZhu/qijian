package com.sulzhu.aihome;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;

@CapacitorPlugin(name = "QijianChatThumbnails")
public class ChatThumbnailPlugin extends Plugin {
    private ChatThumbnailStore store;

    @Override public void load() {
        store = new ChatThumbnailStore(new File(getContext().getCacheDir(), "chat-thumbnails"));
    }
    @PluginMethod public void read(PluginCall call) {
        execute(() -> {
            try {
                call.resolve(new JSObject().put("image", store.read(call.getString("key"), System.currentTimeMillis())));
            } catch (Exception ignored) { call.resolve(new JSObject()); }
        });
    }
    @PluginMethod public void write(PluginCall call) {
        execute(() -> {
            try {
                store.write(call.getString("key"), call.getString("image"), System.currentTimeMillis());
                call.resolve();
            } catch (Exception ignored) { call.reject("Thumbnail cache unavailable"); }
        });
    }
    @PluginMethod public void prune(PluginCall call) {
        execute(() -> {
            store.prune(System.currentTimeMillis());
            call.resolve();
        });
    }
}
