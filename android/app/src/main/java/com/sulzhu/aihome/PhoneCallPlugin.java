package com.sulzhu.aihome;

import android.Manifest;
import android.content.Intent;
import android.net.Uri;
import android.media.AudioManager;
import android.provider.Settings;

import androidx.core.content.ContextCompat;

import com.getcapacitor.JSObject;
import com.getcapacitor.PermissionState;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

/** Binding for the active, explicitly started call only. No tokens or model credentials cross this bridge. */
@CapacitorPlugin(name = "QijianPhoneCall", permissions = {
    @Permission(alias = "microphone", strings = {Manifest.permission.RECORD_AUDIO})
})
public class PhoneCallPlugin extends Plugin {
    private String owner;
    private boolean pending;
    @PluginMethod public void start(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            String id = call.getString("id", "");
            if (!id.matches("[a-zA-Z0-9-]{1,80}") || !getActivity().hasWindowFocus() || pending || owner != null) {
                call.reject("请在栖间前台发起一通电话。");
                return;
            }
            pending = true;
            owner = id;
            if (getPermissionState("microphone") == PermissionState.GRANTED) microphone(call);
            else requestPermissionForAlias("microphone", call, "microphone");
        });
    }
    @PermissionCallback private void microphone(PluginCall call) {
        if (call == null) return;
        getActivity().runOnUiThread(() -> {
            String id = call.getString("id", "");
            if (!pending || !id.equals(owner)) { call.reject("通话已取消。"); return; }
            pending = false;
            if (getPermissionState("microphone") != PermissionState.GRANTED) {
                owner = null;
                call.reject("没有麦克风权限，可在安卓设置中开启。");
                return;
            }
            try {
                PhoneCallService.bind(id, this);
                Intent intent = new Intent(getContext(), PhoneCallService.class).putExtra("id", id)
                    .putExtra("name", call.getString("name", "栖间助手"))
                    .putExtra("surface", call.getString("surface", ""))
                    .putExtra("ink", call.getString("ink", ""))
                    .putExtra("line", call.getString("line", ""));
                ContextCompat.startForegroundService(getContext(), intent);
                call.resolve(new JSObject().put("overlay", Settings.canDrawOverlays(getContext())));
            } catch (RuntimeException error) {
                PhoneCallService.unbind(id);
                owner = null;
                call.reject("安卓未能启动通话。请回到栖间后重试。");
            }
        });
    }
    void event(String id, String type, String value, int turn) {
        if (!id.equals(owner)) return;
        if ("connected".equals(type)) getActivity().setVolumeControlStream(AudioManager.STREAM_VOICE_CALL);
        if ("ended".equals(type) || "error".equals(type)) {
            owner = null;
            getActivity().setVolumeControlStream(AudioManager.USE_DEFAULT_STREAM_TYPE);
        }
        notifyListeners("call", new JSObject().put("id",id).put("type",type).put("value",value).put("turn",turn));
    }
    @PluginMethod public void stop(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            String id = call.getString("id", "");
            if (id.equals(owner)) {
                owner = null; pending = false;
                getActivity().setVolumeControlStream(AudioManager.USE_DEFAULT_STREAM_TYPE);
                PhoneCallService.hangup(id);
            }
            call.resolve();
        });
    }
    @PluginMethod public void command(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            String id = call.getString("id", "");
            PhoneCallService service = PhoneCallService.match(id);
            if (!id.equals(owner) || service == null) { call.reject("通话已结束。"); return; }
            String op = call.getString("op", "");
            switch (op) {
                case "mute": service.mute(Boolean.TRUE.equals(call.getBoolean("enabled"))); break;
                case "speaker":
                    if (!service.route(Boolean.TRUE.equals(call.getBoolean("enabled")))) {
                        call.reject("当前设备无法切换音频输出。"); return;
                    }
                    break;
                case "finish": service.finishTurn(); break;
                case "next": service.next(call.getInt("turn", -1)); break;
                case "interrupt": service.interrupt(call.getInt("turn",-1)); break;
                case "play": service.play(call.getString("data",""), call.getInt("turn",-1), Boolean.TRUE.equals(call.getBoolean("stream"))); break;
                case "avatar": service.avatar(call.getString("data","")); break;
                default: call.reject("无效的通话操作。"); return;
            }
            call.resolve();
        });
    }
    @PluginMethod public void overlayStatus(PluginCall call) {
        call.resolve(new JSObject().put("enabled", Settings.canDrawOverlays(getContext())));
    }
    @PluginMethod public void overlaySettings(PluginCall call) {
        getActivity().runOnUiThread(() -> {
            boolean enabled = Settings.canDrawOverlays(getContext());
            if (!enabled) {
                try {
                    getActivity().startActivity(new Intent(Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                        Uri.parse("package:" + getContext().getPackageName())));
                } catch (RuntimeException e) { call.reject("请在系统设置中允许栖间显示悬浮窗。"); return; }
            }
            call.resolve(new JSObject().put("enabled", enabled));
        });
    }
    @Override protected void handleOnDestroy() {
        if (owner != null) PhoneCallService.hangup(owner);
        super.handleOnDestroy();
    }
}
