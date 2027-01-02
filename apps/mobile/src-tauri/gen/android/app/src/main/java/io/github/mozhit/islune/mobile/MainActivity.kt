package io.github.mozhit.islune.mobile

import android.app.UiModeManager
import android.content.Intent
import android.content.res.Configuration
import android.graphics.Color
import android.graphics.drawable.ColorDrawable
import android.graphics.drawable.LayerDrawable
import android.os.Build
import android.os.Bundle
import android.os.SystemClock
import android.util.Log
import android.view.Gravity
import android.view.InputDevice
import android.view.MotionEvent
import android.view.ViewGroup
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.lifecycle.Lifecycle

// MODE_NIGHT_AUTO clears the per-package override. Do not save the current system
// color as an explicit preference or future system switches stop reaching WebView.
internal fun applicationNightMode(dark: Boolean, followSystem: Boolean) = when {
  followSystem -> UiModeManager.MODE_NIGHT_AUTO
  dark -> UiModeManager.MODE_NIGHT_YES
  else -> UiModeManager.MODE_NIGHT_NO
}

class MainActivity : TauriActivity() {
  // A pairing can finish while the source device is still showing the
  // approval screen. Android silently blocks background activity launches.
  // Keep the request across recreation, but never across a process restart.
  private companion object {
    val relaunch = RelaunchGate()
  }

  internal fun requestRelaunch() {
    relaunch.request()
    relaunchIfVisible()
  }

  private fun relaunchIfVisible() {
    if (isFinishing || isDestroyed) return
    relaunch.launchIfReady(
      resumed = lifecycle.currentState.isAtLeast(Lifecycle.State.RESUMED),
      focused = hasWindowFocus()
    ) {
      startActivity(Intent(this, RelaunchActivity::class.java)
        .putExtra("previousProcess", android.os.Process.myPid()))
    }
  }

  override fun onPostResume() {
    super.onPostResume()
    relaunchIfVisible()
  }

  override fun onWindowFocusChanged(hasFocus: Boolean) {
    super.onWindowFocusChanged(hasFocus)
    if (hasFocus) relaunchIfVisible()
  }

  internal var pluginHost: AndroidHost? = null
  internal var keyboardVisible = false
    private set

  internal var finishNotificationRequest: (() -> Unit)? = null
  internal val notificationPermission = registerForActivityResult(
    androidx.activity.result.contract.ActivityResultContracts.RequestPermission()
  ) {
    finishNotificationRequest?.invoke()
    finishNotificationRequest = null
  }

  // A new task can receive a link before the trusted webview has registered its
  // listener. Clear the intent immediately so it is never replayed on rotation.
  private var invitation: String? = null
  private var receivedAt = 0L

  internal var openNotifications = false

  internal val pendingShares = PendingShares()

  private fun receiveIntent(intent: Intent?) {
    if (intent?.action == Intent.ACTION_SEND && intent.type == "text/plain") {
      val value = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)
      intent.removeExtra(Intent.EXTRA_TEXT)
      intent.clipData = null
      intent.action = null
      pendingShares.add(value)
      pluginHost?.dispatchSharedText()
      return
    }
    if (intent?.action == ReminderAlarms.OPEN) {
      intent.action = null
      openNotifications = true
      pluginHost?.dispatchInbox()
      return
    }
    if (intent?.action != Intent.ACTION_VIEW) return
    val link = intent.dataString ?: return
    intent.data = null
    if (link.length !in 1..2048 || !link.startsWith("islune://sync/clone/v1/")) return
    receivedAt = SystemClock.elapsedRealtime()
    invitation = link
    pluginHost?.dispatchInvitation()
  }

  internal fun takeInvitation(): String? {
    val link = invitation
    invitation = null
    return link?.takeIf { SystemClock.elapsedRealtime() - receivedAt < 600_000 }
  }

  override fun onNewIntent(intent: Intent) {
    receiveIntent(intent)
    super.onNewIntent(intent)
  }

  // The encrypted workspace may still be locked at first paint. Cache only an explicit
  // light/dark override, never the resolved value of the system preference.
  private val appearance by lazy { getSharedPreferences("islune-appearance", MODE_PRIVATE) }
  private var appliedNightMode: Int? = null
  internal var darkBars = false
    private set
  internal val pageColor: Int
    get() = if (darkBars) Color.rgb(24, 26, 31) else Color.WHITE

  private fun applyBars(dark: Boolean) {
    darkBars = dark
    val content = findViewById<ViewGroup>(android.R.id.content)
    // Insets are padding on this container, outside both WebViews.
    content.setBackgroundColor(pageColor)
    WindowCompat.getInsetsController(window, content).apply {
      isAppearanceLightStatusBars = !dark
      isAppearanceLightNavigationBars = !dark
    }
  }

  // The transparent host WebView may take a few frames to draw after the system splash.
  // Painting the background leaves input and any WebView error page accessible.
  private fun showLaunchIcon(content: ViewGroup) {
    val icon = getDrawable(R.mipmap.ic_launcher) ?: return
    val size = (72 * resources.displayMetrics.density).toInt()
    content.background = LayerDrawable(arrayOf(ColorDrawable(pageColor), icon)).apply {
      setLayerGravity(1, Gravity.CENTER)
      setLayerSize(1, size, size)
    }
  }

  internal fun clearLaunchIcon() {
    val content = findViewById<ViewGroup>(android.R.id.content)
    if (content.background is LayerDrawable) content.setBackgroundColor(pageColor)
  }

  internal fun updateBars(dark: Boolean, followSystem: Boolean) {
    applyBars(dark)
    val edit = appearance.edit()
    if (followSystem) edit.remove("dark") else edit.putBoolean("dark", dark)
    edit.apply()
    // Android draws its own splash before onCreate. Set only the application mode,
    // leaving the device preference and other apps untouched.
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
      val mode = applicationNightMode(dark, followSystem)
      if (mode == appliedNightMode) return
      try {
        getSystemService(UiModeManager::class.java)?.setApplicationNightMode(mode)
        appliedNightMode = mode
      } catch (error: RuntimeException) {
        Log.w("Islune", "Could not update the system splash theme", error)
      }
    }
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    receiveIntent(intent)
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    val systemDark = (resources.configuration.uiMode and Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
    applyBars(appearance.getBoolean("dark", systemDark))
    val content = findViewById<ViewGroup>(android.R.id.content)
    showLaunchIcon(content)
    ViewCompat.setOnApplyWindowInsetsListener(content) { view, insets ->
      val safe = insets.getInsets(WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout())
      val keyboard = insets.getInsets(WindowInsetsCompat.Type.ime())
      val visible = insets.isVisible(WindowInsetsCompat.Type.ime())
      if (keyboardVisible != visible) {
        keyboardVisible = visible
        pluginHost?.keyboardVisibilityChanged(visible)
      }
      view.setPadding(safe.left, safe.top, safe.right, maxOf(safe.bottom, keyboard.bottom))
      WindowInsetsCompat.CONSUMED
    }
    ViewCompat.requestApplyInsets(content)
  }

  override fun dispatchTouchEvent(event: MotionEvent): Boolean =
    pluginHost?.dispatchPluginPointer(event) == true || super.dispatchTouchEvent(event)

  override fun dispatchGenericMotionEvent(event: MotionEvent): Boolean {
    if (event.actionMasked == MotionEvent.ACTION_SCROLL &&
      event.isFromSource(InputDevice.SOURCE_CLASS_POINTER) &&
      pluginHost?.dispatchPluginPointer(event) == true) return true
    return super.dispatchGenericMotionEvent(event)
  }
}
