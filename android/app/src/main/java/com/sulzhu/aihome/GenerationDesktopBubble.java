package com.sulzhu.aihome;

import android.app.KeyguardManager;
import android.content.Context;
import android.content.Intent;
import android.graphics.PixelFormat;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.PowerManager;
import android.provider.Settings;
import android.view.Gravity;
import android.view.MotionEvent;
import android.view.View;
import android.view.ViewConfiguration;
import android.view.WindowManager;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

/** One small, non-modal window while a user-initiated reply is in flight. */
final class GenerationDesktopBubble {
    private final Context context;
    private final WindowManager windows;
    private LinearLayout bubble;
    private TextView label;
    private ImageView icon;
    private View completedBadge;
    private Intent target;
    private String owner = "", title = "", stageText = "", result = "";
    private boolean complete;
    private LinearLayout panel;
    private TextView panelStage;
    private TextView panelResult;
    private final Runnable onExpanded;
    private int x = -1, y = -1;

    GenerationDesktopBubble(Context context, Runnable onExpanded) {
        this.context = context;
        this.onExpanded = onExpanded;
        windows = context.getSystemService(WindowManager.class);
    }

    private int dp(float size) { return Math.round(size * context.getResources().getDisplayMetrics().density); }
    private boolean canShow() {
        if (Build.VERSION.SDK_INT < 26 || windows == null || !Settings.canDrawOverlays(context)) return false;
        KeyguardManager lock = context.getSystemService(KeyguardManager.class);
        PowerManager power = context.getSystemService(PowerManager.class);
        return (lock == null || !lock.isKeyguardLocked()) && (power == null || power.isInteractive());
    }

    boolean show(String owner, String title, String stage, Intent openConversation) {
        try {
            if (!canShow()) { hide(); return false; }
            if (!this.owner.equals(owner) || complete) closePanel();
            this.owner = owner;
            this.title = title;
            stageText = stage;
            result = "";
            complete = false;
            target = openConversation;
            if (bubble == null) attach();
            if (bubble == null) return false;
            completedBadge.setVisibility(View.INVISIBLE);
            label.setVisibility(View.VISIBLE);
            label.setText(stage);
            icon.setImageResource(ThemeNotificationIcons.desktopBubble(context));
            bubble.setContentDescription("栖间" + stage + "，点击打开回复小窗");
            renderPanel();
            return true;
        } catch (RuntimeException permissionRevokedOrWindowUnavailable) { hide(); return false; }
    }

    boolean complete(String preview) {
        try {
            if (bubble == null || !canShow()) { hide(); return false; }
            complete = true;
            stageText = "回复完成";
            result = GenerationProgress.preview(preview);
            label.setVisibility(View.INVISIBLE);
            completedBadge.setVisibility(View.VISIBLE);
            bubble.setContentDescription("栖间回复完成，点击打开回复小窗");
            renderPanel();
            return true;
        } catch (RuntimeException permissionRevokedOrWindowUnavailable) { hide(); return false; }
    }

