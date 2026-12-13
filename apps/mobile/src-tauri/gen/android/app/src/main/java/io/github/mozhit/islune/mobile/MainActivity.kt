package io.github.mozhit.islune.mobile

import android.os.Bundle
import android.view.MotionEvent
import android.view.ViewGroup
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

class MainActivity : TauriActivity() {
  internal var pluginHost: AndroidHost? = null
  internal var keyboardVisible = false
    private set

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    val content = findViewById<ViewGroup>(android.R.id.content)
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
    pluginHost?.dispatchPluginTouch(event) == true || super.dispatchTouchEvent(event)
}
