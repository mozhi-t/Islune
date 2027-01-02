package io.github.mozhit.islune.mobile

import android.view.MotionEvent
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class PluginPointerTest {
    @Test
    fun wheelUsesCurrentTargetWithoutStartingATouch() {
        val pointer = PluginPointer()
        assertTrue(pointer.accepts(MotionEvent.ACTION_SCROLL, true))
        assertFalse(pointer.accepts(MotionEvent.ACTION_SCROLL, false))
        assertFalse(pointer.accepts(MotionEvent.ACTION_MOVE, true))
        assertFalse(pointer.cancel())
    }

    @Test
    fun draggingAcrossDockKeepsTouchAndIgnoresWheelUntilRelease() {
        val pointer = PluginPointer()
        assertTrue(pointer.accepts(MotionEvent.ACTION_DOWN, true))
        assertFalse(pointer.accepts(MotionEvent.ACTION_SCROLL, true))
        assertTrue(pointer.accepts(MotionEvent.ACTION_MOVE, false))
        assertTrue(pointer.accepts(MotionEvent.ACTION_UP, false))
        assertTrue(pointer.accepts(MotionEvent.ACTION_SCROLL, true))
        assertFalse(pointer.accepts(MotionEvent.ACTION_DOWN, false))
        assertFalse(pointer.accepts(MotionEvent.ACTION_MOVE, true))
        assertFalse(pointer.accepts(MotionEvent.ACTION_UP, true))
    }

    @Test
    fun parkingThePageReleasesTouchOnce() {
        val pointer = PluginPointer()
        assertTrue(pointer.accepts(MotionEvent.ACTION_DOWN, true))
        assertTrue(pointer.cancel())
        assertFalse(pointer.cancel())
        assertFalse(pointer.accepts(MotionEvent.ACTION_UP, true))
        assertTrue(pointer.accepts(MotionEvent.ACTION_SCROLL, true))
    }
}
