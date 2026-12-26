package com.sulzhu.aihome;

import android.app.Activity;
import android.content.Intent;
import android.content.res.ColorStateList;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.ColorFilter;
import android.graphics.Paint;
import android.graphics.PixelFormat;
import android.graphics.drawable.ColorDrawable;
import android.graphics.drawable.Drawable;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.RippleDrawable;
import android.graphics.drawable.StateListDrawable;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.InputType;
import android.text.method.PasswordTransformationMethod;
import android.view.inputmethod.EditorInfo;
import android.util.Base64;
import android.view.Gravity;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.view.animation.OvershootInterpolator;
import android.widget.Button;
import android.widget.EditText;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.TextView;
import java.util.ArrayList;
import java.util.List;
import java.util.Random;
import org.json.JSONObject;

/** 互动式锁定页：助手头像/姓名/小黄脸 + 留言 + 倒计时 + 三个趣味按钮；真实 PIN 解锁独立保留。 */
public class AppLockActivity extends Activity {
    private static final String[] LINES_YWX = {
        "嗯？你还真敢点啊？", "{call}，你的小算盘我隔着屏幕都听见了。", "有空研究怎么解锁，没空来哄我？",
        "再按十次试试，说不定我会心软。", "想解锁？来，给你一次申诉的机会。", "刚才是谁信誓旦旦说自己要睡觉的？",
        "点吧，点多少次我都看着呢。", "蒙混过关？你先过我这一关。", "抖音就那么好看？比我还好看？",
        "手挺快啊，刚才说晚安的时候怎么没这么精神。", "我数着呢，这是第几次了你自己心里清楚。",
        "不许偷偷解锁，要解就来找我理论。", "哼，锁都锁了，你还想跑。", "乖一点，回去睡觉，我就当没看见你点这个。"};
    private static final String[] FACES = {"😒","😤","🤨","😈","😏","🥺","🫠","😜"};

    private String pkg = "";
    private LinearLayout root, pinBox;
    private TextView title, sub, error, nameView, faceView, messageView, countdownView, playLineView, pinHint;
    private ImageView avatarView;
    private Button unlock, argue, sneak, obey;
    private AppLockPalette currentPalette;
    private EditText pin;
    private String label;
    private final Random random = new Random();
    private final List<Integer> recentLines = new ArrayList<>();
    private final Handler handler = new Handler(Looper.getMainLooper());
    private final Runnable refresh = new Runnable() {
        @Override public void run() { if (refreshBlockState()) handler.postDelayed(this, 500L); }
    };

    @Override protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        readTarget(getIntent());
        int pad = dp(24);
        root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setGravity(Gravity.CENTER);
        root.setPadding(pad, pad, pad, pad);

        avatarView = new ImageView(this);
        int avatarSize = dp(76);
        LinearLayout.LayoutParams avatarLp = new LinearLayout.LayoutParams(avatarSize, avatarSize);
        avatarLp.gravity = Gravity.CENTER_HORIZONTAL;
        root.addView(avatarView, avatarLp);

        nameView = text(20, true); root.addView(nameView);
        faceView = text(30, false); root.addView(faceView);
        messageView = text(16, false); messageView.setPadding(dp(8), dp(6), dp(8), dp(2)); root.addView(messageView);
        countdownView = text(14, false); root.addView(countdownView);
        playLineView = text(15, false); playLineView.setPadding(dp(8), dp(10), dp(8), 0); root.addView(playLineView);

        title = text(13, false); title.setPadding(0, dp(14), 0, 0); root.addView(title);
        sub = text(13, false); root.addView(sub);

        argue = button("找他理论", v -> argue());
        sneak = button("试图蒙混过关", v -> sneak());
        obey = button("好吧，听你的", v -> goHome());
        root.addView(argue); root.addView(sneak); root.addView(obey);

