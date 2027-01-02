package io.github.mozhit.islune.mobile

/** Only used on the UI thread. Focus and resume can arrive in either order. */
internal class RelaunchGate {
    private var pending = false

    fun request() {
        pending = true
    }

    fun launchIfReady(resumed: Boolean, focused: Boolean, launch: () -> Unit) {
        if (!pending || !resumed || !focused) return
        pending = false
        launch()
    }
}
