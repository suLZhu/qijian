package com.sulzhu.aihome;

import static org.junit.Assert.*;
import org.junit.Test;

import com.sulzhu.aihome.WebStartupProbePolicy.Action;
import com.sulzhu.aihome.WebStartupProbePolicy.Decision;
import com.sulzhu.aihome.WebStartupProbePolicy.Result;
import com.sulzhu.aihome.WebStartupProbePolicy.State;

/**
 * 启动探活看门狗真行为测：探活测的是 JS 主线程忙不忙不是
 * 渲染，已加载页面回前台长任务堵住回调不得误弹「未加载」。
 */
public final class WebStartupProbePolicyTest {

    /** 布防并证明加载，返回落闩状态。 */
    private State provenState() {
        Decision armed = WebStartupProbePolicy.onStart(State.initial(), false);
        assertEquals(Action.SCHEDULE_PROBE, armed.action);
        Decision loaded = WebStartupProbePolicy.onResult(
            armed.state, Result.LOADED, true, 9_000L);
        assertEquals(Action.NONE, loaded.action);
        assertTrue(loaded.state.provenLoaded);
        return loaded.state;
    }

    @Test public void provenLoadedNeverRearmsOrShowsAgain() {
        // 正常加载 true 后反复 start（每次 onResume）永不弹，
        // 之后 JS 再忙超时/再空也不弹——真机误弹的原形态。
        State state = provenState();
        for (int i = 0; i < 20; i++) {
            Decision start = WebStartupProbePolicy.onStart(state, false);
            assertEquals(Action.NONE, start.action);
            state = start.state;
            assertEquals(Action.NONE, WebStartupProbePolicy.onProbeDue(state, true).action);
            assertEquals(Action.NONE, WebStartupProbePolicy.onResult(
                state, Result.UNRESPONSIVE, true, 999_000L).action);
            assertEquals(Action.NONE, WebStartupProbePolicy.onResult(
                state, Result.EMPTY, true, 999_000L).action);
        }
        assertTrue(state.provenLoaded);
    }

    @Test public void forceRearmsAfterProvenOrSuppressed() {
        // 「重载内置界面」显式 force 才能清闩/清抑制重新布防。
        Decision forced = WebStartupProbePolicy.onStart(provenState(), true);
        assertEquals(Action.SCHEDULE_PROBE, forced.action);
        assertFalse(forced.state.provenLoaded);

        State suppressed = WebStartupProbePolicy.onLater(State.initial()).state;
        assertEquals(Action.NONE,
            WebStartupProbePolicy.onStart(suppressed, false).action);
        Decision forcedAfterLater = WebStartupProbePolicy.onStart(suppressed, true);
        assertEquals(Action.SCHEDULE_PROBE, forcedAfterLater.action);
        assertFalse(forcedAfterLater.state.suppressed);
    }

    @Test public void trueWhiteScreenShowsAfterTwoEmptyResults() {
        // 真白屏：JS 回话但 root 空，连续两次有界弹，框在时不重弹。
        State state = WebStartupProbePolicy.onStart(State.initial(), false).state;
        Decision first = WebStartupProbePolicy.onResult(state, Result.EMPTY, true, 8_500L);
        assertEquals(Action.SCHEDULE_PROBE, first.action);
        assertEquals(WebStartupProbePolicy.EMPTY_RETRY_DELAY_MS, first.delayMs);
        Decision second = WebStartupProbePolicy.onResult(
            first.state, Result.EMPTY, true, 10_200L);
        assertEquals(Action.SHOW_DIALOG, second.action);
        assertTrue(second.state.dialogShowing);
        assertEquals(Action.NONE, WebStartupProbePolicy.onResult(
            second.state, Result.EMPTY, true, 12_000L).action);
        assertEquals(Action.NONE, WebStartupProbePolicy.onResult(
            second.state, Result.UNRESPONSIVE, true, 999_000L).action);
    }

    @Test public void timeoutsExtendWindowAndOnlyShowWhenWindowExhausted() {
        // 连续超时：延长窗内多轮间隔探活永不弹，窗尽无回话才弹。
        assertTrue("探活窗须在 30-45s 量级",
            WebStartupProbePolicy.WINDOW_MS >= 30_000L
                && WebStartupProbePolicy.WINDOW_MS <= 45_000L);
        State state = WebStartupProbePolicy.onStart(State.initial(), false).state;
        long elapsed = WebStartupProbePolicy.INITIAL_PROBE_DELAY_MS
            + WebStartupProbePolicy.PROBE_TIMEOUT_MS;
        int rounds = 0;
        while (elapsed < WebStartupProbePolicy.WINDOW_MS) {
            Decision timeout = WebStartupProbePolicy.onResult(
                state, Result.UNRESPONSIVE, true, elapsed);
            assertEquals("窗内第 " + (rounds + 1) + " 次超时不得弹框",
                Action.SCHEDULE_PROBE, timeout.action);
            state = timeout.state;
            rounds++;
            elapsed += timeout.delayMs + WebStartupProbePolicy.PROBE_TIMEOUT_MS;
        }
        assertTrue("须多轮探活而非单次超时定罪", rounds >= 4);
        Decision exhausted = WebStartupProbePolicy.onResult(
            state, Result.UNRESPONSIVE, true, elapsed);
        assertEquals(Action.SHOW_DIALOG, exhausted.action);
        assertTrue(exhausted.state.dialogShowing);
    }

