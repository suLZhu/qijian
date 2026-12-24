package com.sulzhu.aihome;

import static org.junit.Assert.*;
import org.junit.Test;

/** 渲染进程反复死亡必须有界：真行为测策略本身，不靠源码正则。 */
public final class RendererRecoveryPolicyTest {
    private static final long T0 = 1_700_000_000_000L;

    @Test public void occasionalDeathAutoRecreates() {
        long[] deaths = RendererRecoveryPolicy.record(new long[0], T0);
        assertTrue(RendererRecoveryPolicy.shouldAutoRecreate(deaths, T0));
    }

    @Test public void deathsMoreThanFiveSecondsApartStillBounded() {
        // 旧口径的漏网形态：每次加载 30 秒才崩，间隔远大于 5 秒。
        long[] deaths = new long[0];
        for (int i = 0; i < RendererRecoveryPolicy.MAX_AUTO_RECREATES; i++) {
            deaths = RendererRecoveryPolicy.record(deaths, T0 + i * 30_000L);
            assertTrue("第 " + (i + 1) + " 次应自动重建",
                RendererRecoveryPolicy.shouldAutoRecreate(deaths, T0 + i * 30_000L));
        }
        long next = T0 + RendererRecoveryPolicy.MAX_AUTO_RECREATES * 30_000L;
        deaths = RendererRecoveryPolicy.record(deaths, next);
        assertFalse("窗口内超限必须进恢复对话框，不能无限 recreate",
            RendererRecoveryPolicy.shouldAutoRecreate(deaths, next));
    }

    @Test public void oldDeathsExpireOutOfWindow() {
        long[] deaths = new long[0];
        for (int i = 0; i < 5; i++) deaths = RendererRecoveryPolicy.record(deaths, T0 + i * 1000L);
        long later = T0 + RendererRecoveryPolicy.WINDOW_MS + 60_000L;
        deaths = RendererRecoveryPolicy.record(deaths, later);
        assertEquals(1, deaths.length);
        assertTrue(RendererRecoveryPolicy.shouldAutoRecreate(deaths, later));
    }

    @Test public void encodeDecodeRoundTripsAndToleratesCorruption() {
        long[] deaths = {T0, T0 + 30_000L, T0 + 60_000L};
        assertArrayEquals(deaths,
            RendererRecoveryPolicy.decode(RendererRecoveryPolicy.encode(deaths)));
        assertArrayEquals(new long[0], RendererRecoveryPolicy.decode(null));
        assertArrayEquals(new long[0], RendererRecoveryPolicy.decode(""));
        assertArrayEquals(new long[]{T0},
            RendererRecoveryPolicy.decode("junk,," + T0 + ",-5,NaN"));
    }

    @Test public void recordCapsHistoryLength() {
        long[] deaths = new long[0];
        for (int i = 0; i < 100; i++) deaths = RendererRecoveryPolicy.record(deaths, T0 + i);
        assertTrue(deaths.length <= RendererRecoveryPolicy.MAX_RECORDED_DEATHS);
        assertEquals(T0 + 99, deaths[deaths.length - 1]);
    }
}
