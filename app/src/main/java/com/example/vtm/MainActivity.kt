package com.example.vtm

import android.Manifest
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.os.PowerManager
import android.provider.Settings
import android.view.ViewGroup
import android.webkit.JavascriptInterface
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.activity.OnBackPressedCallback
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import com.chaquo.python.Python
import com.chaquo.python.android.AndroidPlatform
import java.net.Socket
import kotlin.concurrent.thread

class MainActivity : AppCompatActivity() {

    private lateinit var webView: WebView

    private val notifPermission = registerForActivityResult(
        ActivityResultContracts.RequestPermission()
    ) { startKeepAlive() }

    private fun startKeepAlive() {
        ContextCompat.startForegroundService(this, Intent(this, KeepAliveService::class.java))

        val pm = getSystemService(POWER_SERVICE) as PowerManager
        if (!pm.isIgnoringBatteryOptimizations(packageName)) {
            try {
                startActivity(
                    Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS)
                        .setData(Uri.parse("package:$packageName"))
                )
            } catch (_: Exception) {}
        }
    }

    inner class VtmBridge {
        @JavascriptInterface
        fun updateTrack(title: String?, artist: String?, thumb: String?, playing: Boolean) {
            val i = Intent(this@MainActivity, KeepAliveService::class.java).apply {
                action = KeepAliveService.ACTION_UPDATE_TRACK
                putExtra(KeepAliveService.EXTRA_TITLE, title ?: "VTM")
                putExtra(KeepAliveService.EXTRA_ARTIST, artist ?: "--")
                putExtra(KeepAliveService.EXTRA_THUMB, thumb ?: "")
                putExtra(KeepAliveService.EXTRA_PLAYING, playing)
            }
            ContextCompat.startForegroundService(this@MainActivity, i)
        }

        @JavascriptInterface
        fun canDrawOverlays(): Boolean = Settings.canDrawOverlays(this@MainActivity)

        @JavascriptInterface
        fun toggleDynamicIsland(enable: Boolean) {
            runOnUiThread {
                if (enable && !Settings.canDrawOverlays(this@MainActivity)) {
                    try {
                        startActivity(
                            Intent(
                                Settings.ACTION_MANAGE_OVERLAY_PERMISSION,
                                Uri.parse("package:$packageName")
                            )
                        )
                    } catch (_: Exception) {}
                    return@runOnUiThread
                }
                val i = Intent(this@MainActivity, KeepAliveService::class.java).apply {
                    action = if (enable) KeepAliveService.ACTION_SHOW_ISLAND else KeepAliveService.ACTION_HIDE_ISLAND
                }
                ContextCompat.startForegroundService(this@MainActivity, i)
            }
        }
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val darkBgColor = Color.parseColor("#100B0C")

        webView = BackgroundWebView(this).apply {
            setBackgroundColor(darkBgColor)
            settings.javaScriptEnabled = true
            settings.domStorageEnabled = true
            settings.mediaPlaybackRequiresUserGesture = false
            addJavascriptInterface(VtmBridge(), "VtmAndroid")
            webViewClient = WebViewClient()
        }

        val container = FrameLayout(this).apply {
            setBackgroundColor(darkBgColor)
            addView(
                webView,
                FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT,
                    ViewGroup.LayoutParams.MATCH_PARENT
                )
            )
        }
        setContentView(container)

        androidx.core.view.ViewCompat.setOnApplyWindowInsetsListener(container) { v, insets ->
            val bars = insets.getInsets(
                androidx.core.view.WindowInsetsCompat.Type.systemBars() or
                    androidx.core.view.WindowInsetsCompat.Type.displayCutout() or
                    androidx.core.view.WindowInsetsCompat.Type.ime()
            )
            v.setPadding(bars.left, bars.top, bars.right, bars.bottom)
            insets
        }

        androidx.core.view.WindowCompat.getInsetsController(window, window.decorView)
            .isAppearanceLightStatusBars = false

        // Route notification, lockscreen, Bluetooth, and Dynamic Island controls to JS player
        KeepAliveService.mediaCommandHandler = { cmd ->
            if (!isDestroyed) {
                val safe = cmd.replace("'", "")
                webView.evaluateJavascript("window.vtmNativeControl && window.vtmNativeControl('$safe')", null)
            }
        }

        // Handle Android hardware/gesture Back inside the SPA before exiting
        onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
            override fun handleOnBackPressed() {
                webView.evaluateJavascript("window.vtmHandleBack ? window.vtmHandleBack() : 'exit'") { result ->
                    if (result == "\"exit\"" || result == "null") {
                        webView.evaluateJavascript("window.vtmIsPlaying && window.vtmIsPlaying()") { playingRes ->
                            if (playingRes == "true") {
                                moveTaskToBack(true)
                            } else {
                                finish()
                            }
                        }
                    }
                }
            }
        })

        thread(name = "python-boot") {
            try {
                if (!Python.isStarted()) Python.start(AndroidPlatform(this))
                val port = Python.getInstance().getModule("server")
                    .callAttr("start", filesDir.absolutePath).toInt()

                val deadline = System.currentTimeMillis() + 30_000
                while (true) {
                    try {
                        Socket("127.0.0.1", port).close(); break
                    } catch (e: Exception) {
                        if (System.currentTimeMillis() > deadline) {
                            throw IllegalStateException("Server did not start on port $port")
                        }
                        Thread.sleep(80)
                    }
                }

                runOnUiThread {
                    if (!isFinishing && !isDestroyed) webView.loadUrl("http://127.0.0.1:$port")
                }
            } catch (e: Throwable) {
                val msg = android.text.TextUtils.htmlEncode(
                    e.toString() + "\n\n" + android.util.Log.getStackTraceString(e).take(1500)
                )
                runOnUiThread {
                    if (isFinishing || isDestroyed) return@runOnUiThread
                    webView.loadDataWithBaseURL(
                        null,
                        "<body style='background:#100B0C;color:#fff;font-family:sans-serif;padding:16px'>" +
                            "<h3>Startup error</h3>" +
                            "<pre style='white-space:pre-wrap;word-break:break-all'>$msg</pre></body>",
                        "text/html",
                        "utf-8",
                        null
                    )
                }
            }
        }

        if (Build.VERSION.SDK_INT >= 33 &&
            ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS)
            != PackageManager.PERMISSION_GRANTED
        ) {
            notifPermission.launch(Manifest.permission.POST_NOTIFICATIONS)
        } else {
            startKeepAlive()
        }
    }

    override fun onStart() {
        super.onStart()
        val i = Intent(this, KeepAliveService::class.java).apply {
            action = KeepAliveService.ACTION_SET_APP_FOREGROUND
            putExtra(KeepAliveService.EXTRA_FOREGROUND, true)
        }
        try { startService(i) } catch (_: Exception) {}
    }

    override fun onStop() {
        super.onStop()
        val i = Intent(this, KeepAliveService::class.java).apply {
            action = KeepAliveService.ACTION_SET_APP_FOREGROUND
            putExtra(KeepAliveService.EXTRA_FOREGROUND, false)
        }
        try { startService(i) } catch (_: Exception) {}
    }

    override fun onPause() {
        super.onPause()
        webView.resumeTimers()
    }

    override fun onDestroy() {
        KeepAliveService.mediaCommandHandler = null
        super.onDestroy()
    }
}

class BackgroundWebView(context: android.content.Context) : android.webkit.WebView(context) {
    override fun onWindowVisibilityChanged(visibility: Int) {
        if (visibility != android.view.View.GONE) {
            super.onWindowVisibilityChanged(android.view.View.VISIBLE)
        }
    }
}