    private void attach() {
        LinearLayout card = new LinearLayout(context);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setGravity(Gravity.CENTER);
        card.setPadding(dp(4),dp(4),dp(4),dp(4));
        ImageView mark = new ImageView(context);
        mark.setScaleType(ImageView.ScaleType.FIT_CENTER);
        FrameLayout art = new FrameLayout(context);
        card.addView(art, new LinearLayout.LayoutParams(-1, dp(40)));
        art.addView(mark, new FrameLayout.LayoutParams(dp(40), dp(40), Gravity.CENTER));
        View check = new View(context) {
            final android.graphics.Paint paint = new android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG);
            @Override protected void onDraw(android.graphics.Canvas canvas) {
                float center = getWidth() / 2f;
                paint.setStyle(android.graphics.Paint.Style.FILL);
                paint.setColor(0xffffffff);
                canvas.drawCircle(center, center, center, paint);
                paint.setColor(0xff397663);
                canvas.drawCircle(center, center, center - dp(1.5f), paint);
                paint.setColor(0xffffffff);
                paint.setStrokeWidth(dp(1.5f));
                paint.setStrokeCap(android.graphics.Paint.Cap.ROUND);
                canvas.drawLine(center - dp(4), center, center - dp(1), center + dp(3), paint);
                canvas.drawLine(center - dp(1), center + dp(3), center + dp(4), center - dp(3), paint);
            }
        };
        check.setVisibility(View.INVISIBLE);
        art.addView(check, new FrameLayout.LayoutParams(dp(19), dp(19), Gravity.TOP | Gravity.END));
        TextView status = new TextView(context);
        status.setGravity(Gravity.CENTER);
        status.setTextSize(10);
        status.setTextColor(0xffffffff);
        status.setSingleLine();
        status.setEllipsize(android.text.TextUtils.TruncateAt.END);
        status.setPadding(dp(4),dp(2),dp(4),dp(2));
        GradientDrawable tag = new GradientDrawable();
        tag.setCornerRadius(dp(10));
        tag.setColor(0xcc252429);
        status.setBackground(tag);
        card.addView(status,new LinearLayout.LayoutParams(-1,-2));

        WindowManager.LayoutParams layout = new WindowManager.LayoutParams(dp(68), dp(68),
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL,
            PixelFormat.TRANSLUCENT);
        layout.gravity = Gravity.TOP | Gravity.LEFT;
        int width = context.getResources().getDisplayMetrics().widthPixels;
        int height = context.getResources().getDisplayMetrics().heightPixels;
        layout.x = bounded(x < 0 ? width - dp(78) : x, 0, width - layout.width);
        layout.y = bounded(y < 0 ? dp(188) : y, dp(28), height - layout.height - dp(28));
        card.setOnClickListener(view -> openPanel());
        int slop = ViewConfiguration.get(context).getScaledTouchSlop();
        card.setOnTouchListener(new View.OnTouchListener() {
            float firstX, firstY;
            int offsetX, offsetY;
            boolean dragged;
            @Override public boolean onTouch(View view, MotionEvent event) {
                switch (event.getActionMasked()) {
                    case MotionEvent.ACTION_DOWN:
                        firstX=event.getRawX();firstY=event.getRawY();
                        offsetX=layout.x;offsetY=layout.y;dragged=false;return true;
                    case MotionEvent.ACTION_MOVE:
                        int dx=Math.round(event.getRawX()-firstX),dy=Math.round(event.getRawY()-firstY);
                        if (dragged || Math.abs(dx)+Math.abs(dy)>slop) {
                            dragged=true;
                            layout.x=bounded(offsetX+dx,0,width-layout.width);
                            layout.y=bounded(offsetY+dy,dp(28),height-layout.height-dp(28));
                            x=layout.x;y=layout.y;
                            try { windows.updateViewLayout(view,layout); } catch (RuntimeException e) { hide(); }
                        }
                        return true;
                    case MotionEvent.ACTION_UP: if (!dragged) view.performClick(); return true;
                    case MotionEvent.ACTION_CANCEL: return true;
                    default: return false;
                }
            }
        });

