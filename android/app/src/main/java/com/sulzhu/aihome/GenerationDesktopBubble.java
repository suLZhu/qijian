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
    private int x = -1, y = -1;

    GenerationDesktopBubble(Context context) {
        this.context = context;
        windows = context.getSystemService(WindowManager.class);
    }

    private int dp(float size) { return Math.round(size * context.getResources().getDisplayMetrics().density); }
    private boolean canShow() {
        if (Build.VERSION.SDK_INT < 26 || windows == null || !Settings.canDrawOverlays(context)) return false;
        KeyguardManager lock = context.getSystemService(KeyguardManager.class);
        PowerManager power = context.getSystemService(PowerManager.class);
        return (lock == null || !lock.isKeyguardLocked()) && (power == null || power.isInteractive());
    }

    boolean show(String stage, Intent openConversation) {
        try {
            if (!canShow()) { hide(); return false; }
            target = openConversation;
            if (bubble == null) attach();
            if (bubble == null) return false;
            completedBadge.setVisibility(View.INVISIBLE);
            label.setVisibility(View.VISIBLE);
            label.setText(stage);
            icon.setImageResource(ThemeNotificationIcons.desktopBubble(context));
            bubble.setContentDescription("栖间" + stage + "，点击回到聊天");
            return true;
        } catch (RuntimeException permissionRevokedOrWindowUnavailable) { hide(); return false; }
    }

    boolean complete() {
        try {
            if (bubble == null || !canShow()) { hide(); return false; }
            label.setVisibility(View.INVISIBLE);
            completedBadge.setVisibility(View.VISIBLE);
            bubble.setContentDescription("栖间回复完成，点击回到聊天");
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
        card.setOnClickListener(view -> {
            Intent click = target;
            if (click != null) { try { context.startActivity(new Intent(click).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); } catch (RuntimeException ignored) { } }
        });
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

    private static int bounded(int value, int min, int max) { return Math.max(min, Math.min(Math.max(min,max),value)); }

    void hide() {
        LinearLayout card=bubble;
        bubble=null;label=null;icon=null;completedBadge=null;target=null;
        if (windows!=null&&card!=null) { try { windows.removeViewImmediate(card); } catch (RuntimeException ignored) { } }
    }
}
