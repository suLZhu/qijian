package com.sulzhu.aihome;

import static org.junit.Assert.*;
import java.util.Arrays;
import java.util.Collections;
import org.junit.Test;

public final class ModelStreamBufferTest {
    @Test public void queuedWhileWebViewIsSuspendedDrainsInOrderExactlyOnce() {
        ModelStreamBuffer b = new ModelStreamBuffer(256);
        assertTrue(b.offer("headers", false, "overflow"));
        assertFalse(b.offer("one", false, "overflow"));
        assertFalse(b.offer("two", false, "overflow"));
        assertFalse(b.offer("done", true, "overflow"));
        assertEquals(Collections.singletonList("headers"), b.drain(7));
        assertTrue(b.hasPending());
        assertEquals(Arrays.asList("one", "two", "done"), b.drain(100));
        assertTrue(b.isFinished());
        assertEquals(Collections.emptyList(), b.drain(100));
    }

    @Test public void overflowEndsWithAnErrorAndDoesNotDropEarlierBytes() {
        ModelStreamBuffer b = new ModelStreamBuffer(8);
        assertTrue(b.offer("header", false, "overflow"));
        assertFalse(b.offer("large chunk", false, "overflow"));
        assertFalse(b.offer("done", true, "overflow"));
        assertEquals(Arrays.asList("header", "overflow"), b.drain(100));
        assertTrue(b.isFinished());
    }

    @Test public void anEmptyMailboxWakesAgainForTheNextChunk() {
        ModelStreamBuffer b = new ModelStreamBuffer(256);
        assertTrue(b.offer("headers", false, "overflow"));
        b.drain(100);
        assertTrue(b.offer("done", true, "overflow"));
    }
}
