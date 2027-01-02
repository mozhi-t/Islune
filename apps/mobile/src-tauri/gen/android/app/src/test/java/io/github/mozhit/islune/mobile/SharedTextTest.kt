package io.github.mozhit.islune.mobile

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class SharedTextTest {
    @Test
    fun preservesFormattingAndDropsBlankShares() {
        assertNull(SharedText.from(null))
        assertNull(SharedText.from("  \n "))
        assertEquals(SharedText(" 两行\n文字 "), SharedText.from(" 两行\n文字 "))
    }

    @Test
    fun handlesTheCaptureByteLimitBeforeSendingToTheWebView() {
        val exact = "x".repeat(128 * 1024)
        assertEquals(SharedText(exact), SharedText.from(exact))
        assertEquals(SharedText("", true), SharedText.from(exact + "x"))
        assertEquals(SharedText("", true), SharedText.from("中".repeat(50_000)))
    }

    @Test
    fun coldStartRetainsSharesInOrderWithoutUnboundedBuffering() {
        val pending = PendingShares()
        pending.add("  ")
        repeat(12) { pending.add("文字$it") }
        repeat(8) { assertEquals(SharedText("文字$it"), pending.take()) }
        assertEquals(SharedText("", overflow = true), pending.take())
        assertNull(pending.take())
        pending.add("新内容")
        assertEquals(SharedText("新内容"), pending.take())
    }
}
