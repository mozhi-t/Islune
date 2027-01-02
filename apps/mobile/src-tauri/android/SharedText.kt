package io.github.mozhit.islune.mobile

// Same UTF-8 limit as the shared capture_create command. Do not truncate a
// document without telling the sender, or keep content in preferences.
internal data class SharedText(
    val text: String,
    val tooLarge: Boolean = false,
    val overflow: Boolean = false
) {
    companion object {
        private const val MAX_BYTES = 128 * 1024

        fun from(value: CharSequence?): SharedText? {
            if (value == null || value.isBlank()) return null
            if (value.length > MAX_BYTES) return SharedText("", true)
            val text = value.toString()
            return if (text.toByteArray().size <= MAX_BYTES) SharedText(text) else SharedText("", true)
        }
    }
}

// Keep initial intents only until the trusted WebView subscribes. New intents
// are normally drained immediately. Report overflow once per cold start.
internal class PendingShares {
    private val items = ArrayDeque<SharedText>()

    fun add(value: CharSequence?) {
        if (items.size > 8) return
        val share = SharedText.from(value) ?: return
        items.addLast(if (items.size < 8) share else SharedText("", overflow = true))
    }

    fun take(): SharedText? = items.removeFirstOrNull()
}
