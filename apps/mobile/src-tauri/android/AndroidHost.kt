package io.github.mozhit.islune.mobile

import android.app.Activity
import android.content.Intent
import android.graphics.Color
import android.graphics.RectF
import android.net.Uri
import android.os.SystemClock
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import android.view.MotionEvent
import android.view.View
import android.view.animation.PathInterpolator
import android.view.inputmethod.EditorInfo
import android.view.inputmethod.InputConnection
import android.webkit.WebResourceError
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.ActivityResult
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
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
    var active = false
    var shown = false
    var clipTop = 0.0
    var clipBottom = 0.0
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
    var route = "/"
    var settings = ""
    var widget = ""
    var configureWidget = false
    var embedded = false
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
    private val widgets = mutableMapOf<String, DashboardWidget>()
    private var plugin: WebView? = null
    private var paneTop = 0f
    private val pages = mutableMapOf<String, WebView>()
    private var paneActive = false
    private var pluginInput = false
    private val commandFocus = CommandFocus(SystemClock::elapsedRealtime)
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

    @Command
    fun appInfo(invoke: Invoke) {
        val releaseId = invoke.getArgs().getString("releaseId")
        invoke.resolve(
            JSObject()
                .put("versionName", BuildConfig.VERSION_NAME)
                .put("separateInstall", BuildConfig.APPLICATION_ID != releaseId)
        )
    }

    @Command
    fun systemBars(invoke: Invoke) = ui(invoke) {
        val main = activity as MainActivity
        val args = invoke.getArgs()
        main.clearLaunchIcon()
        if (!args.isNull("dark")) {
            main.updateBars(args.getBoolean("dark"), args.optBoolean("followSystem"))
        }
        invoke.resolve(JSObject().put("dark", main.darkBars))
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
            type = if (invoke.getArgs().optBoolean("images")) "image/*" else "*/*"
            if ((invoke.getArgs().optJSONArray("paths")?.length() ?: 0) > 1) {
                putExtra(Intent.EXTRA_ALLOW_MULTIPLE, true)
            }
        }, "importResult")
    }

    private fun displayName(uri: Uri) = runCatching {
        val column = android.provider.OpenableColumns.DISPLAY_NAME
        activity.contentResolver.query(uri, arrayOf(column), null, null, null)?.use {
            if (it.moveToFirst()) it.getString(0) else null
        }
    }.getOrNull()

    @ActivityCallback
    fun importResult(invoke: Invoke, result: ActivityResult) = background(invoke) {
        val data = result.data
        val args = invoke.getArgs()
        val paths = args.optJSONArray("paths")
        val clips = data?.clipData
        val uris = when {
            result.resultCode != Activity.RESULT_OK -> emptyList()
            paths != null && clips != null -> {
                if (clips.itemCount > paths.length()) {
                    invoke.reject("一次最多选择 ${paths.length()} 个文件")
                    return@background
                }
                (0 until clips.itemCount).map { requireNotNull(clips.getItemAt(it).uri) }
            }
            else -> listOfNotNull(data?.data)
        }
        val names = org.json.JSONArray()
        var remaining = args.getLong("limit")
        for ((index, source) in uris.withIndex()) {
            val path = paths?.getString(index) ?: args.getString("path")
            copyDocument(source, JSONObject().put("path", path).put("limit", remaining))
            remaining -= File(path).length()
            names.put(DocumentNames.forImport(displayName(source) ?: "document.txt"))
        }
        invoke.resolve(JSObject().put("picked", uris.isNotEmpty())
            .put("name", names.optString(0)).put("names", names))
    }

    private fun copyDocument(uri: Uri, args: JSONObject) {
        check(uri.scheme == "content")
        val limit = args.getLong("limit")
        activity.contentResolver.openInputStream(uri).use { input ->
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

    // Rust clients use the same system trust anchors as this application.
    // Never accept roots supplied by a plugin, a backup, or a storage provider.
    @Command
    fun systemTrustAnchors(invoke: Invoke) = background(invoke) {
        val factory = javax.net.ssl.TrustManagerFactory.getInstance(
            javax.net.ssl.TrustManagerFactory.getDefaultAlgorithm()
        )
        factory.init(null as KeyStore?)
        val roots = org.json.JSONArray()
        for (manager in factory.trustManagers.filterIsInstance<javax.net.ssl.X509TrustManager>()) {
            for (certificate in manager.acceptedIssuers) {
                roots.put(Base64.encodeToString(certificate.encoded, Base64.NO_WRAP))
            }
        }
        invoke.resolve(JSObject().put("certificates", roots))
    }

    @Command
    fun applicationSettings(invoke: Invoke) = ui(invoke) {
        // Let Android own the storage screen and its final confirmation. The
        // renderer cannot clear user data or choose another app's package.
        val intent = Intent(
            android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
            Uri.fromParts("package", activity.packageName, null)
        )
        try {
            activity.startActivity(intent)
            invoke.resolve(JSObject().put("opened", true))
        } catch (_: android.content.ActivityNotFoundException) {
            invoke.resolve(JSObject().put("opened", false))
        }
    }

    @Command
    fun openUrl(invoke: Invoke) = ui(invoke) {
        val uri = Uri.parse(invoke.getArgs().getString("url"))
        check(uri.scheme in setOf("https", "http") && !uri.host.isNullOrBlank())
        activity.startActivity(Intent(Intent.ACTION_VIEW, uri).addCategory(Intent.CATEGORY_BROWSABLE))
        invoke.resolve()
    }

    @Command
    fun clipboardImage(invoke: Invoke) = ui(invoke) {
        check(activity.hasWindowFocus())
        val clip = activity.getSystemService(android.content.ClipboardManager::class.java).primaryClip
        val uri = clip?.takeIf { it.itemCount > 0 }?.getItemAt(0)?.uri
        if (uri?.scheme != "content") {
            invoke.resolve(JSObject())
            return@ui
        }
        background(invoke) {
            val extension = when (activity.contentResolver.getType(uri)) {
                "image/jpeg" -> "jpg"
                "image/webp" -> "webp"
                "image/png" -> "png"
                "image/gif" -> "gif"
                else -> null
            }
            if (extension == null) invoke.resolve(JSObject())
            else {
                copyDocument(uri, invoke.getArgs())
                invoke.resolve(JSObject().put("name", "clipboard.$extension"))
            }
        }
    }

    @Command
    fun exportFile(invoke: Invoke) = ui(invoke) {
        startActivityForResult(invoke, Intent(Intent.ACTION_CREATE_DOCUMENT).apply {
            addCategory(Intent.CATEGORY_OPENABLE)
            val name = invoke.getArgs().getString("name")
            type = DocumentNames.exportType(name, invoke.getArgs().optBoolean("verifiedApk"))
            putExtra(Intent.EXTRA_TITLE, name)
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
    fun screenProtection(invoke: Invoke) = ui(invoke) {
        val flag = android.view.WindowManager.LayoutParams.FLAG_SECURE
        if (invoke.getArgs().getBoolean("enabled")) activity.window.addFlags(flag)
        else activity.window.clearFlags(flag)
        invoke.resolve()
    }

    @Command
    fun restartApp(invoke: Invoke) = ui(invoke) {
        (activity as MainActivity).requestRelaunch()
        invoke.resolve()
    }

    private val notifications get() = activity.getSystemService(android.app.NotificationManager::class.java)

    @Command
    fun notificationPermission(invoke: Invoke) = ui(invoke) {
        val main = activity as MainActivity
        fun result() = invoke.resolve(JSObject().put("enabled", notifications.areNotificationsEnabled())
            .put("exact", ReminderAlarms.exact(activity)))
        if (invoke.getArgs().optBoolean("exact") && !ReminderAlarms.exact(activity) && android.os.Build.VERSION.SDK_INT >= 31) {
            activity.startActivity(Intent(android.provider.Settings.ACTION_REQUEST_SCHEDULE_EXACT_ALARM,
                Uri.parse("package:" + activity.packageName)))
            result()
            return@ui
        }
        if (invoke.getArgs().optBoolean("request") && !notifications.areNotificationsEnabled()) {
            if (android.os.Build.VERSION.SDK_INT >= 33 &&
                activity.checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS) != android.content.pm.PackageManager.PERMISSION_GRANTED) {
                check(main.finishNotificationRequest == null)
                main.finishNotificationRequest = { result() }
                main.notificationPermission.launch(android.Manifest.permission.POST_NOTIFICATIONS)
            } else {
                activity.startActivity(Intent(android.provider.Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                    .putExtra(android.provider.Settings.EXTRA_APP_PACKAGE, activity.packageName))
                result()
            }
        } else result()
    }

    @Command
    fun postNotification(invoke: Invoke) = ui(invoke) {
        val args = invoke.getArgs()
        val inApp = if (args.optBoolean("localOnly")) activity.hasWindowFocus()
        else ReminderAlarms.post(activity, activity.hasWindowFocus(), args.getString("id"),
            args.optString("title"), args.optString("body"))
        invoke.resolve(JSObject().put("inApp", inApp))
    }

    @Command
    fun scheduleNotifications(invoke: Invoke) = ui(invoke) {
        ReminderAlarms.wake = { activityEvents?.send(JSObject().put("refreshReminders", true)) }
        ReminderAlarms.update(activity, invoke.getArgs().getJSONArray("times"))
        invoke.resolve()
    }

    @Command
    fun dismissNotifications(invoke: Invoke) = ui(invoke) {
        val ids = invoke.getArgs().getJSONArray("ids")
        for (i in 0 until ids.length()) ReminderAlarms.dismiss(activity, ids.getString(i))
        invoke.resolve()
    }

    @Command
    fun clearCache(invoke: Invoke) = ui(invoke) {
        trusted.clearCache(true)
        pages.values.firstOrNull()?.clearCache(true)
        widgets.values.firstOrNull()?.clearCache(true)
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
        dispatchInvitation()
        dispatchInbox()
        dispatchSharedText()
        invoke.resolve()
    }

    internal fun dispatchSharedText() {
        val channel = activityEvents ?: return
        val queue = (activity as MainActivity).pendingShares
        while (true) {
            val share = queue.take() ?: return
            channel.send(JSObject()
                .put("sharedText", share.text)
                .put("tooLarge", share.tooLarge)
                .put("overflow", share.overflow))
        }
    }

    internal fun dispatchInbox() {
        val channel = activityEvents ?: return
        val main = activity as MainActivity
        if (!main.openNotifications) return
        main.openNotifications = false
        channel.send(JSObject().put("inbox", true))
    }

    internal fun dispatchInvitation() {
        val channel = activityEvents ?: return
        val link = (activity as MainActivity).takeInvitation() ?: return
        channel.send(JSObject().put("invitation", link))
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
        if (!shown && pluginInput) commandFocus.cancel()
        pluginInput = shown
        plugin?.importantForAccessibility = if (shown) View.IMPORTANT_FOR_ACCESSIBILITY_AUTO else View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
        if (shown) focusCommand()
    }

    // A launch can focus an editor while the trusted search field still owns
    // Android input. Hand it over once, after the selected page becomes interactive.
    private fun focusCommand() {
        val view = plugin ?: return
        if (!pluginInput || !commandFocus.takeFocus()) return
        if (view.requestFocus() && view.onCheckIsTextEditor()) commandEditor(view)
    }

    private fun commandEditor(view: WebView) {
        if (view !== plugin || !pluginInput || !view.hasFocus() || !commandFocus.takeEditor()) return
        // Wait until Chromium has returned its input connection to Android.
        view.postOnAnimation {
            if (view === plugin && pluginInput && view.hasFocus() && view.hasWindowFocus()) {
                WindowCompat.getInsetsController(activity.window, view).show(WindowInsetsCompat.Type.ime())
            }
        }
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
        paneTop = (bounds.clipTop * bounds.scale).toFloat()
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
                    if (paneActive) setInput(paneVisible && paneWantsInput) else parkPane(view)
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
            forwarding = pluginInput && x >= 0 && x < view.width && y >= paneTop && y < view.height &&
                !paneDock.contains(x, y)
        }
        if (!forwarding) return false
        if (event.actionMasked == MotionEvent.ACTION_DOWN) activityEvents?.send(JSObject().put("input", true))
        val copy = MotionEvent.obtain(event)
        copy.offsetLocation(event.rawX - event.x - location[0], event.rawY - event.y - location[1])
        view.dispatchTouchEvent(copy)
        copy.recycle()
        if (event.actionMasked == MotionEvent.ACTION_UP || event.actionMasked == MotionEvent.ACTION_CANCEL) forwarding = false
        return true
    }

    private fun destroyWidget(id: String) {
        val view = widgets.remove(id) ?: return
        (view.parent as? FrameLayout)?.removeView(view)
        view.stopLoading()
        view.destroy()
    }

    private fun parkPane(view: WebView) {
        if (plugin === view) {
            if (forwarding) {
                val now = SystemClock.uptimeMillis()
                val cancel = MotionEvent.obtain(now, now, MotionEvent.ACTION_CANCEL, 0f, 0f, 0)
                view.dispatchTouchEvent(cancel)
                cancel.recycle()
            }
            setInput(false)
            plugin = null
            forwarding = false
            commandFocus.cancel()
            paneVisible = false
            paneWantsInput = false
            paneAnimating = false
            paneDock.setEmpty()
            paneDockInset = -1.0
        }
        view.animate().cancel()
        view.clearFocus()
        view.importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
        view.visibility = View.INVISIBLE
        view.alpha = 0.01f
        // pauseTimers is shared by every WebView, including the trusted host.
        view.onPause()
    }

    private fun positionPane(view: WebView, bounds: PluginBounds) {
        if (!bounds.active) {
            if (plugin !== view) {
                if (view.visibility != View.INVISIBLE) parkPane(view)
                return
            }
            paneActive = false
            presentPane(view, bounds)
            if (!paneAnimating) parkPane(view)
            return
        }
        if (plugin !== view) {
            plugin?.let(::parkPane)
            plugin = view
            paneDockInset = -1.0
            view.visibility = View.VISIBLE
            view.onResume()
        }
        paneActive = true
        val next = layout(bounds)
        val current = view.layoutParams as FrameLayout.LayoutParams
        if (current.width != next.width || current.height != next.height ||
            current.leftMargin != next.leftMargin || current.topMargin != next.topMargin) {
            view.layoutParams = next
        }
        presentPane(view, bounds)
    }

    private fun destroyPane(id: String) {
        val view = pages.remove(id) ?: return
        if (plugin === view) parkPane(view)
        (view.parent as? FrameLayout)?.removeView(view)
        view.stopLoading()
        view.destroy()
    }

    @Command
    fun showPlugin(invoke: Invoke) = ui(invoke) {
        val args = invoke.parseArgs(PluginPage::class.java)
        if (!WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER) ||
            !WebViewFeature.isFeatureSupported(WebViewFeature.DOCUMENT_START_SCRIPT)) {
            invoke.resolve(JSObject().put("needsWebViewUpdate", true))
            return@ui
        }
        val parent = trusted.parent as FrameLayout
        val root = File(args.root).canonicalFile
        val origin = Uri.parse(args.origin)
        val bridgeOrigin = if (args.embedded) FRAME_ORIGIN else args.origin
        val bridgeUri = Uri.parse(bridgeOrigin)
        val url = args.entry.split('/').fold(origin.buildUpon()) { builder, part -> builder.appendPath(part) }
            .appendQueryParameter("device", "mobile").appendQueryParameter("route", args.route)
            .apply {
                if (args.settings.isNotEmpty()) appendQueryParameter("settings", args.settings)
                if (args.widget.isNotEmpty()) appendQueryParameter("widget", args.widget)
                if (args.configureWidget) appendQueryParameter("configureWidget", "true")
            }.build()
        val widget = args.widget.isNotEmpty()
        val view = if (widget) DashboardWidget(trusted, args.configureWidget) {
            activityEvents?.send(JSObject().put("input", true))
        } else object : WebView(activity) {
            override fun onCreateInputConnection(outAttrs: EditorInfo): InputConnection? {
                val connection = super.onCreateInputConnection(outAttrs)
                if (connection != null && outAttrs.inputType != 0) commandEditor(this)
                return connection
            }
        }
        fun current() = if (widget) widgets[args.id] === view else pages[args.id] === view
        try {
            val background = if (widget && !args.configureWidget) Color.TRANSPARENT else (activity as MainActivity).pageColor
            view.setBackgroundColor(background)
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
                    if (reported || !current()) return
                    reported = true
                    args.channel.send(JSObject().put("session", args.id).put("load", status))
                }

                override fun onPageFinished(webView: WebView, url: String) {
                    if (reported || !sameOrigin(Uri.parse(url), bridgeUri)) return
                    webView.evaluateJavascript(if (widget || plugin !== webView) "void 0" else dockInsetScript()) {
                        if (reported || !current()) return@evaluateJavascript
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
                    if (args.embedded) request.isForMainFrame || !sameOrigin(request.url, origin)
                    else !request.isForMainFrame || !sameOrigin(request.url, origin)

                override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse =
                    if (request.method != "GET") denied()
                    else if (args.embedded && request.isForMainFrame && sameOrigin(request.url, bridgeUri)) {
                        val policy = "default-src 'none'; style-src 'unsafe-inline'; frame-src " + args.origin + "; base-uri 'none'; form-action 'none'"
                        WebResourceResponse("text/html", "UTF-8", 200, "OK", headers + ("Content-Security-Policy" to policy),
                            ByteArrayInputStream(FRAME_HTML.toByteArray()))
                    }
                    else if (!sameOrigin(request.url, origin) || (args.embedded && request.isForMainFrame)) denied()
                    else if (request.url.encodedPath.orEmpty().startsWith(FONT_ASSET_PREFIX)) sharedFont(request.url)
                    else asset(root, request.url)
            }
            WebViewCompat.addWebMessageListener(view, "isluneNative", setOf(bridgeOrigin)) { _, message, source, main, _ ->
                if (main && sameOrigin(source, bridgeUri) && current()) {
                    val raw = message.data
                    if (raw != null && raw.toByteArray().size <= (if (args.embedded) 8 else 1) * 1024 * 1024) {
                        runCatching {
                            args.channel.send(JSObject().put("session", args.id).put(if (args.embedded) "surface" else "request", JSONObject(raw)))
                        }
                    }
                }
            }
            WebViewCompat.addDocumentStartJavaScript(view, DEVICE_SCRIPT, setOf(args.origin))
            val script = if (args.embedded) FRAME_SCRIPT.replace("__ENTRY_URL__", JSONObject.quote(url.toString()))
                else BRIDGE_SCRIPT
            WebViewCompat.addDocumentStartJavaScript(view, script, setOf(bridgeOrigin))
            if (view is DashboardWidget) {
                widgets[args.id] = view
                view.position(args.bounds)
                parent.addView(view)
            } else {
                parent.addView(view, parent.indexOfChild(trusted), layout(args.bounds))
                pages[args.id] = view
                positionPane(view, args.bounds)
            }
            view.loadUrl(if (args.embedded) "$FRAME_ORIGIN/" else url.toString())
            invoke.resolve()
        } catch (error: Exception) {
            if (widget && current()) destroyWidget(args.id)
            else if (pages[args.id] === view) destroyPane(args.id)
            else view.destroy()
            throw error
        }
    }

    @Command
    fun positionPlugin(invoke: Invoke) = ui(invoke) {
        val args = invoke.parseArgs(PluginPosition::class.java)
        widgets[args.id]?.position(args.bounds)
        pages[args.id]?.let { positionPane(it, args.bounds) }
        invoke.resolve()
    }

    @Command
    fun hidePlugin(invoke: Invoke) = ui(invoke) {
        val id = invoke.getArgs().getString("id")
        if (pages.containsKey(id)) destroyPane(id) else destroyWidget(id)
        invoke.resolve()
    }

    @Command
    fun pluginReply(invoke: Invoke) = ui(invoke) {
        val payload = invoke.getArgs()
        val id = payload.getString("session")
        val view = pages[id] ?: widgets[id]
        if (view != null && view === plugin) {
            val surface = payload.optJSONObject("surface")
            if (surface?.optString("type") == "islune-plugin-launch" && surface.opt("command") is String) {
                commandFocus.request()
                focusCommand()
            }
        }
        val event = payload.optJSONObject("standalone")
        if (view != null && event != null) {
            val encoded = JSONObject.quote(event.toString())
            view.evaluateJavascript("globalThis.__isluneHostEvent?.(JSON.parse(${encoded}))") { result ->
                invoke.resolve(JSObject().put("handled", result == "true"))
            }
            return@ui
        }
        view?.evaluateJavascript("globalThis.__isluneReply?.(JSON.parse(${JSONObject.quote(payload.toString())}))", null)
        invoke.resolve()
    }

    override fun onDestroy(activity: AppCompatActivity) {
        widgets.keys.toList().forEach(::destroyWidget)
        pages.keys.toList().forEach(::destroyPane)
        back?.remove()
        activityEvents = null
        ReminderAlarms.wake = null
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

        private const val FRAME_ORIGIN = "https://frame.islune.invalid"
        private const val FRAME_HTML = """<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content">
            <style>body{margin:0;background:var(--paper,#fff)}iframe{border:none;width:100%;display:block;height:calc(100dvh - var(--dock,0px))}</style></head>
            <body><iframe title="插件" allow="clipboard-read 'none'; clipboard-write" sandbox="allow-forms allow-scripts allow-same-origin"></iframe></body></html>"""

        // This WebView is not the Tauri WebView. Only the relay document has
        // a native bridge, and only its one sandboxed child can send requests.
        private val FRAME_SCRIPT = """
            (() => {
              if (self !== top) return;
              const entry = new URL(__ENTRY_URL__);
              let frame;
              const send = (message) => isluneNative.postMessage(JSON.stringify(message));
              addEventListener('message', ({origin, source, data}) => {
                if (!frame || source !== frame.contentWindow || origin !== entry.origin) return;
                if (typeof data?.type !== 'string' || !data.type.startsWith('islune-')) return;
                send(data);
              });
              window.__isluneReply = ({surface}) => {
                if (surface?.type === 'islune-plugin-theme') {
                  const tile = entry.searchParams.has('widget') && !entry.searchParams.has('configureWidget');
                  document.body.style.setProperty('--paper', tile ? 'transparent' : surface.theme === 'dark' ? '#181a1f' : '#fff');
                }
                frame?.contentWindow.postMessage(surface, entry.origin);
              };
              window.__isluneSetDockInset = px => document.documentElement.style.setProperty('--dock', px+'px');
              addEventListener('DOMContentLoaded', () => {
                frame = document.querySelector('iframe');
                frame.src = entry.href;
              }, {once:true});
            })();
        """.trimIndent()

        private val DEVICE_SCRIPT = """
            (() => {
              const mark = () => {
                if (!document.documentElement) return;
                document.documentElement.dataset.isluneDevice = 'mobile';
                observer.disconnect();
              };
              const observer = new MutationObserver(mark);
              observer.observe(document, {childList:true});
              mark();
              function handle(data) {
                if (data?.type === 'islune-plugin-theme') {
                  const root = document.documentElement;
                  root.dataset.theme = data.theme;
                  root.classList.toggle('reduce-motion', !!data.reduced);
                  root.classList.toggle('high-contrast', !!data.contrast);
                  root.toggleAttribute('data-colored-accent', !!data.coloredAccent);
                  root.style.setProperty('--accent-target', data.accent || '');
                  root.style.setProperty('--accent-foreground', data.foreground || '');
                  return false;
                }
                if (data?.type !== 'islune-mobile-back') return false;
                const popups = document.querySelectorAll('[role=dialog]:not([data-exiting]), [role=listbox], [role=menu], [data-overlay-container] [data-overlay]');
                const popup = popups.item(popups.length-1);
                if (popup) {
                  const focused = document.activeElement;
                  (focused && popup.contains(focused) ? focused : popup).dispatchEvent(
                    new KeyboardEvent('keydown',{key:'Escape',code:'Escape',bubbles:true,cancelable:true}));
                  return true;
                }
                // Dispatch below window so capture handlers in nested views run first.
                return !document.dispatchEvent(new CustomEvent('islune-back', {bubbles:true,cancelable:true}));
              }
              if (self === top) {
                Object.defineProperty(globalThis, '__isluneHostEvent', {value: handle});
                return;
              }
              addEventListener('message', ({source, data}) => {
                if (source !== parent) return;
                const handled = handle(data);
                if (data?.type === 'islune-mobile-back') {
                  parent.postMessage({type:'islune-mobile-back-result',handled,id:data.id},'*');
                }
              });
            })();
        """.trimIndent()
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
