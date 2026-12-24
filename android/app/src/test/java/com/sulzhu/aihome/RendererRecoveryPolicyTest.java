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

    @Test public void systemReclaimDoesNotCountAsCrash() {
        // didCrash=false 是系统回收：不进崩溃计数窗。
        assertFalse(RendererRecoveryPolicy.shouldCountDeath(false));
        assertTrue(RendererRecoveryPolicy.shouldCountDeath(true));
    }

    @Test public void backgroundReclaimsNeverReachDialog() {
        // 10 分钟内切后台被系统回收任意多次：连击始终清零，
        // 崩溃窗为空，回前台永远无感重建、不弹恢复对话框。
        long[] streak = new long[0];
        long lastRecovery = T0;
        for (int i = 0; i < 20; i++) {
            long now = T0 + i * 20_000L;
            streak = RendererRecoveryPolicy.reclaimStreakNext(
                streak, now, false, lastRecovery);
            assertEquals(0, streak.length);
            assertTrue(RendererRecoveryPolicy.shouldAutoRecreate(
                new long[0], streak, now));
            lastRecovery = now; // 回前台无感重建
        }
    }

    @Test public void foregroundReclaimAfterHealthyRunResetsStreak() {
        long[] streak = {T0, T0 + 1000L};
        long healthy = T0 + RendererRecoveryPolicy.RECLAIM_STREAK_WINDOW_MS + 60_000L;
        streak = RendererRecoveryPolicy.reclaimStreakNext(streak, healthy, true, T0);
        assertEquals(0, streak.length);
        assertTrue(RendererRecoveryPolicy.shouldAutoRecreate(new long[0], streak, healthy));
        // 本进程还没重建过（lastRecoveryAt=0）同样按健康处理。
        assertEquals(0, RendererRecoveryPolicy.reclaimStreakNext(
            new long[]{T0}, T0 + 1000L, true, 0L).length);
    }

    @Test public void reclaimLoopRightAfterRecreateIsBounded() {
        // 页面一加载就被系统杀：前台刚重建不久又被回收，连环
        // 超限必须进对话框，不能无感闪屏循环。
        long[] streak = new long[0];
        long lastRecovery = T0;
        for (int i = 0; i < RendererRecoveryPolicy.MAX_AUTO_RECLAIM_RECREATES; i++) {
            long now = lastRecovery + 10_000L;
            streak = RendererRecoveryPolicy.reclaimStreakNext(streak, now, true, lastRecovery);
            assertTrue("第 " + (i + 1) + " 次连环回收应无感重建",
                RendererRecoveryPolicy.shouldAutoRecreate(new long[0], streak, now));
            lastRecovery = now;
        }
        long next = lastRecovery + 10_000L;
        streak = RendererRecoveryPolicy.reclaimStreakNext(streak, next, true, lastRecovery);
        assertFalse("连环回收超限必须进恢复对话框",
            RendererRecoveryPolicy.shouldAutoRecreate(new long[0], streak, next));
    }

    @Test public void crashWindowStillBoundsWithEmptyReclaimStreak() {
        long[] deaths = new long[0];
        for (int i = 0; i <= RendererRecoveryPolicy.MAX_AUTO_RECREATES; i++)
            deaths = RendererRecoveryPolicy.record(deaths, T0 + i * 30_000L);
        assertFalse(RendererRecoveryPolicy.shouldAutoRecreate(
            deaths, new long[0], T0 + RendererRecoveryPolicy.MAX_AUTO_RECREATES * 30_000L));
    }
}
