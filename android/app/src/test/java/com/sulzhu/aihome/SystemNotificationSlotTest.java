package com.sulzhu.aihome;

import org.junit.Test;
import static org.junit.Assert.*;

public class SystemNotificationSlotTest {
    @Test public void proactiveAndWorkflowReplaceSameAssistantSlotOnly() {
        String proactive = SystemNotificationSlot.automationTag("assistant-a", "proactive_result", true, false, false);
        assertEquals(proactive, SystemNotificationSlot.automationTag("assistant-a", "workflow", true, false, false));
        assertEquals(proactive, SystemNotificationSlot.automationTag("assistant-a", "task", false, true, false));
        assertNotEquals(proactive, SystemNotificationSlot.automationTag("assistant-b", "workflow", true, false, false));
        assertNotEquals(SystemNotificationSlot.automationTag("Aa", "workflow", true, false, false),
                SystemNotificationSlot.automationTag("BB", "workflow", true, false, false));
    }

    @Test public void regularChatReminderAndTestingNeverOccupyAutomationSlot() {
        assertNull(SystemNotificationSlot.automationTag("assistant-a", "message", true, true, false));
        assertNull(SystemNotificationSlot.automationTag("assistant-a", "task", false, false, false));
        assertNull(SystemNotificationSlot.automationTag("assistant-a", "workflow", true, false, true));
        assertNull(SystemNotificationSlot.automationTag("", "workflow", true, false, false));
    }
}
