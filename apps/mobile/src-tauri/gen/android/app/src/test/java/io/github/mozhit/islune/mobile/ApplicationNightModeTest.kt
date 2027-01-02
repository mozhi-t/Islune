package io.github.mozhit.islune.mobile

import android.app.UiModeManager
import org.junit.Assert.assertEquals
import org.junit.Test

class ApplicationNightModeTest {
    @Test
    fun explicitThemesOverrideTheSystemSplash() {
        assertEquals(UiModeManager.MODE_NIGHT_YES, applicationNightMode(true, false))
        assertEquals(UiModeManager.MODE_NIGHT_NO, applicationNightMode(false, false))
    }

    @Test
    fun systemModeClearsBothPreviousOverrides() {
        assertEquals(UiModeManager.MODE_NIGHT_AUTO, applicationNightMode(true, true))
        assertEquals(UiModeManager.MODE_NIGHT_AUTO, applicationNightMode(false, true))
    }
}
