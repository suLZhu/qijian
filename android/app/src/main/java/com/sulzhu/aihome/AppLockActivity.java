package com.sulzhu.aihome;

import android.app.Activity;
import android.content.Intent;
import android.content.res.ColorStateList;
import android.graphics.Color;
import android.graphics.Canvas;
import android.graphics.ColorFilter;
import android.graphics.Paint;
import android.graphics.PixelFormat;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.ColorDrawable;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.graphics.drawable.StateListDrawable;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.InputType;
import android.view.Gravity;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;

/** 命中锁定应用时盖在最上面的解锁页：只接受本机 PIN。 */
public class AppLockActivity extends Activity {
    private String pkg = "";
    private LinearLayout root;
    private TextView title;
    private Button unlock;
    private Button back;
    private AppLockPalette currentPalette;
    private EditText pin;
    private TextView error;
    private TextView sub;
    private String label;
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable refresh = new Runnable() {
        @Override public void run() {
            if (refreshBlockState()) handler.postDelayed(this, 500L);
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        readTarget(getIntent());

        int pad = (int) (24 * getResources().getDisplayMetrics().density);
        root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setGravity(Gravity.CENTER);
        root.setPadding(pad, pad, pad, pad);

        title = new TextView(this);
        title.setText("应用已锁定");
        title.setTextSize(24);
        title.setGravity(Gravity.CENTER);
        root.addView(title);

        sub = new TextView(this);
        sub.setTextSize(14);
        sub.setGravity(Gravity.CENTER);
        sub.setPadding(0, pad / 3, 0, pad / 2);
        root.addView(sub);

        pin = new EditText(this);
        pin.setHint("PIN");
        // Keep older local PINs usable: previous settings accepted any 4–32 characters.
        pin.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD);
        pin.setGravity(Gravity.CENTER);
        pin.setMaxLines(1);
        LinearLayout.LayoutParams pinLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        root.addView(pin, pinLp);

        error = new TextView(this);
        error.setGravity(Gravity.CENTER);
        error.setPadding(0, pad / 4, 0, 0);
        root.addView(error);

        unlock = new Button(this);
        unlock.setText("解锁");
        LinearLayout.LayoutParams btnLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        btnLp.topMargin = pad / 2;
        root.addView(unlock, btnLp);
        unlock.setOnClickListener(v -> attempt());

        back = new Button(this);
        back.setText("退出到桌面");
        back.setOnClickListener(v -> {
            try {
                startActivity(new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
                finish();
            } catch (Exception e) { moveTaskToBack(true); }
        });
        root.addView(back);

        applyPalette();
        setContentView(root);
        pin.requestFocus();
    }

    private void applyPalette() {
        AppLockPalette paint = AppLockPalette.load(this);
        if (paint.sameAs(currentPalette)) return;
        currentPalette = paint;
        if (paint.motif) root.setBackground(new PaperMotif(paint.background, paint.line, paint.motifOpacity));
        else root.setBackgroundColor(paint.background);
        getWindow().setBackgroundDrawable(new ColorDrawable(paint.background));
        title.setTextColor(AppLockPalette.readable(paint.text, paint.background));
        sub.setTextColor(AppLockPalette.readable(paint.muted, paint.background));
        error.setTextColor(AppLockPalette.readable(paint.danger, paint.background));

        pin.setTextColor(AppLockPalette.readable(paint.text, paint.surface));
        pin.setHintTextColor(AppLockPalette.readable(paint.muted, paint.surface));
        pin.setBackgroundTintList(null);
        StateListDrawable pinPaper = new StateListDrawable();
        pinPaper.addState(new int[] {android.R.attr.state_focused, android.R.attr.state_enabled}, fill(paint.surface, paint.accent));
        pinPaper.addState(new int[0], fill(paint.surface, paint.line));
        pin.setBackground(pinPaper);
        pin.setPadding(dp(12), dp(10), dp(12), dp(10));

        paintButton(unlock, paint.accent, paint);
        paintButton(back, paint.surface, paint);
    }

    private GradientDrawable fill(int color, int line) {
        GradientDrawable surface = new GradientDrawable();
        surface.setColor(color);
        surface.setStroke(dp(1), line);
        surface.setCornerRadius(dp(8));
        return surface;
    }

    private void paintButton(Button button, int fill, AppLockPalette paint) {
        int ink = AppLockPalette.readable(paint.text, fill);
        int ripple = Color.argb(32, Color.red(ink), Color.green(ink), Color.blue(ink));
        button.setTextColor(ink);
        button.setBackgroundTintList(null);
        button.setBackground(new RippleDrawable(ColorStateList.valueOf(ripple), fill(fill, paint.line), null));
        button.setMinHeight(dp(48));
    }

    // Small, local paper emboss marks; never executes or fetches theme-pack assets.
    private static final class PaperMotif extends Drawable {
        private final int background;
        private final int line;
        private final int opacity;
        private final Paint pen = new Paint(Paint.ANTI_ALIAS_FLAG);
        PaperMotif(int background, int line, float opacity) {
            this.background = background; this.line = line; this.opacity = Math.round(opacity * 142f);
        }
        @Override public void draw(Canvas canvas) {
            canvas.drawColor(background);
            float unit = Math.min(getBounds().width(), getBounds().height()) / 360f;
            if (unit <= 0f) return;
            float x = getBounds().right - 42 * unit, y = getBounds().bottom - 58 * unit;
            pen.setColor(line);
            pen.setAlpha(opacity);
            pen.setStyle(Paint.Style.STROKE);
            pen.setStrokeWidth(Math.max(1f, unit));
            for (int i = 0; i < 5; i++) {
                canvas.save();
                canvas.rotate(72f * i, x, y);
                canvas.drawOval(x - 5 * unit, y - 25 * unit, x + 5 * unit, y - 4 * unit, pen);
                canvas.restore();
            }
            canvas.drawCircle(x, y, 3 * unit, pen);
        }
        @Override public void setAlpha(int alpha) { }
        @Override public void setColorFilter(ColorFilter filter) { }
        @Override public int getOpacity() { return PixelFormat.OPAQUE; }
    }

    private int dp(int n) { return Math.round(n * getResources().getDisplayMetrics().density); }

    private void readTarget(Intent intent) {
        String target = intent == null ? null : intent.getStringExtra("pkg");
        pkg = target == null ? "" : target;
        label = AutonomousAppLock.label(this, pkg);
    }

    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        readTarget(intent);
        pin.setText("");
        error.setText("");
        refreshBlockState();
    }

