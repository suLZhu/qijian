package com.sulzhu.aihome;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.List;

/** Bounded, ordered native mailbox. WebView callbacks are only wakeups, not the data. */
final class ModelStreamBuffer {
    private final ArrayDeque<String> pending = new ArrayDeque<>();
    private final int limit;
    private int chars;
    private boolean terminal;

    ModelStreamBuffer(int limit) { this.limit = limit; }

    /** Returns whether this append needs a wakeup (the mailbox was empty). */
    synchronized boolean offer(String event, boolean end, String overflowError) {
        if (terminal) return false;
        boolean wake = pending.isEmpty();
        if ((long) chars + event.length() > limit || pending.size() >= 4096) {
            // Keep what arrived already, then end with an explicit error rather than
            // silently treating a truncated response as a completed generation.
            event = overflowError;
            end = true;
        }
        pending.addLast(event);
        chars += event.length();
        terminal = end;
        return wake;
    }

    synchronized List<String> drain(int maximumChars) {
        List<String> batch = new ArrayList<>();
        int used = 0;
        while (!pending.isEmpty() && (batch.isEmpty() || used + pending.peekFirst().length() <= maximumChars)) {
            String event = pending.removeFirst();
            batch.add(event);
            used += event.length();
        }
        chars -= used;
        return batch;
    }

    synchronized boolean hasPending() { return !pending.isEmpty(); }
    synchronized boolean isTerminal() { return terminal; }
    synchronized boolean isFinished() { return terminal && pending.isEmpty(); }
}
