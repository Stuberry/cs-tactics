package app.cs2tactics.mobile

import android.os.Bundle
import android.view.View
import android.webkit.WebView
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat

class MainActivity : TauriActivity() {
  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    // Register after Tauri's default callback. Keep the task alive at the map root.
    webView.post {
      onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
        private var handling = false
        override fun handleOnBackPressed() {
          if (handling) return
          handling = true
          webView.evaluateJavascript(
            "window.dispatchEvent(new Event('cs2-mobile-back', { cancelable: true }))"
          ) { unhandled ->
            handling = false
            if (unhandled == "true" && !isFinishing) moveTaskToBack(true)
          }
        }
      })
    }
  }

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)

    // Some WebViews report zero CSS safe-area insets in edge-to-edge mode.
    // Size the entire WebView to the usable area, including in landscape.
    val content = findViewById<View>(android.R.id.content)
    ViewCompat.setOnApplyWindowInsetsListener(content) { root, insets ->
      val bars = insets.getInsets(
        WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout() or
          WindowInsetsCompat.Type.ime()
      )
      root.setPadding(bars.left, bars.top, bars.right, bars.bottom)
      // Child WebViews must not apply the same space again.
      WindowInsetsCompat.CONSUMED
    }
    ViewCompat.requestApplyInsets(content)
  }
}