    @Test public void singleTimeoutNeverShowsDirectly() {
        State state = WebStartupProbePolicy.onStart(State.initial(), false).state;
        Decision timeout = WebStartupProbePolicy.onResult(state,
            Result.UNRESPONSIVE, true,
            WebStartupProbePolicy.INITIAL_PROBE_DELAY_MS
                + WebStartupProbePolicy.PROBE_TIMEOUT_MS);
        assertEquals(Action.SCHEDULE_PROBE, timeout.action);
        assertFalse(timeout.state.dialogShowing);
    }

    @Test public void lateLoadedDismissesDialogAndLatches() {
        // 窗尽弹框后迟到 true：自关框并落闩，之后永不重弹。
        // 框弹着时窗口焦点在框上，foreground=false 也必须关。
        State state = WebStartupProbePolicy.onStart(State.initial(), false).state;
        Decision shown = WebStartupProbePolicy.onResult(state,
            Result.UNRESPONSIVE, true, WebStartupProbePolicy.WINDOW_MS);
        assertEquals(Action.SHOW_DIALOG, shown.action);
        Decision late = WebStartupProbePolicy.onResult(
            shown.state, Result.LOADED, false, WebStartupProbePolicy.WINDOW_MS + 5_000L);
        assertEquals(Action.DISMISS_DIALOG, late.action);
        assertTrue(late.state.provenLoaded);
        assertFalse(late.state.dialogShowing);
        assertEquals(Action.NONE,
            WebStartupProbePolicy.onStart(late.state, false).action);
    }

    @Test public void nonForegroundDefersWithoutCountingOrShowing() {
        // 非前台：探活到期顺延、超时/空结果不计数不弹，
        // 哪怕探活窗已尽也不排队弹框。
        State state = WebStartupProbePolicy.onStart(State.initial(), false).state;
        Decision due = WebStartupProbePolicy.onProbeDue(state, false);
        assertEquals(Action.DEFER_PROBE, due.action);
        assertEquals(Action.PROBE_NOW,
            WebStartupProbePolicy.onProbeDue(state, true).action);
        for (int i = 0; i < 5; i++) {
            Decision timeout = WebStartupProbePolicy.onResult(
                state, Result.UNRESPONSIVE, false, 999_000L);
            assertEquals(Action.DEFER_PROBE, timeout.action);
            assertEquals(0, timeout.state.timeoutCount);
            Decision empty = WebStartupProbePolicy.onResult(
                state, Result.EMPTY, false, 999_000L);
            assertEquals(Action.DEFER_PROBE, empty.action);
            assertEquals(0, empty.state.emptyCount);
        }
        // 回前台后计数从零开始：一次 EMPTY 仍不弹。
        Decision back = WebStartupProbePolicy.onResult(
            state, Result.EMPTY, true, 9_000L);
        assertEquals(Action.SCHEDULE_PROBE, back.action);
    }

    @Test public void laterSuppressesAndLateResultsDoNotReshow() {
        // 「稍后」后迟到 false/超时回调不得当场重弹，
        // 本 Activity 内反复 start 也不再布防。
        State state = WebStartupProbePolicy.onStart(State.initial(), false).state;
        state = WebStartupProbePolicy.onResult(state, Result.EMPTY, true, 8_500L).state;
        state = WebStartupProbePolicy.onResult(state, Result.EMPTY, true, 10_200L).state;
        assertTrue(state.dialogShowing);
        State suppressed = WebStartupProbePolicy.onLater(state).state;
        assertTrue(suppressed.suppressed);
        assertFalse(suppressed.dialogShowing);
        assertEquals(Action.NONE, WebStartupProbePolicy.onResult(
            suppressed, Result.EMPTY, true, 999_000L).action);
        assertEquals(Action.NONE, WebStartupProbePolicy.onResult(
            suppressed, Result.UNRESPONSIVE, true, 999_000L).action);
        assertEquals(Action.NONE,
            WebStartupProbePolicy.onStart(suppressed, false).action);
        assertEquals(Action.NONE,
            WebStartupProbePolicy.onProbeDue(suppressed, true).action);
    }

    @Test public void stoppedKeepsLatchAndSuppression() {
        // onPause/onStop 停表不洗闩不洗抑制，回前台不重探。
        State proven = WebStartupProbePolicy.onStopped(provenState()).state;
        assertTrue(proven.provenLoaded);
        assertEquals(Action.NONE,
            WebStartupProbePolicy.onStart(proven, false).action);

        State suppressed = WebStartupProbePolicy.onStopped(
            WebStartupProbePolicy.onLater(State.initial()).state).state;
        assertTrue(suppressed.suppressed);
        assertEquals(Action.NONE,
            WebStartupProbePolicy.onStart(suppressed, false).action);

        // 框弹着时停表：框关、未落闩未抑制，回前台重新布防探活。
        State showing = WebStartupProbePolicy.onResult(
            State.initial(), Result.UNRESPONSIVE, true,
            WebStartupProbePolicy.WINDOW_MS).state;
        State stopped = WebStartupProbePolicy.onStopped(showing).state;
        assertFalse(stopped.dialogShowing);
        assertEquals(Action.SCHEDULE_PROBE,
            WebStartupProbePolicy.onStart(stopped, false).action);
    }
}
