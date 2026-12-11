package com.sulzhu.aihome;

import org.junit.Test;
import static org.junit.Assert.*;

public final class GenerationProgressTest {
    @Test public void mapsOnlyKnownStageLabels() {
        assertEquals("正在连接", GenerationProgress.label("connecting"));
        assertEquals("正在思考", GenerationProgress.label("thinking"));
        assertEquals("正在使用工具", GenerationProgress.label("tools"));
        assertEquals("正在输出", GenerationProgress.label("output"));
    }
    @Test public void onlyCurrentlyVisibleBackgroundReplyCanShowCompletion() {
        assertTrue(GenerationProgress.showCompletion(true, false, "chat-a", "chat-a"));
        assertFalse(GenerationProgress.showCompletion(false, false, "chat-a", "chat-a"));
        assertFalse(GenerationProgress.showCompletion(true, true, "chat-a", "chat-a"));
        assertFalse(GenerationProgress.showCompletion(true, false, "chat-a", "chat-b"));
        assertFalse(GenerationProgress.showCompletion(true, false, "chat-a", null));
        assertEquals(5000L, GenerationProgress.COMPLETION_MS);
    }
    @Test public void unknownOrMissingStageNeverDisplaysRawInput() {
        assertEquals("准备回复", GenerationProgress.label(null));
        assertEquals("准备回复", GenerationProgress.label("secret tool arguments"));
    }
    @Test public void desktopPreviewIsBoundedAndDoesNotSplitAnEmoji() {
        assertEquals("", GenerationProgress.preview(null));
        assertEquals("已完成", GenerationProgress.preview("  已完成  "));
        String shortText = "字".repeat(GenerationProgress.PREVIEW_LIMIT - 1);
        assertEquals(shortText + "…", GenerationProgress.preview(shortText + "🙂后文"));
    }
}
