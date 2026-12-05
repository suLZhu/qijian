package com.sulzhu.aihome;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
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
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setGravity(Gravity.CENTER);
        root.setBackgroundColor(Color.parseColor("#F5F1EA"));
        root.setPadding(pad, pad, pad, pad);

        TextView title = new TextView(this);
        title.setText("应用已锁定");
        title.setTextSize(24);
        title.setTextColor(Color.parseColor("#2F2A25"));
        title.setGravity(Gravity.CENTER);
        root.addView(title);

        sub = new TextView(this);
        sub.setTextSize(14);
        sub.setTextColor(Color.parseColor("#7C7164"));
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
        error.setTextColor(Color.parseColor("#B4544C"));
        error.setGravity(Gravity.CENTER);
        error.setPadding(0, pad / 4, 0, 0);
        root.addView(error);

        Button unlock = new Button(this);
        unlock.setText("解锁");
        LinearLayout.LayoutParams btnLp = new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        btnLp.topMargin = pad / 2;
        root.addView(unlock, btnLp);
        unlock.setOnClickListener(v -> attempt());

        Button back = new Button(this);
        back.setText("退出到桌面");
        back.setOnClickListener(v -> {
            try {
                startActivity(new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_HOME)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
                finish();
            } catch (Exception e) { moveTaskToBack(true); }
        });
        root.addView(back);

        setContentView(root);
        pin.requestFocus();
    }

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
        sub.setText(label + "\n" + prompt);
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
