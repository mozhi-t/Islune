package io.github.mozhit.islune.mobile

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ReminderRelayTest {
    @Test
    fun coldStartRearmsAnUnchangedQueueWithoutRepeatingEveryTick() {
        val relay = ReminderRelay()
        assertTrue(relay.needsSchedule(changed = false))
        assertFalse(relay.needsSchedule(changed = false))
        assertTrue(relay.needsSchedule(changed = true))
        assertTrue(ReminderRelay().needsSchedule(changed = false))
    }

    @Test
    fun unresponsiveRuntimeCannotDeferAnAlarmIndefinitely() {
        val relay = ReminderRelay()
        relay.needsSchedule(changed = true)
        assertTrue(relay.tryWake())
        assertFalse(relay.tryWake())
        assertTrue(relay.tryWake())
        assertTrue(relay.needsSchedule(changed = false))
        assertTrue(relay.tryWake())
    }
}
