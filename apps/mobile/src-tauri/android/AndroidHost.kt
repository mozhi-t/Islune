package io.github.mozhit.islune.mobile

import android.app.Activity
import android.content.Intent
import android.graphics.Color
import android.graphics.RectF
import android.net.Uri
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import android.view.MotionEvent
import android.view.View
import android.view.animation.PathInterpolator
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.ActivityResult
import androidx.appcompat.app.AppCompatActivity
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import app.tauri.annotation.ActivityCallback
import app.tauri.annotation.Command
import app.tauri.annotation.InvokeArg
import app.tauri.annotation.TauriPlugin
import app.tauri.plugin.Channel
import app.tauri.plugin.Invoke
import app.tauri.plugin.JSObject
import app.tauri.plugin.Plugin
import java.io.ByteArrayInputStream
import java.io.File
import java.security.KeyStore
import java.security.MessageDigest
import java.util.concurrent.Executors
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import kotlin.math.roundToInt
import org.json.JSONObject

@InvokeArg
internal class PluginBounds {
    var left = 0.0
    var top = 0.0
    var width = 0.0
    var height = 0.0
    var scale = 1.0
    var shown = false
    var dock: PluginDockBounds? = null
    var visible = false
    var direction = 0
    var vertical = false
    var reduced = false
}

@InvokeArg
internal class PluginDockBounds {
    var left = 0.0
    var top = 0.0
    var width = 0.0
    var height = 0.0
    var bottomInset = 0.0
}

@InvokeArg
internal class PluginPage {
    lateinit var id: String
    lateinit var origin: String
    lateinit var root: String
    lateinit var entry: String
    lateinit var bounds: PluginBounds
    lateinit var channel: Channel
}

@InvokeArg
internal class PluginPosition {
    lateinit var id: String
    lateinit var bounds: PluginBounds
}

@InvokeArg
internal class BackListener {
    lateinit var channel: Channel
}

@TauriPlugin
class AndroidHost(private val activity: Activity) : Plugin(activity) {
    private lateinit var trusted: WebView
    private var plugin: WebView? = null
    private var session: String? = null
    private var pluginInput = false
    private var paneVisible = false
    private var paneWantsInput = false
    private var paneAnimating = false
    private val paneDock = RectF()
    private var paneDockInset = 0.0
    private var forwarding = false
    private var back: OnBackPressedCallback? = null
    private var activityEvents: Channel? = null
    private val io = Executors.newSingleThreadExecutor()
    private val preferences = activity.getSharedPreferences("islune-keystore", Activity.MODE_PRIVATE)

    override fun load(webView: WebView) {
        trusted = webView
        webView.setBackgroundColor(Color.TRANSPARENT)
        (activity as MainActivity).pluginHost = this
    }

    private fun ui(invoke: Invoke, action: () -> Unit) = activity.runOnUiThread {
        try { action() } catch (error: Exception) { invoke.reject("Android 界面操作失败", error) }
    }

    private fun background(invoke: Invoke, action: () -> Unit) {
        io.execute {
            try { action() } catch (error: Exception) { invoke.reject("Android 文件或凭据操作失败", error) }
        }
    }

    private fun secretKey(create: Boolean): SecretKey {
        val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        val present = store.getKey(KEY_ALIAS, null) as? SecretKey
        if (present != null) return present
        check(create && preferences.all.isEmpty()) { "Keystore key missing" }
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").run {
            init(KeyGenParameterSpec.Builder(KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build())
            generateKey()
        }
    }

    private fun preferenceKey(name: String): String = Base64.encodeToString(
        MessageDigest.getInstance("SHA-256").digest(name.toByteArray()), Base64.NO_WRAP
    )

    @Command
    fun readSecret(invoke: Invoke) = background(invoke) {
        val name = invoke.getArgs().getString("name")
        val stored = preferences.getString(preferenceKey(name), null)
        val result = JSObject()
        if (stored != null) {
            val bytes = Base64.decode(stored, Base64.NO_WRAP)
            check(bytes.size >= 28)
            val plain = Cipher.getInstance("AES/GCM/NoPadding").run {
                init(Cipher.DECRYPT_MODE, secretKey(false), GCMParameterSpec(128, bytes.copyOfRange(0, 12)))
                updateAAD(name.toByteArray())
                doFinal(bytes, 12, bytes.size - 12)
            }
            result.put("value", plain.toString(Charsets.UTF_8))
            plain.fill(0)
        }
        invoke.resolve(result)
    }

