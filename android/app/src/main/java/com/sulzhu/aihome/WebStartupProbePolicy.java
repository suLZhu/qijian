package com.sulzhu.aihome;

/**
 * 启动探活看门狗的纯策略（无 Android 依赖，可单测，仿
 * RendererRecoveryPolicy）。状态 × 探活结果 → 动作，调用方
 * （WebStartupRecovery）只负责计时、发 evaluateJavascript、
 * 查前台与弹框，不自己做判定。
 *
 * 根因背景：evaluateJavascript 探活测的是 JS 主线程忙不忙，
 * 不是页面渲染没渲染——回前台的长任务堵住回调时，合成器保留
 * 最后一帧，聊天页明明完整可见，旧实现 2.5s 无回话就直接弹
 * 「页面未加载」。所以这里把三种结果严格分开：
 *  - LOADED（JS 回话且 #root 有内容）：落闩 provenLoaded，
 *    本 Activity 内后续布防/超时/空结果一律不再弹；
 *  - EMPTY（JS 回话但 #root 空）：真白屏证据，连续两次弹；
 *  - UNRESPONSIVE（超时无回话）：只说明 JS 忙或冷读大库，
 *    单次永不直接弹，延长探活窗多轮间隔探活，窗尽仍无回话
 *    才弹；迟到的 LOADED 自关框并落闩。
 * 非前台（非 RESUMED 或无窗口焦点）的探活/判定一律顺延，
 * 不计数、不排队弹框；「稍后」在本 Activity 生命周期内抑制
 * 再弹，迟到回调（EMPTY/UNRESPONSIVE）不得当场重弹。
 */
final class WebStartupProbePolicy {
    /** 布防后首探延迟：给冷启动渲染留出时间。 */
    static final long INITIAL_PROBE_DELAY_MS = 8_500L;
    /** 单轮探活等回话的上限；超时只是「JS 忙」，不是未加载证据。 */
    static final long PROBE_TIMEOUT_MS = 2_500L;
    /** EMPTY 后复探间隔（保留旧口径：连续两次 EMPTY 弹框）。 */
    static final long EMPTY_RETRY_DELAY_MS = 1_700L;
    /** 超时后下一轮探活间隔。 */
    static final long TIMEOUT_RETRY_DELAY_MS = 3_000L;
    /** 非前台顺延间隔；顺延不计入探活窗（调用方暂停窗时钟）。 */
    static final long DEFER_DELAY_MS = 3_000L;
    /**
     * 未证明加载时的总探活窗（自布防起算，含首探延迟与各轮
     * 超时/间隔）：容忍大库冷读与回前台长任务，窗尽仍无回话
     * 才弹。按首探 8.5s + 每轮 2.5s 超时 + 3s 间隔推算，
     * 实际弹框时刻约在布防后 38.5s。
     */
    static final long WINDOW_MS = 36_000L;
    /** 连续 EMPTY 达到此数判定真白屏弹框。 */
    static final int MAX_EMPTY_RESULTS = 2;

    enum Result { LOADED, EMPTY, UNRESPONSIVE }

    enum Action {
        /** 什么都不做（已落闩/已抑制/框已在/迟到回调作废）。 */
        NONE,
        /** delayMs 后发一轮探活。 */
        SCHEDULE_PROBE,
        /** 非前台顺延：delayMs 后再探，且不计入探活窗。 */
        DEFER_PROBE,
        /** 现在可以发一轮探活。 */
        PROBE_NOW,
        /** 弹「页面未加载」恢复框。 */
        SHOW_DIALOG,
        /** 迟到 LOADED：关掉已弹的框并落闩。 */
        DISMISS_DIALOG
    }

    /** 不可变状态；每次转移返回新状态，调用方持有最新一份。 */
    static final class State {
        final boolean provenLoaded;
        final boolean suppressed;
        final boolean dialogShowing;
        final int emptyCount;
        final int timeoutCount;

        private State(boolean provenLoaded, boolean suppressed,
                boolean dialogShowing, int emptyCount, int timeoutCount) {
            this.provenLoaded = provenLoaded;
            this.suppressed = suppressed;
            this.dialogShowing = dialogShowing;
            this.emptyCount = emptyCount;
            this.timeoutCount = timeoutCount;
        }

        static State initial() {
            return new State(false, false, false, 0, 0);
        }
    }

    static final class Decision {
        final State state;
        final Action action;
        final long delayMs;