        windows.addView(card,layout);
        bubble=card;
        label=status;
        icon=mark;
        completedBadge=check;
    }

    boolean isExpanded() { return panel != null; }

    private TextView text(String value, int size, int color) {
        TextView view = new TextView(context);
        view.setText(value);
        view.setTextSize(size);
        view.setTextColor(color);
        return view;
    }

    private void openPanel() {
        if (!canShow() || target == null || bubble == null || panel != null) return;
        final int ink = 0xff302823;
        LinearLayout card = new LinearLayout(context);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setPadding(dp(16), dp(14), dp(16), dp(12));
        card.setElevation(dp(6));
        GradientDrawable paper = new GradientDrawable();
        paper.setColor(0xfffaf6ef);
        paper.setCornerRadius(dp(18));
        paper.setStroke(dp(1), 0xffd8ccc1);
        card.setBackground(paper);
        card.setOutlineProvider(android.view.ViewOutlineProvider.BACKGROUND);
        card.setClipToOutline(true);
        TextView heading = text(title, 17, ink);
        heading.setMaxLines(1);
        heading.setEllipsize(android.text.TextUtils.TruncateAt.END);
        if (Build.VERSION.SDK_INT >= 28) heading.setAccessibilityHeading(true);
        card.addView(heading);
        TextView status = text("", 13, 0xff675b54);
        status.setPadding(0, dp(4), 0, dp(8));
        status.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        card.addView(status);
        ScrollView scroll = new ScrollView(context);
        TextView paragraph = text("", 15, ink);
        paragraph.setPadding(0, 0, 0, dp(8));
        paragraph.setLineSpacing(dp(3), 1f);
        paragraph.setMaxLines(32);
        paragraph.setEllipsize(android.text.TextUtils.TruncateAt.END);
        scroll.addView(paragraph);
        int viewportHeight = context.getResources().getDisplayMetrics().heightPixels;
        int bodyHeight = Math.max(dp(56), Math.min(dp(188), viewportHeight - dp(220)));
        card.addView(scroll, new LinearLayout.LayoutParams(-1, bodyHeight));
        LinearLayout actions = new LinearLayout(context);
        actions.setGravity(Gravity.END);
        card.addView(actions);
        android.widget.Button collapse = new android.widget.Button(context, null, android.R.attr.borderlessButtonStyle);
        collapse.setText("收起");
        collapse.setTextColor(ink);
        collapse.setOnClickListener(view -> closePanel());
        actions.addView(collapse);
        android.widget.Button expand = new android.widget.Button(context, null, android.R.attr.borderlessButtonStyle);
        expand.setText("打开原聊天");
        expand.setTextColor(ink);
        expand.setOnClickListener(view -> {
            if (!canShow() || target == null || panel != card) return;
            Intent click = new Intent(target).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            closePanel();
            try { context.startActivity(click); } catch (RuntimeException ignored) { }
        });
        actions.addView(expand);
        int viewportWidth = context.getResources().getDisplayMetrics().widthPixels;
        int width = Math.min(dp(344), Math.max(dp(1), viewportWidth - dp(32)));
        WindowManager.LayoutParams params = new WindowManager.LayoutParams(width, -2,
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE | WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL
                | WindowManager.LayoutParams.FLAG_SECURE, PixelFormat.TRANSLUCENT);
        params.gravity = Gravity.CENTER;
        try {
            windows.addView(card, params);
            panel = card;
            panelStage = status;
            panelResult = paragraph;
            bubble.setVisibility(View.INVISIBLE);
            renderPanel();
            onExpanded.run();
        } catch (RuntimeException unavailable) { closePanel(); }
    }

    private void renderPanel() {
        if (panel == null) return;
        panelStage.setText(stageText);
        panelResult.setText(complete
            ? (result.isEmpty() ? "回复已保存，打开原聊天查看。" : result)
            : "你可以继续用手机，回复好了会在这里显示。");
    }

    private void closePanel() {
        LinearLayout card = panel;
        panel = null;
        panelStage = null;
        panelResult = null;
        if (windows != null && card != null) {
            try { windows.removeViewImmediate(card); } catch (RuntimeException ignored) { }
        }
        if (bubble != null) bubble.setVisibility(View.VISIBLE);
    }

    private static int bounded(int value, int min, int max) { return Math.max(min, Math.min(Math.max(min,max),value)); }

    void hide() {
        closePanel();
        owner = ""; title = ""; stageText = ""; result = ""; complete = false;
        LinearLayout card=bubble;
        bubble=null;label=null;icon=null;completedBadge=null;target=null;
        if (windows!=null&&card!=null) { try { windows.removeViewImmediate(card); } catch (RuntimeException ignored) { } }
    }
}
