package com.sulzhu.aihome;

/** Stable Android display tag; separate from the event key used for deduplication. */
final class SystemNotificationSlot {
    private SystemNotificationSlot() { }

    static String automationTag(String assistantId, String kind,
                                boolean replaceAutomation, boolean replaceLegacyWorkflow, boolean test) {
        if (test || assistantId == null || assistantId.isEmpty()) return null;
        boolean automated = "proactive".equals(kind) || "proactive_result".equals(kind)
                || "workflow".equals(kind) || "workflow_result".equals(kind);
        if (!(replaceAutomation && automated) && !(replaceLegacyWorkflow && "task".equals(kind))) return null;
        return "aihome.automation." + assistantId;
    }
}
