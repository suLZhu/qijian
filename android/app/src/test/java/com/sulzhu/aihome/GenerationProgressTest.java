package com.sulzhu.aihome;

import org.junit.Test;
import static org.junit.Assert.assertEquals;

public final class GenerationProgressTest {
    @Test public void mapsOnlyKnownStageLabels() {
        assertEquals("正在连接", GenerationProgress.label("connecting"));
        assertEquals("正在思考", GenerationProgress.label("thinking"));
        assertEquals("正在使用工具", GenerationProgress.label("tools"));
        assertEquals("正在输出", GenerationProgress.label("output"));
    }
    @Test public void unknownOrMissingStageNeverDisplaysRawInput() {
        assertEquals("准备回复", GenerationProgress.label(null));
        assertEquals("准备回复", GenerationProgress.label("secret tool arguments"));
    }
}