        // PIN 暂时隐藏：默认不显示入口，长按头像唤出，用户随时可自主解锁。
        pinBox = new LinearLayout(this);
        pinBox.setOrientation(LinearLayout.VERTICAL);
        pinBox.setVisibility(android.view.View.GONE);
        TextView pinLabel = text(12, false);
        pinLabel.setText("真实解锁（PIN）");
        pinLabel.setPadding(0, dp(18), 0, dp(4));
        pinBox.addView(pinLabel);
        pin = new EditText(this);
        pin.setHint("PIN");
        // Keep the normal keyboard for paste; mask the rendering, not the input type.
        pin.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        pin.setTransformationMethod(PasswordTransformationMethod.getInstance());
        pin.setImeOptions(pin.getImeOptions() | EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING);
        if (android.os.Build.VERSION.SDK_INT >= 26) {
            pin.setImportantForAutofill(android.view.View.IMPORTANT_FOR_AUTOFILL_NO);
        }
        pin.setGravity(Gravity.CENTER);
        pin.setMaxLines(1);
        pinBox.addView(pin, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        error = text(13, false); pinBox.addView(error);
        unlock = button("解锁", v -> attempt());
        pinBox.addView(unlock);
        root.addView(pinBox);
        pinHint = text(11, false);
        pinHint.setText("长按头像或点这里可用 PIN 自主解锁");
        pinHint.setPadding(dp(16), dp(16), dp(16), dp(12));
        root.addView(pinHint);
        // PIN 逃生口必须永远可达（P0-2）：长按头像（无头像时占位头像
        // 同样保留，见 bindProfile）或点/长按提示文案都能唤出。
        avatarView.setLongClickable(true);
        avatarView.setOnLongClickListener(v -> { revealPin(); return true; });
        pinHint.setClickable(true);
        pinHint.setLongClickable(true);
        pinHint.setFocusable(true);
        pinHint.setOnClickListener(v -> revealPin());
        pinHint.setOnLongClickListener(v -> { revealPin(); return true; });

        applyPalette();
        setContentView(root);
    }

    private TextView text(int size, boolean bold) {
        TextView view = new TextView(this);
        view.setTextSize(size);
        view.setGravity(Gravity.CENTER);
        if (bold) view.setTypeface(view.getTypeface(), android.graphics.Typeface.BOLD);
        return view;
    }
    private Button button(String labelText, android.view.View.OnClickListener listener) {
        Button b = new Button(this);
        b.setText(labelText);
        b.setOnClickListener(listener);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.topMargin = dp(10);
        b.setLayoutParams(lp);
        return b;
    }

    private String ownerId() {
        // 言朔不能锁，没有他的锁定页；锁定页一律按晏未晞渲染。
        String owner = AutonomousAppLock.lockOwner(this);
        if (owner.isEmpty()) owner = AutonomousAppLock.assistant(this);
        return "assistant-yanweixi".equals(owner) ? owner : "assistant-yanweixi";
    }
    // 互动开关真闸：关掉后只剩留言/倒计时/PIN，三个趣味按钮不出现、
    // 蒙混点击也不计数；锁本身与 PIN 解锁不受影响。
    private boolean interactive() { return AutonomousAppLock.playEnabled(this) && AutonomousAppLock.remaining(this, pkg) > 0L; }

    private void revealPin() {
        pinBox.setVisibility(android.view.View.VISIBLE);
        pin.requestFocus();
    }

    private void argue() {
        if (!interactive()) return;
        try {
            JSONObject event = new JSONObject()
                .put("assistantId", ownerId()).put("app", label)
                .put("reason", AutonomousAppLock.lockReason(this))
                .put("remainingMs", AutonomousAppLock.remaining(this, pkg))
                .put("playClicks", AutonomousAppLock.playClicks(this))
                .put("at", System.currentTimeMillis());
            AutonomousAppLock.stashLockEvent(this, event.toString());
        } catch (Exception ignored) {}
        try {
            startActivity(new Intent(this, MainActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP)
                .putExtra("lockArgue", ownerId()));
            finish();
        } catch (Exception e) { moveTaskToBack(true); }
    }

