package com.sulzhu.aihome;

import android.app.Activity;
import android.app.Dialog;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.ColorDrawable;
import android.text.TextUtils;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.ViewGroup;
import android.view.Window;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import java.util.function.Consumer;

/**
 * 原生恢复框的共用主题对话框：启动未加载框与渲染进程恢复框
 * 共用一份，替代全仓仅剩的两处裸 AlertDialog（原生白框不跟
 * 主题）。配色走 AppLockPalette.load() 的持久化色板，面板/
 * 按钮/可读色与尺寸仿 SystemBridge.showUpdateDialog 的先例
 * （panelOutline/panelAction/readable + qijian_dialog 尺寸）。
 * 按钮语义与可取消性由调用方传入，本类不做恢复判定。
 */
final class NativeRecoveryDialog {
    private NativeRecoveryDialog() { }

    /**
     * 显示恢复框并返回 Dialog（调用方持有引用做 isShowing/
     * dismiss 与迟到自关）。negative 在左、positive 在右且为
     * 主按钮；点击先跑回调再关框（与旧 AlertDialog 一致）。
     * cancelable 时返回键/点框外等同 negative（如「稍后」），
     * 不可取消时只能点按钮。onDismiss 在关框后回调并带回
     * 本框引用，调用方据此只清自己的那一份。
     */
    static Dialog show(Activity host, String titleText, String message,
            String negativeText, Runnable onNegative,
            String positiveText, Runnable onPositive,
            boolean cancelable, Consumer<Dialog> onDismiss) {
        final int wrap = ViewGroup.LayoutParams.WRAP_CONTENT;
        final int match = ViewGroup.LayoutParams.MATCH_PARENT;
        final int padding = size(host, R.dimen.qijian_dialog_padding);
        final int gap = size(host, R.dimen.qijian_dialog_gap);
        final int bodySize = size(host, R.dimen.qijian_dialog_caption_size);
        final AppLockPalette palette = AppLockPalette.load(host);
        final Dialog dialog = new Dialog(host);
        dialog.requestWindowFeature(Window.FEATURE_NO_TITLE);
        dialog.setCancelable(cancelable);
        dialog.setCanceledOnTouchOutside(cancelable);

        LinearLayout content = new LinearLayout(host);
        content.setOrientation(LinearLayout.VERTICAL);
        content.setPadding(padding, padding, padding, padding);
        content.setBackground(palette.panelOutline(
            size(host, R.dimen.qijian_dialog_radius),
            size(host, R.dimen.qijian_dialog_line), false));

        TextView title = new TextView(host);
        title.setText(titleText);
        title.setTextColor(AppLockPalette.readable(palette.text, palette.panel));
        title.setTextSize(TypedValue.COMPLEX_UNIT_PX,
            size(host, R.dimen.qijian_dialog_title_size));
        title.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        title.setSingleLine(true);
        title.setEllipsize(TextUtils.TruncateAt.END);
        content.addView(title, new LinearLayout.LayoutParams(match, wrap));

        TextView body = new TextView(host);
        body.setText(message);
        body.setTextColor(AppLockPalette.readable(palette.muted, palette.panel));
        body.setTextSize(TypedValue.COMPLEX_UNIT_PX, bodySize);
        body.setHorizontallyScrolling(false);
        // 大字体下正文可滚，不把按钮顶出屏幕（仿更新框）。
        ScrollView details = new ScrollView(host) {
            @Override protected void onMeasure(int width, int height) {
                final int max = bodySize * 8;
                final int available = MeasureSpec.getMode(height) == MeasureSpec.UNSPECIFIED
                        ? max : Math.min(max, MeasureSpec.getSize(height));
                super.onMeasure(width, MeasureSpec.makeMeasureSpec(available, MeasureSpec.AT_MOST));
            }
        };
        details.addView(body, new ScrollView.LayoutParams(match, wrap));
        LinearLayout.LayoutParams bodyLayout = new LinearLayout.LayoutParams(match, wrap);
        bodyLayout.topMargin = gap;
        content.addView(details, bodyLayout);

        LinearLayout actions = new LinearLayout(host);
        actions.setOrientation(LinearLayout.HORIZONTAL);
        Button negative = button(host, negativeText, false, palette);
        Button positive = button(host, positiveText, true, palette);
        actions.addView(negative, new LinearLayout.LayoutParams(0, wrap, 1f));
        LinearLayout.LayoutParams positiveLayout =
            new LinearLayout.LayoutParams(0, wrap, 1f);
        positiveLayout.leftMargin = gap;
        actions.addView(positive, positiveLayout);
        LinearLayout.LayoutParams actionsLayout =
            new LinearLayout.LayoutParams(match, wrap);
        actionsLayout.topMargin = gap;
        content.addView(actions, actionsLayout);

        negative.setOnClickListener(view -> {
            if (onNegative != null) onNegative.run();
            dialog.dismiss();
        });
        positive.setOnClickListener(view -> {
            if (onPositive != null) onPositive.run();
            dialog.dismiss();
        });
        if (cancelable && onNegative != null)
            dialog.setOnCancelListener(ignored -> onNegative.run());
        if (onDismiss != null)
            dialog.setOnDismissListener(ignored -> onDismiss.accept(dialog));
        dialog.setContentView(content);
        dialog.show();

        Window window = dialog.getWindow();
        if (window != null) {
            window.setBackgroundDrawable(new ColorDrawable(Color.TRANSPARENT));
            window.getDecorView().setElevation(0);
            window.setGravity(Gravity.CENTER);
            window.addFlags(WindowManager.LayoutParams.FLAG_DIM_BEHIND);
            WindowManager.LayoutParams windowLayout = window.getAttributes();
            windowLayout.width = Math.min(size(host, R.dimen.qijian_dialog_max_width),
                Math.round(host.getResources().getDisplayMetrics().widthPixels * .85f));
            windowLayout.height = wrap;
            windowLayout.dimAmount = Color.alpha(palette.scrim) / 255f;
            window.setAttributes(windowLayout);
        }
        return dialog;
    }

    private static int size(Activity host, int id) {
        return host.getResources().getDimensionPixelSize(id);
    }

    private static Button button(Activity host, String text,
            boolean primary, AppLockPalette palette) {
        Button button = new Button(host);
        button.setText(text);
        button.setAllCaps(false);
        button.setSingleLine(true);
        button.setTextColor(AppLockPalette.readable(palette.text, palette.panel));
        button.setTextSize(TypedValue.COMPLEX_UNIT_PX,
            size(host, R.dimen.qijian_dialog_caption_size));
        if (primary) button.setTypeface(Typeface.DEFAULT, Typeface.BOLD);
        button.setMinWidth(0);
        button.setMinimumWidth(0);
        button.setMinHeight(size(host, R.dimen.qijian_dialog_action_height));
        button.setMinimumHeight(size(host, R.dimen.qijian_dialog_action_height));
        button.setPadding(0, 0, 0, 0);
        button.setStateListAnimator(null);
        button.setBackgroundTintList(null);
        button.setBackground(palette.panelAction(
            size(host, R.dimen.qijian_dialog_radius),
            size(host, R.dimen.qijian_dialog_line), primary));
        return button;
    }
}
