package io.github.mozhit.islune.mobile

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class CommandFocusTest {
    @Test
    fun onlyAnExplicitCommandCanOpenAnEditorOnce() {
        var time = 0L
        val focus = CommandFocus { time }
        assertFalse(focus.takeFocus())
        assertFalse(focus.takeEditor())
        focus.request()
        assertFalse(focus.takeEditor())
        assertTrue(focus.takeFocus())
        assertFalse(focus.takeFocus())
        time += 180
        assertTrue(focus.takeEditor())
        assertFalse(focus.takeEditor())
    }

    @Test
    fun delayedOrHiddenViewsCannotReopenTheKeyboard() {
        var time = 100L
        val focus = CommandFocus { time }
        focus.request()
        time += 3_001
        assertFalse(focus.takeFocus())
        assertFalse(focus.takeEditor())
        focus.request()
        assertTrue(focus.takeFocus())
        focus.cancel()
        assertFalse(focus.takeEditor())
        focus.request()
        assertTrue(focus.takeFocus())
        time += 3_000
        assertFalse(focus.takeEditor())
    }
}