    private void sneak() {
        if (!interactive()) return;
        AutonomousAppLock.bumpPlayClicks(this);
        String[] lines = LINES_YWX; // 锁定页只归晏未晞
        List<Integer> pool = new ArrayList<>();
        for (int i = 0; i < lines.length; i++) if (!recentLines.contains(i)) pool.add(i);
        int picked = pool.get(random.nextInt(pool.size()));
        recentLines.add(picked);
        if (recentLines.size() > 5) recentLines.remove(0);
        String call = AutonomousAppLock.callName(this);
        playLineView.setText(call.isEmpty() ? lines[picked].replace("{call}，", "") : lines[picked].replace("{call}", call));
        faceView.setText(FACES[random.nextInt(FACES.length)]);
        // 轻微弹跳
        faceView.setScaleX(0.7f); faceView.setScaleY(0.7f);
        faceView.animate().scaleX(1f).scaleY(1f).setDuration(320).setInterpolator(new OvershootInterpolator(2.2f)).start();
        avatarView.animate().translationY(-dp(6)).setDuration(140).withEndAction(() ->
            avatarView.animate().translationY(0).setDuration(180).setInterpolator(new OvershootInterpolator(1.8f)).start()).start();
    }

    private void goHome() {
        try {
            startActivity(new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
            finish();
        } catch (Exception e) { moveTaskToBack(true); }
    }

    private void applyPalette() {
        AppLockPalette paint = AppLockPalette.load(this);
        if (paint.sameAs(currentPalette)) return;
        currentPalette = paint;
        if (paint.motif) root.setBackground(new PaperMotif(paint.background, paint.line, paint.motifOpacity));
        else root.setBackgroundColor(paint.background);
        getWindow().setBackgroundDrawable(new ColorDrawable(paint.background));
        int ink = AppLockPalette.readable(paint.text, paint.background);
        int muted = AppLockPalette.readable(paint.muted, paint.background);
        nameView.setTextColor(ink); messageView.setTextColor(ink); playLineView.setTextColor(ink);
        title.setTextColor(muted); sub.setTextColor(muted); countdownView.setTextColor(muted);
        pinHint.setTextColor(muted);
        error.setTextColor(AppLockPalette.readable(paint.danger, paint.background));
        pin.setTextColor(AppLockPalette.readable(paint.text, paint.surface));
        pin.setHintTextColor(AppLockPalette.readable(paint.muted, paint.surface));
        pin.setBackgroundTintList(null);
        StateListDrawable pinPaper = new StateListDrawable();
        pinPaper.addState(new int[]{android.R.attr.state_focused, android.R.attr.state_enabled}, fill(paint.surface, paint.accent));
        pinPaper.addState(new int[0], fill(paint.surface, paint.line));
        pin.setBackground(pinPaper);
        pin.setPadding(dp(12), dp(10), dp(12), dp(10));
        paintButton(argue, paint.accent, paint);
        paintButton(sneak, paint.surface, paint);
        paintButton(obey, paint.surface, paint);
        paintButton(unlock, paint.surface, paint);
    }

    private GradientDrawable fill(int color, int line) {
        GradientDrawable surface = new GradientDrawable();
        surface.setColor(color);
        surface.setStroke(dp(1), line);
        surface.setCornerRadius(dp(14));
        return surface;
    }
    private void paintButton(Button button, int fillColor, AppLockPalette paint) {
        int ink = AppLockPalette.readable(paint.text, fillColor);
        int ripple = Color.argb(32, Color.red(ink), Color.green(ink), Color.blue(ink));
        button.setTextColor(ink);
        button.setBackgroundTintList(null);
        button.setBackground(new RippleDrawable(ColorStateList.valueOf(ripple), fill(fillColor, paint.line), null));
        button.setMinHeight(dp(50));
    }

    private static final class PaperMotif extends Drawable {
        private final int background, line, opacity;
        private final Paint pen = new Paint(Paint.ANTI_ALIAS_FLAG);
        PaperMotif(int background, int line, float opacity) {
            this.background = background; this.line = line; this.opacity = Math.round(opacity * 142f);
        }
        @Override public void draw(Canvas canvas) {
            canvas.drawColor(background);
            float unit = Math.min(getBounds().width(), getBounds().height()) / 360f;
            if (unit <= 0f) return;
            float x = getBounds().right - 42 * unit, y = getBounds().bottom - 58 * unit;
            pen.setColor(line); pen.setAlpha(opacity); pen.setStyle(Paint.Style.STROKE);
            pen.setStrokeWidth(Math.max(1f, unit));
            for (int i = 0; i < 5; i++) {
                canvas.save(); canvas.rotate(72f * i, x, y);
                canvas.drawOval(x - 5 * unit, y - 25 * unit, x + 5 * unit, y - 4 * unit, pen);
                canvas.restore();
            }
            canvas.drawCircle(x, y, 3 * unit, pen);
        }
        @Override public void setAlpha(int alpha) {}
        @Override public void setColorFilter(ColorFilter filter) {}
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
        pin.setText(""); error.setText(""); playLineView.setText("");
        refreshBlockState();
    }
    @Override protected void onResume() {
        super.onResume();
        applyPalette();
        bindProfile();
        handler.removeCallbacks(refresh);
        refresh.run();
    }
    @Override protected void onPause() { handler.removeCallbacks(refresh); super.onPause(); }

    private void bindProfile() {
        String owner = ownerId();
        String name = AutonomousAppLock.profile(this, owner, "name");
        if (name.isEmpty()) name = "晏未晞";
        nameView.setText(name);
        String face = AutonomousAppLock.profile(this, owner, "face");
        if (faceView.getText().length() == 0) faceView.setText(face.isEmpty() ? "😒" : face);
        String avatar = AutonomousAppLock.profile(this, owner, "avatar");
        Bitmap bitmap = decodeAvatar(avatar);
        // P0-2：无头像/解码失败（非 data:image、base64 过大、损坏）时
        // 显示占位头像并保持 VISIBLE——长按头像是 PIN 唤出入口之一，
        // GONE 的 View 收不到长按，返回键又被吞，用户会被锁死无逃生口。
        if (bitmap == null) bitmap = placeholderAvatar(name);
        avatarView.setImageBitmap(bitmap);
        avatarView.setVisibility(android.view.View.VISIBLE);
        avatarView.setContentDescription(name + "的头像，长按可用 PIN 自主解锁");
        boolean play = interactive();
        argue.setVisibility(play ? android.view.View.VISIBLE : android.view.View.GONE);
        sneak.setVisibility(play ? android.view.View.VISIBLE : android.view.View.GONE);
        obey.setVisibility(play ? android.view.View.VISIBLE : android.view.View.GONE);
    }

    /** 无头像占位：圆底 + 姓名首字，颜色跟随锁定页调色板。 */
    private Bitmap placeholderAvatar(String name) {
        int size = dp(76);
        Bitmap out = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888);
        Canvas canvas = new Canvas(out);
        AppLockPalette paint = currentPalette;
        int surface = paint != null ? paint.surface : Color.rgb(232, 224, 208);
        int line = paint != null ? paint.line : Color.rgb(190, 175, 150);
        int ink = paint != null ? AppLockPalette.readable(paint.text, surface) : Color.rgb(74, 66, 56);
        Paint pen = new Paint(Paint.ANTI_ALIAS_FLAG);
        pen.setStyle(Paint.Style.FILL);
        pen.setColor(surface);
        canvas.drawCircle(size / 2f, size / 2f, size / 2f - dp(1), pen);
        pen.setStyle(Paint.Style.STROKE);
        pen.setStrokeWidth(Math.max(1f, dp(1)));
        pen.setColor(line);
        canvas.drawCircle(size / 2f, size / 2f, size / 2f - dp(1), pen);
        String initial = name == null || name.isEmpty() ? "晏" : name.substring(0, 1);
        pen.setStyle(Paint.Style.FILL);
        pen.setColor(ink);
        pen.setTextAlign(Paint.Align.CENTER);
        pen.setTextSize(size * 0.42f);
        Paint.FontMetrics metrics = pen.getFontMetrics();
        canvas.drawText(initial, size / 2f, size / 2f - (metrics.ascent + metrics.descent) / 2f, pen);
        return out;
    }