    @Command
    fun writeSecret(invoke: Invoke) = background(invoke) {
        val args = invoke.getArgs()
        val name = args.getString("name")
        val plain = args.getString("value").toByteArray()
        val encrypted = try {
            Cipher.getInstance("AES/GCM/NoPadding").run {
                init(Cipher.ENCRYPT_MODE, secretKey(true))
                check(iv.size == 12)
                updateAAD(name.toByteArray())
                iv + doFinal(plain)
            }
        } finally { plain.fill(0) }
        check(preferences.edit().putString(preferenceKey(name), Base64.encodeToString(encrypted, Base64.NO_WRAP)).commit())
        invoke.resolve()
    }

    @Command
    fun removeSecret(invoke: Invoke) = background(invoke) {
        val name = invoke.getArgs().getString("name")
        check(preferences.edit().remove(preferenceKey(name)).commit())
        invoke.resolve()
    }

    @Command
    fun importFile(invoke: Invoke) = ui(invoke) {
        startActivityForResult(invoke, Intent(Intent.ACTION_OPEN_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "*/*"
        }, "importResult")
    }

    @ActivityCallback
    fun importResult(invoke: Invoke, result: ActivityResult) = background(invoke) {
        val uri = result.data?.data
        val picked = result.resultCode == Activity.RESULT_OK && uri != null
        if (picked) {
            val args = invoke.getArgs()
            val limit = args.getLong("limit")
            activity.contentResolver.openInputStream(uri!!).use { input ->
                checkNotNull(input)
                File(args.getString("path")).outputStream().use { output ->
                    val buffer = ByteArray(128 * 1024)
                    var total = 0L
                    while (true) {
                        val count = input.read(buffer)
                        if (count == -1) break
                        total += count
                        check(total <= limit) { "Import size exceeds limit" }
                        output.write(buffer, 0, count)
                    }
                }
            }
        }
        invoke.resolve(JSObject().put("picked", picked))
    }

