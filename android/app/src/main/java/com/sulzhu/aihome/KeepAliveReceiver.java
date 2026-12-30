package com.sulzhu.aihome;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;

/**
 * 开机 / 应用更新替换后按开关恢复保活：两道闸都开才起服务，
 * 关着什么都不做。specialUse 型允许从开机广播启动（dataSync
 * 在 Android 15 起不许，这正是保活不用 dataSync 的原因之一）；
 * 万一被厂商/系统拦下，KeepAliveStore 记明示错误，打开栖间再试，
 * 不假装已恢复。常驻通知被划掉也经这里重挂（闸门还开着才挂）。
 */
public class KeepAliveReceiver extends BroadcastReceiver {
    @Override public void onReceive(Context context, Intent intent) {
        String action = intent == null ? "" : intent.getAction();
        if (Intent.ACTION_BOOT_COMPLETED.equals(action)
                || "android.intent.action.QUICKBOOT_POWERON".equals(action)
                || Intent.ACTION_MY_PACKAGE_REPLACED.equals(action)) {
            KeepAliveStore.apply(context);
        } else if (KeepAliveService.ACTION_REASSERT.equals(action)) {
            KeepAliveService.repostNotification(context);
        }
    }
}
