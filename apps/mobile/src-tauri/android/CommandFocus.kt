package io.github.mozhit.islune.mobile

/**
 * A user command may focus a nested editor after the shell has closed search.
 * Only allow the next interactive page to claim focus, and its first editable
 * input connection to open the keyboard. All calls are on the UI thread.
 */
internal class CommandFocus(private val now: () -> Long) {
    private var pending = false
    private var expiresAt = 0L

    fun request() {
        pending = true
        expiresAt = now() + 3_000
    }

    fun takeFocus(): Boolean {
        if (!pending) return false
        pending = false
        return now() < expiresAt
    }

    fun takeEditor(): Boolean {
        if (pending || now() >= expiresAt) return false
        expiresAt = 0L
        return true
    }

    fun cancel() {
        pending = false
        expiresAt = 0L
    }
}
