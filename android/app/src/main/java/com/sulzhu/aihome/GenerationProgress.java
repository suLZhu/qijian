package com.sulzhu.aihome;

/** Fixed display vocabulary. Never put prompts, generated text, tools or args on the lock screen. */
final class GenerationProgress {
    static final long COMPLETION_MS = 5000L;
    private GenerationProgress() {}

    static boolean showCompletion(boolean completed, boolean appVisible, String owner, String visibleOwner) {
        return completed && !appVisible && owner != null && owner.equals(visibleOwner);
    }

    static String normalize(String value) {
        if ("connecting".equals(value) || "thinking".equals(value)
                || "tools".equals(value) || "output".equals(value)) return value;
        return "preparing";
    }

    static String label(String value) {
        switch (normalize(value)) {
            case "connecting": return "正在连接";
            case "thinking": return "正在思考";
            case "tools": return "正在使用工具";
            case "output": return "正在输出";
            default: return "准备回复";
        }
    }
}
