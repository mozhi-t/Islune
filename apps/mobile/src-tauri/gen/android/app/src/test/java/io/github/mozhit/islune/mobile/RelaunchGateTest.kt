package io.github.mozhit.islune.mobile

import org.junit.Assert.assertEquals
import org.junit.Test

class RelaunchGateTest {
    @Test
    fun backgroundPairingWaitsForResumeAndFocus() {
        val gate = RelaunchGate()
        var count = 0
        gate.request()
        gate.request()
        gate.launchIfReady(false, false) { count++ }
        gate.launchIfReady(false, true) { count++ }
        gate.launchIfReady(true, false) { count++ }
        assertEquals(0, count)
        gate.launchIfReady(true, true) { count++ }
        gate.launchIfReady(true, true) { count++ }
        assertEquals(1, count)
    }

    @Test
    fun foregroundPairingLaunchesImmediatelyAndNewProcessStartsClean() {
        val gate = RelaunchGate()
        var count = 0
        gate.request()
        gate.launchIfReady(true, true) { count++ }
        assertEquals(1, count)
        RelaunchGate().launchIfReady(true, true) { count++ }
        assertEquals(1, count)
    }
}
