package com.sulzhu.aihome;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.os.Build;
import android.net.Uri;
import android.provider.Settings;
import android.util.Base64;
import android.util.Log;

import androidx.core.app.NotificationCompat;
import androidx.core.app.NotificationManagerCompat;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * 系统通知：动态渠道（按 assistantId 扩展）、助手头像、正文展开、点击带会话参数。
 * 锁屏可见性显式设为 PRIVATE —— 由系统 / 用户自己的锁屏隐私设置决定显示多少内容，
 * 绝不用 VISIBILITY_PUBLIC 绕过隐私策略。
 */
final class SystemNotifier {
    static final String SYSTEM_CHANNEL_ID = "aihome.system";
    static final String SYSTEM_CHANNEL_NAME = "工作流 / 系统消息";
    // 到点提醒用独立的高重要性渠道：只有新建渠道才能拿到 IMPORTANCE_HIGH，
    // 旧渠道创建后系统不允许再调高。
    static final String REMINDER_CHANNEL_ID = "aihome.reminder";
    static final String REMINDER_CHANNEL_NAME = "到点提醒";
    static final String GENERATION_CHANNEL_ID = "aihome.generation";
    static final String EXTRA_PAYLOAD = "aihome.notification.payload";
    static final String EXTRA_FROM_NOTIFICATION = "aihome.notification.open";

    private SystemNotifier() { }

    static boolean notificationsEnabled(Context c) {
        try { return NotificationManagerCompat.from(c).areNotificationsEnabled(); }
        catch (Exception e) { return false; }
    }

