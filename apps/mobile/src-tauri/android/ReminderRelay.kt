package io.github.mozhit.islune.mobile

/** Process-local state. The OS can clear scheduled alarms without touching
 * the saved queue. A cold start must therefore arm the next alarm again. */
internal class ReminderRelay {
    private var initialized = false
    private var waiting = false

    fun needsSchedule(changed: Boolean): Boolean {
        val arm = !initialized || changed || waiting
        initialized = true
        waiting = false
        return arm
    }

    // An existing but suspended runtime gets one chance to acknowledge an
    // alarm. If it cannot respond, the receiver posts the generic notice.
    fun tryWake(): Boolean {
        if (waiting) {
            waiting = false
            return false
        }
        waiting = true
        return true
    }
}