    @Command
    fun exportFile(invoke: Invoke) = ui(invoke) {
        startActivityForResult(invoke, Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            type = "application/octet-stream"
            putExtra(Intent.EXTRA_TITLE, invoke.getArgs().getString("name"))
        }, "exportResult")
    }

    @ActivityCallback
    fun exportResult(invoke: Invoke, result: ActivityResult) = background(invoke) {
        val uri = result.data?.data
        val picked = result.resultCode == Activity.RESULT_OK && uri != null
        if (picked) {
            val target = requireNotNull(uri)
            try {
                val args = invoke.getArgs()
                activity.contentResolver.openOutputStream(target, "w").use { stream ->
                    val output = checkNotNull(stream)
                    if (args.has("value")) {
                        val bytes = args.getString("value").toByteArray()
                        try { output.write(bytes) } finally { bytes.fill(0) }
                    } else {
                        File(args.getString("path")).inputStream().use { input ->
                            input.copyTo(output, 128 * 1024)
                        }
                    }
                }
            } catch (error: Exception) {
                runCatching { android.provider.DocumentsContract.deleteDocument(activity.contentResolver, target) }
                throw error
            }
        }
        invoke.resolve(JSObject().put("picked", picked))
    }

    @Command
    fun clearCache(invoke: Invoke) = ui(invoke) {
        trusted.clearCache(true)
        plugin?.clearCache(true)
        invoke.resolve()
    }

    @Command
    fun listenBack(invoke: Invoke) = ui(invoke) {
        val channel = invoke.parseArgs(BackListener::class.java).channel
        val main = activity as MainActivity
        activityEvents = channel
        back?.remove()
        back = object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() { channel.send(JSObject()) }
        }.also { main.onBackPressedDispatcher.addCallback(main, it) }
        keyboardVisibilityChanged(main.keyboardVisible)
        invoke.resolve()
    }

    internal fun keyboardVisibilityChanged(visible: Boolean) {
        activityEvents?.send(JSObject().put("keyboardVisible", visible))
    }

    @Command
    fun finishTask(invoke: Invoke) = ui(invoke) {
        activity.moveTaskToBack(true)
        invoke.resolve()
    }

    private fun layout(bounds: PluginBounds): FrameLayout.LayoutParams {
        val parent = trusted.parent as FrameLayout
        val trustedPosition = IntArray(2).also(trusted::getLocationInWindow)
        val parentPosition = IntArray(2).also(parent::getLocationInWindow)
        val maxWidth = trusted.width.coerceAtLeast(1)
        val maxHeight = trusted.height.coerceAtLeast(1)
        val scale = bounds.scale.coerceIn(0.5, 10.0)
        val left = (bounds.left * scale).roundToInt().coerceIn(0, maxWidth - 1)
        val top = (bounds.top * scale).roundToInt().coerceIn(0, maxHeight - 1)
        val width = (bounds.width * scale).roundToInt().coerceIn(1, maxWidth - left)
        val height = (bounds.height * scale).roundToInt().coerceIn(1, maxHeight - top)
        return FrameLayout.LayoutParams(width, height).apply {
            leftMargin = trustedPosition[0] - parentPosition[0] - parent.paddingLeft + left
            topMargin = trustedPosition[1] - parentPosition[1] - parent.paddingTop + top
        }
    }

    private fun setInput(shown: Boolean) {
        pluginInput = shown
        plugin?.importantForAccessibility = if (shown) View.IMPORTANT_FOR_ACCESSIBILITY_AUTO else View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
    }

    private fun dockInsetScript() = "globalThis.__isluneSetDockInset?.($paneDockInset)"

    private fun updateDock(view: WebView, bounds: PluginBounds) {
        val dock = bounds.dock
        if (dock == null) {
            paneDock.setEmpty()
        } else {
            val scale = bounds.scale.coerceIn(0.5, 10.0)
            paneDock.set(
                (dock.left * scale).toFloat(),
                (dock.top * scale).toFloat(),
                ((dock.left + dock.width) * scale).toFloat(),
                ((dock.top + dock.height) * scale).toFloat()
            )
        }
        val inset = dock?.bottomInset ?: 0.0
        if (paneDockInset != inset) {
            paneDockInset = inset
            view.evaluateJavascript(dockInsetScript(), null)
        }
    }

    private fun presentPane(view: WebView, bounds: PluginBounds) {
        updateDock(view, bounds)
        paneWantsInput = bounds.shown
        if (paneVisible == bounds.visible) {
            setInput(paneVisible && !paneAnimating && paneWantsInput)
            return
        }
        paneVisible = bounds.visible
        paneAnimating = true
        setInput(false)
        view.animate().cancel()
        val density = activity.resources.displayMetrics.density
        val direction = bounds.direction.coerceIn(-1, 1)
        val horizontal = if (bounds.reduced || bounds.vertical) 0f else 14f * density * direction
        val vertical = if (bounds.reduced || !bounds.vertical) 0f else 24f * density * direction
        if (bounds.visible && (bounds.vertical || view.alpha <= 0.01f)) {
            view.translationX = horizontal
            view.translationY = 0f
        }
        view.animate()
            .alpha(if (bounds.visible) 1f else 0f)
            .translationX(if (bounds.visible) 0f else -horizontal)
            .translationY(if (bounds.visible) 0f else -vertical)
            .setDuration(if (bounds.reduced) 90L else 190L)
            .setInterpolator(PathInterpolator(0.23f, 1f, 0.32f, 1f))
            .withEndAction {
                if (plugin === view && paneVisible == bounds.visible) {
                    paneAnimating = false
                    setInput(paneVisible && paneWantsInput)
                }
            }
            .start()
    }

    fun dispatchPluginTouch(event: MotionEvent): Boolean {
        val view = plugin ?: return false
        val location = IntArray(2).also(view::getLocationOnScreen)
        if (event.actionMasked == MotionEvent.ACTION_DOWN) {
            val x = event.rawX - location[0]
            val y = event.rawY - location[1]
            forwarding = pluginInput && x >= 0 && x < view.width && y >= 0 && y < view.height &&
                !paneDock.contains(x, y)
        }
        if (!forwarding) return false
        val copy = MotionEvent.obtain(event)
        copy.offsetLocation(event.rawX - event.x - location[0], event.rawY - event.y - location[1])
        view.dispatchTouchEvent(copy)
        copy.recycle()
        if (event.actionMasked == MotionEvent.ACTION_UP || event.actionMasked == MotionEvent.ACTION_CANCEL) forwarding = false
        return true
    }

    private fun destroyPane() {
        val webView = plugin
        plugin = null
        session = null
        forwarding = false
        pluginInput = false
        paneVisible = false
        paneWantsInput = false
        paneAnimating = false
        paneDock.setEmpty()
        paneDockInset = 0.0
        if (webView != null) {
            webView.animate().cancel()
            (webView.parent as? FrameLayout)?.removeView(webView)
            webView.stopLoading()
            webView.destroy()
        }
    }

    @Command
    fun showPlugin(invoke: Invoke) = ui(invoke) {
        val args = invoke.parseArgs(PluginPage::class.java)
        check(WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER))
        check(WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT))
        val parent = trusted.parent as FrameLayout
        val root = File(args.root).canonicalFile
        val origin = Uri.parse(args.origin)
        destroyPane()
        val view = WebView(activity)
        try {
            view.setBackgroundColor(Color.WHITE)
            // Keep it attached and drawable behind the host's opaque skeleton.
            view.alpha = 0.01f
            view.settings.javaScriptEnabled = true
            view.settings.allowContentAccess = false
            view.settings.allowFileAccess = false
            view.settings.javaScriptCanOpenWindowsAutomatically = false
            view.settings.setSupportMultipleWindows(false)
            view.settings.mixedContentMode = android.webkit.WebSettings.MIXED_CONTENT_NEVER_ALLOW
            view.webViewClient = object : WebViewClient() {
                private var reported = false

                private fun report(status: String) {
                    if (reported || plugin !== view || session != args.id) return
                    reported = true
                    args.channel.send(JSObject().put("session", args.id).put("load", status))
                }

                override fun onPageFinished(webView: WebView, url: String) {
                    if (reported || !sameOrigin(Uri.parse(url), origin)) return
                    webView.evaluateJavascript(dockInsetScript()) {
                        if (reported || plugin !== webView || session != args.id) return@evaluateJavascript
                        webView.postVisualStateCallback(0L, object : WebView.VisualStateCallback() {
                            override fun onComplete(requestId: Long) = report("ready")
                        })
                    }
                }

                override fun onReceivedError(webView: WebView, request: WebResourceRequest, error: WebResourceError) {
                    if (request.isForMainFrame) report("error")
                }

                override fun onReceivedHttpError(webView: WebView, request: WebResourceRequest, response: WebResourceResponse) {
                    if (request.isForMainFrame) report("error")
                }

                override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest): Boolean =
                    !request.isForMainFrame || !sameOrigin(request.url, origin)

                override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse =
                    if (request.method != "GET" || !sameOrigin(request.url, origin)) denied()
                    else if (request.url.encodedPath.orEmpty().startsWith(FONT_ASSET_PREFIX)) sharedFont(request.url)
                    else asset(root, request.url)
            }
            WebViewCompat.addWebMessageListener(view, "isluneNative", setOf(args.origin)) { _, message, source, main, _ ->
                if (main && sameOrigin(source, origin) && session == args.id) {
                    val raw = message.data
                    if (raw != null && raw.toByteArray().size <= 1024 * 1024) {
                        runCatching {
                            args.channel.send(JSObject().put("session", args.id).put("request", JSONObject(raw)))
                        }
                    }
                }
            }
            WebViewCompat.addDocumentStartJavaScript(view, BRIDGE_SCRIPT, setOf(args.origin))
            parent.addView(view, parent.indexOfChild(trusted), layout(args.bounds))
            plugin = view
            session = args.id
            presentPane(view, args.bounds)
            val url = args.entry.split('/').fold(origin.buildUpon()) { builder, part -> builder.appendPath(part) }.build()
            view.loadUrl(url.toString())
            invoke.resolve()
        } catch (error: Exception) {
            if (plugin == view) destroyPane() else view.destroy()
            throw error
        }
    }

    @Command
    fun positionPlugin(invoke: Invoke) = ui(invoke) {
        val args = invoke.parseArgs(PluginPosition::class.java)
        if (session == args.id) {
            plugin?.let { view ->
                val next = layout(args.bounds)
                val current = view.layoutParams as FrameLayout.LayoutParams
                if (current.width != next.width || current.height != next.height ||
                    current.leftMargin != next.leftMargin || current.topMargin != next.topMargin) {
                    view.layoutParams = next
                }
                presentPane(view, args.bounds)
            }
        }
        invoke.resolve()
    }

    @Command
    fun hidePlugin(invoke: Invoke) = ui(invoke) {
        if (session == invoke.getArgs().getString("id")) destroyPane()
        invoke.resolve()
    }

    @Command
    fun pluginReply(invoke: Invoke) = ui(invoke) {
        val payload = invoke.getArgs()
        if (session == payload.getString("session")) {
            plugin?.evaluateJavascript("globalThis.__isluneReply?.(JSON.parse(${JSONObject.quote(payload.toString())}))", null)
        }
        invoke.resolve()
    }

    override fun onDestroy(activity: AppCompatActivity) {
        destroyPane()
        back?.remove()
        activityEvents = null
        io.shutdown()
    }

    private fun sharedFont(url: Uri): WebResourceResponse {
        val filename = url.encodedPath.orEmpty().removePrefix(FONT_ASSET_PREFIX)
        val mime = when {
            filename == "harmonyos-sans.css" -> "text/css"
            FONT_FILENAME.matches(filename) -> "font/ttf"
            else -> return denied()
        }
        return try {
            val stream = activity.assets.open(FONT_ASSET_PREFIX.trimStart('/') + filename)
            WebResourceResponse(mime, if (mime == "text/css") "UTF-8" else null, 200, "OK", headers, stream)
        } catch (_: java.io.IOException) { denied() }
    }

    companion object {
        private const val KEY_ALIAS = "islune-vault-secrets-v1"
        private const val FONT_ASSET_PREFIX = "/islune-host/fonts/"
        private val FONT_FILENAME = Regex("HarmonyOS_Sans_[A-Za-z_]+\\.ttf")
        private const val CSP = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'none'; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'"
        private val headers = mapOf("Content-Security-Policy" to CSP, "X-Content-Type-Options" to "nosniff", "Cache-Control" to "no-store")
        private val mimeTypes = mapOf(
            "html" to "text/html", "js" to "text/javascript", "mjs" to "text/javascript", "css" to "text/css",
            "json" to "application/json", "svg" to "image/svg+xml", "png" to "image/png", "jpg" to "image/jpeg",
            "jpeg" to "image/jpeg", "webp" to "image/webp", "woff2" to "font/woff2", "woff" to "font/woff"
        )

        private fun sameOrigin(value: Uri, origin: Uri): Boolean =
            value.scheme == "https" && value.host == origin.host && value.userInfo == null && value.port in listOf(-1, 443)

        private fun denied() = WebResourceResponse("text/plain", "UTF-8", 403, "Forbidden", headers, ByteArrayInputStream(ByteArray(0)))

        private fun asset(root: File, url: Uri): WebResourceResponse = try {
            val file = File(root, url.path.orEmpty().trimStart('/')).canonicalFile
            val mime = mimeTypes[file.extension.lowercase()]
            if (mime == null || !file.path.startsWith(root.path + File.separator) || !file.isFile || file.length() > 16L * 1024 * 1024) {
                denied()
            } else {
                WebResourceResponse(mime, if (mime.startsWith("text/")) "UTF-8" else null, 200, "OK", headers, file.inputStream())
            }
        } catch (_: Exception) { denied() }

        private val BRIDGE_SCRIPT = """
            (() => {
              if (top !== self) return;
              Object.defineProperty(globalThis, '__isluneSetDockInset', {value: (inset) => {
                document.documentElement.style.setProperty('--islune-dock-inset', inset + 'px');
              }});
              document.addEventListener('DOMContentLoaded', () => {
                const spacer = document.createElement('islune-dock-spacer');
                spacer.setAttribute('aria-hidden', 'true');
                spacer.style.cssText = 'display:block;block-size:var(--islune-dock-inset,0px);flex:none;grid-column:1/-1;pointer-events:none';
                document.body.append(spacer);
              }, {once: true});
              const send = isluneNative.postMessage.bind(isluneNative);
              const pending = new Map();
              let next = 0;
              Object.defineProperty(globalThis, '__isluneReply', {value: ({id, value, error}) => {
                const request = pending.get(id);
                if (!request) return;
                clearTimeout(request.timer);
                pending.delete(id);
                if (error) request.reject(Object.assign(new Error(error.message), {code: error.code}));
                else request.resolve(value);
              }});
              Object.defineProperty(globalThis, 'IsluneHost', {value: Object.freeze({invoke(entrypoint, payload = {}) {
                return new Promise((resolve, reject) => {
                  if (pending.size >= 4) { reject(new Error('插件请求过于频繁')); return; }
                  const id = ++next;
                  const message = JSON.stringify({id, entrypoint, payload});
                  if (new TextEncoder().encode(message).length > 1048576) { reject(new Error('插件请求过大')); return; }
                  const timer = setTimeout(() => { pending.delete(id); reject(new Error('插件未及时响应')); }, 15000);
                  pending.set(id, {resolve, reject, timer});
                  try { send(message); } catch (error) { pending.delete(id); clearTimeout(timer); reject(error); }
                });
              }})});
            })();
        """.trimIndent()
    }
}
