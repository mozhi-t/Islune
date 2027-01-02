package io.github.mozhit.islune.mobile

import android.graphics.Rect
import android.view.MotionEvent
import android.view.View
import android.view.ViewConfiguration
import android.webkit.WebView
import android.widget.FrameLayout
import kotlin.math.abs
import kotlin.math.roundToInt

// Keep untrusted documents in sibling WebViews. Only the clipped rectangle of
// the tile is visible or interactive, never the navigation bar or host dialogs.
internal class DashboardWidget(
    private val host: WebView,
    private val configuring: Boolean,
    private val onInput: () -> Unit,
) : WebView(host.context) {
    private val slop = ViewConfiguration.get(context).scaledTouchSlop
    private var down: MotionEvent? = null
    private var scrolling = false
    private var held = false
    private val hold = Runnable {
        val start = down
        if (start != null && interactive && !scrolling && isAttachedToWindow) {
            cancelChild(start)
            held = true
            host.evaluateJavascript("window.dispatchEvent(new Event('islune-widget-hold'))", null)
        }
    }
    private var interactive = false
    private val clip = Rect()

    fun position(bounds: PluginBounds) {
        val scale = bounds.scale.coerceIn(0.5, 10.0)
        val width = (bounds.width * scale).roundToInt().coerceIn(1, host.width.coerceAtLeast(1))
        val height = (bounds.height * scale).roundToInt().coerceIn(1, (host.height * 4).coerceAtLeast(1))
        val params = layoutParams
        if (params == null || params.width != width || params.height != height) {
            layoutParams = FrameLayout.LayoutParams(width, height)
        }
        val left = (bounds.left * scale).roundToInt()
        val top = (bounds.top * scale).roundToInt()
        val origin = IntArray(2).also(host::getLocationInWindow)
        val container = host.parent as FrameLayout
        val offset = IntArray(2).also(container::getLocationInWindow)
        translationX = (origin[0] - offset[0] - container.paddingLeft + left).toFloat()
        translationY = (origin[1] - offset[1] - container.paddingTop + top).toFloat()
        clip.set(
            maxOf(0, -left),
            maxOf(0, -top, (bounds.clipTop * scale).roundToInt()),
            minOf(width, host.width - left),
            minOf(height - (bounds.clipBottom * scale).roundToInt(), host.height - top),
        )
        interactive = bounds.shown && bounds.visible && !clip.isEmpty
        // Remain drawable until the child posts its ready event. No input, no
        // accessibility exposure, and an empty clip while the host is covered.
        clipBounds = if (interactive) clip else Rect()
        alpha = if (interactive) 1f else 0.01f
        importantForAccessibility = if (interactive) View.IMPORTANT_FOR_ACCESSIBILITY_AUTO
            else View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
    }

    private fun forwardToHost(event: MotionEvent) {
        val origin = IntArray(2).also(host::getLocationOnScreen)
        val copy = MotionEvent.obtain(event)
        copy.offsetLocation(event.rawX - event.x - origin[0], event.rawY - event.y - origin[1])
        host.dispatchTouchEvent(copy)
        copy.recycle()
    }

    private fun cancelChild(event: MotionEvent) {
        val cancel = MotionEvent.obtain(event)
        cancel.action = MotionEvent.ACTION_CANCEL
        super.dispatchTouchEvent(cancel)
        cancel.recycle()
    }

    override fun dispatchTouchEvent(event: MotionEvent): Boolean {
        if (event.actionMasked == MotionEvent.ACTION_DOWN) {
            finishGesture()
            if (!interactive || !clip.contains(event.x.toInt(), event.y.toInt())) return false
            onInput()
            if (!configuring) {
                down = MotionEvent.obtain(event)
                postDelayed(hold, 360L) // Match the host grid's hold delay.
            }
        }
        val start = down
        if (event.pointerCount > 1) removeCallbacks(hold)
        if (start != null && !scrolling && event.actionMasked == MotionEvent.ACTION_MOVE) {
            val dx = abs(event.rawX - start.rawX)
            val dy = abs(event.rawY - start.rawY)
            if (dx > slop || dy > slop) {
                removeCallbacks(hold)
                // Before a long press only hand off vertical scrolling. After it,
                // replay the original contact so the same finger can move the tile.
                if (held || dy > dx) {
                    if (!held) cancelChild(event)
                    scrolling = true
                    forwardToHost(start)
                }
            }
        }
        val handled = if (scrolling) {
            forwardToHost(event)
            true
        } else held || super.dispatchTouchEvent(event)
        if (event.actionMasked == MotionEvent.ACTION_UP || event.actionMasked == MotionEvent.ACTION_CANCEL) finishGesture()
        return handled
    }

    private fun finishGesture() {
        removeCallbacks(hold)
        held = false
        down?.recycle()
        down = null
        scrolling = false
    }

    override fun onDetachedFromWindow() {
        finishGesture()
        super.onDetachedFromWindow()
    }
}