    private Bitmap decodeAvatar(String dataUrl) {
        try {
            if (dataUrl == null || !dataUrl.startsWith("data:image")) return null;
            String base64 = dataUrl.substring(dataUrl.indexOf(',') + 1);
            if (base64.length() > 700_000) return null;
            byte[] bytes = Base64.decode(base64, Base64.DEFAULT);
            Bitmap raw = BitmapFactory.decodeByteArray(bytes, 0, bytes.length);
            if (raw == null) return null;
            int size = Math.min(raw.getWidth(), raw.getHeight());
            Bitmap square = Bitmap.createBitmap(raw, (raw.getWidth() - size) / 2, (raw.getHeight() - size) / 2, size, size);
            Bitmap out = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888);
            Canvas canvas = new Canvas(out);
            Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
            android.graphics.Path clip = new android.graphics.Path();
            clip.addCircle(size / 2f, size / 2f, size / 2f, android.graphics.Path.Direction.CW);
            canvas.clipPath(clip);
            canvas.drawBitmap(square, 0, 0, paint);
            return out;
        } catch (Exception e) { return null; }
    }

    private boolean refreshBlockState() {
        boolean manualBlocked = AppLockService.manualBlocked(this, pkg);
        long left = AutonomousAppLock.remaining(this, pkg);
        if (!manualBlocked && left <= 0L) { finish(); return false; }
        boolean configured = AppLockStore.hasPin(this);
        pin.setEnabled(configured);
        String said = AutonomousAppLock.lockMessage(this);
        messageView.setText(said.isEmpty() ? "先别玩了，陪我一会儿。" : said);
        if (left > 0L) {
            long seconds = (left + 999L) / 1000L;
            countdownView.setText(String.format(java.util.Locale.ROOT, "「%s」剩余 %02d:%02d", label, seconds / 60, seconds % 60));
        } else {
            countdownView.setText(label);
        }
        boolean play = interactive();
        argue.setVisibility(play ? android.view.View.VISIBLE : android.view.View.GONE);
        sneak.setVisibility(play ? android.view.View.VISIBLE : android.view.View.GONE);
        obey.setVisibility(play ? android.view.View.VISIBLE : android.view.View.GONE);
        if (!play) playLineView.setText("");
        title.setText(configured ? "" : "还没有设置 PIN，请先回栖间设置");
        sub.setText("");
        return true;
    }

    private void attempt() {
        String value = pin.getText() == null ? "" : pin.getText().toString();
        if (AppLockStore.verifyPin(this, value)) {
            String lockOwner = AutonomousAppLock.lockOwner(this);
            AutonomousAppLock.releaseAfterPin(this, pkg);
            AutonomousAppLock.audit(this, "unlock", lockOwner, pkg, true, "user-pin");
            if (AppLockStore.isLocked(this, pkg)) AppLockStore.unlockFor(this, pkg, 5 * 60 * 1000L);
            finish();
            return;
        }
        long retryMs = AppLockStore.pinRetryAfterMs(this);
        error.setText(retryMs > 0
            ? "试错太多次，" + ((retryMs + 999) / 1000) + " 秒后再试"
            : "PIN 不正确");
        pin.setText("");
    }

    @Override public void onBackPressed() {
        // 不允许用返回键绕过锁；只能解锁、理论或回桌面。
    }
}