        private Decision(State state, Action action, long delayMs) {
            this.state = state;
            this.action = action;
            this.delayMs = delayMs;
        }
    }

    private WebStartupProbePolicy() { }

    private static Decision none(State state) {
        return new Decision(state, Action.NONE, 0L);
    }

    /**
     * 布防（onResume 每次调用）。已证明加载或已点「稍后」时
     * no-op——回前台再忙也不重探、不误弹；force 只给「重载
     * 内置界面」显式重新布防，清闩清抑制。新 Activity 天然
     * 从 initial() 开始，不需要 force。每次真正布防都重置
     * 本轮计数与探活窗（窗时钟由调用方同步重置）。
     */
    static Decision onStart(State state, boolean force) {
        if (!force && (state.provenLoaded || state.suppressed)) return none(state);
        return new Decision(State.initial(), Action.SCHEDULE_PROBE,
            INITIAL_PROBE_DELAY_MS);
    }

    /** 探活到期：非前台顺延不发探活，更不排队弹框。 */
    static Decision onProbeDue(State state, boolean foreground) {
        if (state.provenLoaded || state.suppressed || state.dialogShowing)
            return none(state);
        if (!foreground)
            return new Decision(state, Action.DEFER_PROBE, DEFER_DELAY_MS);
        return new Decision(state, Action.PROBE_NOW, 0L);
    }

    /**
     * 一轮探活结果。elapsedMs 是自布防起的前台探活窗已用时
     * （顺延期间调用方暂停窗时钟，不计入）。
     */
    static Decision onResult(State state, Result result,
            boolean foreground, long elapsedMs) {
        // 「稍后」后迟到的 EMPTY/超时回调作废，堵当场重弹；
        // 迟到的 LOADED 也不必处理，抑制本身已保证不再弹。
        if (state.suppressed) return none(state);
        if (result == Result.LOADED) {
            // 落闩不看前台：框弹着时窗口焦点在框上，迟到 true
            // 必须能自关框。已落闩时重复 true 无动作。
            State latched = new State(true, false, false, 0, 0);
            return new Decision(latched,
                state.dialogShowing ? Action.DISMISS_DIALOG : Action.NONE, 0L);
        }
        // 已证明加载后 JS 再忙/页面再空都不是启动未加载，不弹。
        if (state.provenLoaded) return none(state);
        // 框已在：后续 EMPTY/超时不重复弹，等用户决定或迟到 true。
        if (state.dialogShowing) return none(state);
        // 非前台不计数不弹框，顺延到回前台再探。
        if (!foreground)
            return new Decision(state, Action.DEFER_PROBE, DEFER_DELAY_MS);
        if (result == Result.EMPTY) {
            int emptyCount = state.emptyCount + 1;
            if (emptyCount >= MAX_EMPTY_RESULTS) {
                return new Decision(new State(false, false, true,
                    emptyCount, state.timeoutCount), Action.SHOW_DIALOG, 0L);
            }
            return new Decision(new State(false, false, false,
                emptyCount, state.timeoutCount),
                Action.SCHEDULE_PROBE, EMPTY_RETRY_DELAY_MS);
        }
        // UNRESPONSIVE：单次超时永不直接弹；窗内多轮间隔探活，
        // 窗尽仍无回话才弹。
        int timeoutCount = state.timeoutCount + 1;
        if (elapsedMs >= WINDOW_MS) {
            return new Decision(new State(false, false, true,
                state.emptyCount, timeoutCount), Action.SHOW_DIALOG, 0L);
        }
        return new Decision(new State(false, false, false,
            state.emptyCount, timeoutCount),
            Action.SCHEDULE_PROBE, TIMEOUT_RETRY_DELAY_MS);
    }

    /** 「稍后」：本 Activity 生命周期内抑制再弹（force 除外）。 */
    static Decision onLater(State state) {
        return none(new State(state.provenLoaded, true, false,
            state.emptyCount, state.timeoutCount));
    }

    /**
     * 停表（onPause/onStop/渲染进程死亡）：框随停表关闭，
     * 但落闩与抑制跨停表保留——回前台 onStart 据此 no-op，
     * 不会因为切后台又把已加载页面探一遍。
     */
    static Decision onStopped(State state) {
        if (!state.dialogShowing) return none(state);
        return none(new State(state.provenLoaded, state.suppressed, false,
            state.emptyCount, state.timeoutCount));
    }
}
