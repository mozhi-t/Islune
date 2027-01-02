package io.github.mozhit.islune.mobile

import android.view.MotionEvent

/** Touch follows its initial target across the dock. Wheel events have no down/up pair. */
internal class PluginPointer {
    private var captured = false

    fun accepts(action: Int, hit: Boolean): Boolean = when (action) {
        MotionEvent.ACTION_SCROLL -> hit && !captured
        MotionEvent.ACTION_DOWN -> hit.also { captured = it }
        MotionEvent.ACTION_UP, MotionEvent.ACTION_CANCEL -> cancel()
        else -> captured
    }

    fun cancel(): Boolean = captured.also { captured = false }
}