    /** 锁屏通知是否可用：通知总开关 + 系统锁屏显示开关 + 渠道未被设为隐藏/静默。 */
    static boolean lockScreenAvailable(Context c) {
        if (!notificationsEnabled(c)) return false;
        try {
            if (Settings.Secure.getInt(c.getContentResolver(), "lock_screen_show_notifications", 1) == 0) return false;
        } catch (Exception ignored) { }
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) {
                NotificationChannel ch = nm.getNotificationChannel(SYSTEM_CHANNEL_ID);
                if (ch != null && (ch.getImportance() == NotificationManager.IMPORTANCE_NONE
                    || ch.getLockscreenVisibility() == Notification.VISIBILITY_SECRET)) return false;
            }
        }
        return true;
    }

    /** 只创建 / 更名渠道，不覆盖用户已改过的声音、震动与重要程度。 */
    static void ensureChannels(Context c, JSONArray channels) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        ensureOne(nm, SYSTEM_CHANNEL_ID, SYSTEM_CHANNEL_NAME);
        ensureOne(nm, REMINDER_CHANNEL_ID, REMINDER_CHANNEL_NAME);
        if (channels == null) return;
        for (int i = 0; i < channels.length(); i++) {
            JSONObject ch = channels.optJSONObject(i);
            if (ch == null) continue;
            String id = ch.optString("channelId", "");
            // 白名单：只接受本 App 前缀，避免网页侧任意创建系统渠道。
            if (!id.startsWith("aihome.") || id.length() > 80) continue;
            String name = ch.optString("channelName", "");
            ensureOne(nm, id, name.isEmpty() ? "助手消息" : name);
        }
    }

    private static void ensureOne(NotificationManager nm, String id, String name) {
        NotificationChannel existing = nm.getNotificationChannel(id);
        if (existing != null) {
            if (name.equals(String.valueOf(existing.getName()))) return;
            existing.setName(name);
            nm.createNotificationChannel(existing);
            return;
        }
        boolean reminder = REMINDER_CHANNEL_ID.equals(id);
        NotificationChannel channel = new NotificationChannel(id, name,
            reminder ? NotificationManager.IMPORTANCE_HIGH : NotificationManager.IMPORTANCE_DEFAULT);
        channel.enableVibration(true);
        if (reminder) channel.setVibrationPattern(new long[]{0, 250, 150, 250});
        channel.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);
        channel.setDescription(reminder ? "定时任务到点提醒（横幅与锁屏弹层）" : "主动消息与定时任务");
        nm.createNotificationChannel(channel);
    }

    static void ensureGenerationChannel(Context c) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null || nm.getNotificationChannel(GENERATION_CHANNEL_ID) != null) return;
        NotificationChannel channel = new NotificationChannel(
            GENERATION_CHANNEL_ID, "正在回复", NotificationManager.IMPORTANCE_LOW);
        channel.setDescription("助手在后台继续生成回复");
        channel.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);
        channel.setSound(null, null);
        channel.enableVibration(false);
        nm.createNotificationChannel(channel);
    }

    /**
     * 声音/震动开关变体渠道（P1 死开关修复）：Android 8+ 声音与震动
     * 由渠道决定，单条通知改不了，所以按开关组合走不同渠道：
     * 默认（有声+震动）/ .novib（有声不震）/ .nosound（无声震动）/
     * .quiet（静默）。变体只在第一次用到时建，名字带后缀，他在系统
     * 通知设置里能认出来；建好后他在系统里改的仍以系统为准，
     * App 不覆盖（与 ensureOne 同口径）。
     */
    private static String ensureVariantChannel(Context c, String baseId, String baseName,
                                               boolean sound, boolean vibration) {
        String variant = sound && vibration ? "" : sound ? ".novib" : vibration ? ".nosound" : ".quiet";
        if (variant.isEmpty() || Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            ensureSingle(c, baseId);
            return baseId;
        }
        String id = baseId + variant;
        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return baseId;
        if (nm.getNotificationChannel(id) != null) return id;
        boolean reminder = REMINDER_CHANNEL_ID.equals(baseId);
        String label = ".novib".equals(variant) ? "（不震动）" : ".nosound".equals(variant) ? "（无声）" : "（静默）";
        NotificationChannel channel = new NotificationChannel(id,
            (baseName == null || baseName.isEmpty() ? "助手消息" : baseName) + label,
            reminder ? NotificationManager.IMPORTANCE_HIGH : NotificationManager.IMPORTANCE_DEFAULT);
        channel.enableVibration(vibration);
        if (reminder && vibration) channel.setVibrationPattern(new long[]{0, 250, 150, 250});
        if (!sound) channel.setSound(null, null);
        channel.setLockscreenVisibility(Notification.VISIBILITY_PRIVATE);
        channel.setDescription(reminder ? "定时任务到点提醒（横幅与锁屏弹层）" : "主动消息与定时任务");
        nm.createNotificationChannel(channel);
        return id;
    }

    private static void ensureSingle(Context c, String channelId) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return;
        NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        if (nm.getNotificationChannel(channelId) == null) {
            JSONObject stub = new JSONObject();
            try { stub.put("channelId", channelId).put("channelName", "助手消息"); } catch (Exception ignored) { }
            JSONArray arr = new JSONArray();
            arr.put(stub);
            ensureChannels(c, arr);
        }
    }

    /** Only remove message notifications for the conversation being viewed; never cancel the generation FGS. */
    static void clearConversation(Context c, String assistantId, String conversationId) {
        if (assistantId == null || assistantId.isEmpty()) return;
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.M) return;
        try {
            NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;
            String group = "aihome.chat." + assistantId + "." + (conversationId == null ? "" : conversationId);
            for (android.service.notification.StatusBarNotification item : nm.getActiveNotifications()) {
                if (item.getNotification() != null && group.equals(item.getNotification().getGroup())) nm.cancel(item.getTag(), item.getId());
            }
        } catch (Exception ignored) { }
    }

    static int notificationId(String key) {
        int id = key.hashCode() & 0x7fffffff;
        return id == 0 ? 1 : id;
    }

    private static Bitmap largeIcon(String avatar) {
        if (avatar == null || !avatar.startsWith("data:image/")) return null;
        int comma = avatar.indexOf(',');
        if (comma < 0 || avatar.length() > 400000) return null;
        try {
            byte[] bytes = Base64.decode(avatar.substring(comma + 1), Base64.DEFAULT);
            Bitmap bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.length);
            if (bitmap == null) return null;
            int size = 192;
            if (bitmap.getWidth() <= size && bitmap.getHeight() <= size) return bitmap;
            return Bitmap.createScaledBitmap(bitmap, size, size, true);
        } catch (Exception e) { return null; }
    }

    /**
     * 发一条系统通知。返回 false = 未授权 / 无效 / 已投递过，调用方不得把它当作成功。
     * test=true 只用于设置页「测试通知」：不进去重集合、可反复测试。
     */
    static synchronized boolean post(Context c, JSONObject payload) {
        if (payload == null) return false;
        final String key = payload.optString("key", "");
        if (key.isEmpty()) return false;
        if (!notificationsEnabled(c)) return false;
        final boolean test = payload.optBoolean("test", false);
        if (!test && SystemStore.wasDelivered(c, key)) return false;

        String baseChannelId = payload.optString("channelId", "");
        if (!baseChannelId.startsWith("aihome.")) baseChannelId = SYSTEM_CHANNEL_ID;
        // 声音/震动开关：新 payload 带 sound/vibration 两个独立开关，
        // 按组合走渠道变体；旧 payload 只有 silent，按旧口径（静默=
        // 无声无震）兼容。变体后缀由原生按两个开关算（JS 侧
        // notificationChannelVariant 同口径镜像），网页侧不能
        // 自带任意渠道 id 绕过开关。
        final boolean hasSwitches = payload.has("sound") || payload.has("vibration");
        final boolean sound = hasSwitches ? payload.optBoolean("sound", true)
            : !payload.optBoolean("silent", false);
        final boolean vibration = hasSwitches ? payload.optBoolean("vibration", true)
            : !payload.optBoolean("silent", false);
        String channelId = ensureVariantChannel(c, baseChannelId,
            payload.optString("channelName", ""), sound, vibration);

        String title = payload.optString("title", "");
        String body = payload.optString("body", "");
        String summary = payload.optString("summary", "");
        if (summary.isEmpty()) summary = body.length() > 110 ? body.substring(0, 110) + "…" : body;
        if (title.isEmpty()) title = "栖间";
        long at = payload.optLong("at", System.currentTimeMillis());

        String assistantId = payload.optString("assistantId", "");
        // Notification tag is stable per assistant; the event key above still
        // deduplicates each delivery. Distinct assistant IDs cannot hash-collide.
        String kind = payload.optString("kind", "");
        String displayTag = SystemNotificationSlot.automationTag(assistantId, kind,
                payload.optBoolean("replaceAssistantAutomation", false),
                payload.optBoolean("replaceAssistantWorkflow", false), test);
        boolean replaceAutomation = displayTag != null;
        String displayKey = replaceAutomation ? displayTag : key;
        int displayId = notificationId(displayKey);
        Uri identity = new Uri.Builder().scheme("aihome-notification").authority("display").appendPath(displayKey).build();
        Intent click = new Intent(c, MainActivity.class);
        click.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        click.setData(identity.buildUpon().appendPath("open").build());
        click.putExtra(EXTRA_FROM_NOTIFICATION, true);
        click.putExtra(EXTRA_PAYLOAD, payload.toString());
        int flags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) flags |= PendingIntent.FLAG_IMMUTABLE;
        PendingIntent content = PendingIntent.getActivity(c, displayId, click, flags);

        final boolean reminder = REMINDER_CHANNEL_ID.equals(baseChannelId);
        NotificationCompat.Builder b = new NotificationCompat.Builder(c, channelId)
            .setSmallIcon(ThemeNotificationIcons.small(c))
            .setContentTitle(title)
            .setContentText(summary)
            .setStyle(new NotificationCompat.BigTextStyle()
                .bigText(body)
                .setBigContentTitle(title)
                .setSummaryText("主动消息"))
            .setContentIntent(content)
            .setAutoCancel(true)
            .setWhen(at)
            .setShowWhen(true)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .setPriority(reminder ? NotificationCompat.PRIORITY_HIGH : NotificationCompat.PRIORITY_DEFAULT)
            .setCategory(reminder ? NotificationCompat.CATEGORY_ALARM : NotificationCompat.CATEGORY_MESSAGE)
            .setOnlyAlertOnce(!replaceAutomation);

        // 助手消息通知带「浮窗回复」：点通知按钮直接弹一个小浮动输入窗。
        String conversationId = payload.optString("conversationId", "");
        if (!assistantId.isEmpty()) b.setGroup("aihome.chat." + assistantId + "." + conversationId);
        // 两者都关才整条静默；只关声音时震动照常（渠道变体已处理，
        // 这里 setSilent 会把震动一起杀掉，不能用）。
        if (!sound && !vibration) b.setSilent(true);
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) {
            // 旧系统无渠道：单条通知直接带声音/震动配置。
            b.setVibrate(vibration ? new long[]{0, 250, 150, 250} : null);
            if (!sound) b.setSound(null);
        }
        if (!assistantId.isEmpty() && baseChannelId.startsWith("aihome.msg.")) {
            Intent reply = new Intent(c, QuickReplyActivity.class);
            reply.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            reply.setData(identity.buildUpon().appendPath("reply").build());
            reply.putExtra("assistantId", assistantId);
            reply.putExtra("conversationId", conversationId);
            reply.putExtra("assistantName", payload.optString("label", title));
            PendingIntent replyPending = PendingIntent.getActivity(c, displayId + 31, reply, flags);
            b.addAction(new NotificationCompat.Action.Builder(
                R.drawable.ic_stat_aihome, "浮窗回复", replyPending)
                .build());
        }
        if (reminder) {
            // 锁屏 / 息屏：fullScreenIntent 拉起提醒弹层；系统没授权时会退化成高优先级横幅。
            boolean canFullScreen = true;
            if (Build.VERSION.SDK_INT >= 34) {
                try {
                    NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
                    canFullScreen = nm == null || nm.canUseFullScreenIntent();
                } catch (Exception ignored) { canFullScreen = false; }
            }
            if (canFullScreen) {
                Intent full = new Intent(c, ReminderActivity.class);
                full.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
                full.putExtra(EXTRA_PAYLOAD, payload.toString());
                PendingIntent fullScreen = PendingIntent.getActivity(c, displayId + 17, full, flags);
                b.setFullScreenIntent(fullScreen, true);
            } else {
                Log.i("AiHome:gen", "full_screen_intent_unavailable key=" + key);
            }
        }
        Bitmap icon = largeIcon(payload.optString("avatar", ""));
        if (icon == null && !assistantId.isEmpty()) icon = ThemeNotificationIcons.accentBadge(c);
        if (icon != null) b.setLargeIcon(icon);
        // 助手名作为标题时，用 LargeIcon 头像；非助手消息（定时任务）不强行塞头像。
        Notification n = b.build();
        try {
            NotificationManagerCompat manager = NotificationManagerCompat.from(c);
            if (replaceAutomation) {
                manager.notify(displayTag, displayId, n);
            } else manager.notify(displayId, n);
            if (!test) SystemStore.addDelivered(c, key);
            // 真机证据：通知实际投递。adb logcat -s AiHome:gen 可见。
            Log.i("AiHome:gen", "notification_posted key=" + key + " channel=" + channelId);
            return true;
        } catch (SecurityException e) {
            return false;
        } catch (Exception e) {
            return false;
        }
    }
}