    @Override protected void onResume() {
        super.onResume();
        applyPalette();
        handler.removeCallbacks(refresh);
        refresh.run();
    }

    @Override protected void onPause() {
        handler.removeCallbacks(refresh);
        super.onPause();
    }

    private boolean refreshBlockState() {
        boolean manualBlocked = AppLockService.manualBlocked(this, pkg);
        long left = AutonomousAppLock.remaining(this, pkg);
        if (!manualBlocked && left <= 0L) {
            finish();
            return false;
        }
        boolean configured = AppLockStore.hasPin(this);
        pin.setEnabled(configured);
        String prompt = configured ? "输入 PIN 继续" : "还没有设置 PIN，请先回栖间设置";
        if (configured && left > 0L) {
            long seconds = (left + 999L) / 1000L;
            prompt = String.format(java.util.Locale.ROOT, "临时锁定剩余 %02d:%02d · 输入 PIN 解锁", seconds / 60, seconds % 60);
        }
        String said=AutonomousAppLock.lockMessage(this); sub.setText((said.isEmpty()?"":said+"\n")+label + "\n" + prompt);
        return true;
    }

    private void attempt() {
        String value = pin.getText() == null ? "" : pin.getText().toString();
        if (AppLockStore.verifyPin(this, value)) {
            AutonomousAppLock.releaseAfterPin(this, pkg);
            if (AppLockStore.isLocked(this, pkg)) AppLockStore.unlockFor(this, pkg, 5 * 60 * 1000L);
            finish();
            return;
        }
        error.setText("PIN 不正确");
        pin.setText("");
    }

    @Override
    public void onBackPressed() {
        // 不允许用返回键绕过锁；只能解锁或回桌面。
    }
}
