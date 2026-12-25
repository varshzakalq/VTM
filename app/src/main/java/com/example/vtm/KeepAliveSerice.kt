package com.example.vtm

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.Color
import android.graphics.Outline
import android.graphics.PixelFormat
import android.graphics.drawable.GradientDrawable
import android.media.AudioAttributes
import android.media.AudioDeviceCallback
import android.media.AudioDeviceInfo
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.media.MediaMetadata
import android.media.session.MediaSession
import android.media.session.PlaybackState
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.provider.Settings
import android.text.TextUtils
import android.util.Base64
import android.util.TypedValue
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.view.ViewOutlineProvider
import android.view.WindowManager
import android.widget.ImageButton
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import java.net.HttpURLConnection
import java.net.URL
import kotlin.concurrent.thread
import kotlin.math.abs

class KeepAliveService : Service() {

    companion object {
        const val CHANNEL_ID = "music_playback"
        const val NOTIF_ID = 1

        const val ACTION_PREV = "com.example.vtm.ACTION_PREV"
        const val ACTION_TOGGLE = "com.example.vtm.ACTION_TOGGLE"
        const val ACTION_NEXT = "com.example.vtm.ACTION_NEXT"
        const val ACTION_UPDATE_TRACK = "com.example.vtm.ACTION_UPDATE_TRACK"
        const val ACTION_SET_APP_FOREGROUND = "com.example.vtm.ACTION_SET_APP_FOREGROUND"
        const val ACTION_SHOW_ISLAND = "com.example.vtm.ACTION_SHOW_ISLAND"
        const val ACTION_HIDE_ISLAND = "com.example.vtm.ACTION_HIDE_ISLAND"

        const val EXTRA_TITLE = "title"
        const val EXTRA_ARTIST = "artist"
        const val EXTRA_THUMB = "thumb"
        const val EXTRA_PLAYING = "playing"
        const val EXTRA_FOREGROUND = "foreground"

        @Volatile
        var mediaCommandHandler: ((String) -> Unit)? = null
    }

    private val mainHandler = Handler(Looper.getMainLooper())
    private lateinit var mediaSession: MediaSession
    private lateinit var audioManager: AudioManager
    private var windowManager: WindowManager? = null

    private var currentTitle = "VTM"
    private var currentArtist = "Ready to play"
    private var currentThumbUrl = ""
    private var currentArtBitmap: Bitmap? = null
    private var isPlaying = false
    private var isAppInForeground = true
    private var userDismissedIsland = false
    private var userPinnedIsland = false

    private var islandRoot: LinearLayout? = null
    private var islandLayoutParams: WindowManager.LayoutParams? = null
    private var islandExpanded = false
    private var islandArtView: ImageView? = null
    private var islandTitleView: TextView? = null
    private var islandArtistView: TextView? = null
    private var islandPlayBtn: ImageButton? = null
    private var islandExpandedControls: LinearLayout? = null

    private val noisyReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context?, intent: Intent?) {
            if (intent?.action == AudioManager.ACTION_AUDIO_BECOMING_NOISY) {
                dispatchCommand("pause")
            }
        }
    }

    private val audioDeviceCallback = object : AudioDeviceCallback() {
        override fun onAudioDevicesRemoved(removedDevices: Array<out AudioDeviceInfo>?) {
            if (!isPlaying || removedDevices == null) return
            val outputRemoved = removedDevices.any { dev ->
                dev.isSink && (
                    dev.type == AudioDeviceInfo.TYPE_WIRED_HEADSET ||
                        dev.type == AudioDeviceInfo.TYPE_WIRED_HEADPHONES ||
                        dev.type == AudioDeviceInfo.TYPE_BLUETOOTH_A2DP ||
                        dev.type == AudioDeviceInfo.TYPE_BLUETOOTH_SCO ||
                        dev.type == AudioDeviceInfo.TYPE_USB_HEADSET ||
                        dev.type == AudioDeviceInfo.TYPE_BLE_HEADSET
                    )
            }
            if (outputRemoved) {
                dispatchCommand("pause")
            }
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onCreate() {
        super.onCreate()
        audioManager = getSystemService(AUDIO_SERVICE) as AudioManager
        windowManager = getSystemService(WINDOW_SERVICE) as WindowManager

        createNotificationChannel()
        initMediaSession()

        val filter = IntentFilter(AudioManager.ACTION_AUDIO_BECOMING_NOISY)
        if (Build.VERSION.SDK_INT >= 33) {
            registerReceiver(noisyReceiver, filter, RECEIVER_NOT_EXPORTED)
        } else {
            @Suppress("UnspecifiedRegisterReceiverFlag")
            registerReceiver(noisyReceiver, filter)
        }
        audioManager.registerAudioDeviceCallback(audioDeviceCallback, mainHandler)
    }

    override fun onDestroy() {
        super.onDestroy()
        try {
            unregisterReceiver(noisyReceiver)
        } catch (_: Exception) {}
        try {
            audioManager.unregisterAudioDeviceCallback(audioDeviceCallback)
        } catch (_: Exception) {}
        removeDynamicIsland()
        mediaSession.isActive = false
        mediaSession.release()
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        ensureForeground()

        when (intent?.action) {
            ACTION_PREV -> dispatchCommand("prev")
            ACTION_TOGGLE -> dispatchCommand("toggle")
            ACTION_NEXT -> dispatchCommand("next")
            ACTION_UPDATE_TRACK -> {
                val title = intent.getStringExtra(EXTRA_TITLE) ?: currentTitle
                val artist = intent.getStringExtra(EXTRA_ARTIST) ?: currentArtist
                val thumb = intent.getStringExtra(EXTRA_THUMB) ?: ""
                val playing = intent.getBooleanExtra(EXTRA_PLAYING, isPlaying)

                val trackChanged = thumb != currentThumbUrl || title != currentTitle
                currentTitle = title.ifBlank { "VTM" }
                currentArtist = artist.ifBlank { "--" }
                isPlaying = playing

                if (isPlaying) {
                    userDismissedIsland = false
                }

                if (trackChanged) {
                    currentThumbUrl = thumb
                    loadArtworkAsync(thumb)
                }
                updateMediaSessionState()
                updateNotification()
                syncDynamicIsland()
            }
            ACTION_SET_APP_FOREGROUND -> {
                isAppInForeground = intent.getBooleanExtra(EXTRA_FOREGROUND, true)
                if (!isAppInForeground && isPlaying) {
                    userDismissedIsland = false
                }
                syncDynamicIsland()
            }
            ACTION_SHOW_ISLAND -> {
                userPinnedIsland = true
                userDismissedIsland = false
                syncDynamicIsland()
            }
            ACTION_HIDE_ISLAND -> {
                userPinnedIsland = false
                userDismissedIsland = true
                removeDynamicIsland()
            }
            else -> {
                updateMediaSessionState()
                updateNotification()
            }
        }
        return START_STICKY
    }

    private fun createNotificationChannel() {
        if (Build.VERSION.SDK_INT >= 26) {
            val channel = NotificationChannel(
                CHANNEL_ID, "Music playback", NotificationManager.IMPORTANCE_LOW
            ).apply {
                setShowBadge(false)
            }
            getSystemService(NotificationManager::class.java).createNotificationChannel(channel)
        }
    }

    private fun ensureForeground() {
        val notif = buildNotification()
        if (Build.VERSION.SDK_INT >= 29) {
            startForeground(NOTIF_ID, notif, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
        } else {
            startForeground(NOTIF_ID, notif)
        }
    }

    private fun initMediaSession() {
        mediaSession = MediaSession(this, "VTM_MediaSession").apply {
            setCallback(object : MediaSession.Callback() {
                override fun onPlay() = dispatchCommand("play")
                override fun onPause() = dispatchCommand("pause")
                override fun onStop() = dispatchCommand("pause")
                override fun onSkipToNext() = dispatchCommand("next")
                override fun onSkipToPrevious() = dispatchCommand("prev")
            })
            isActive = true
        }
    }

    private fun updateMediaSessionState() {
        val stateCode = if (isPlaying) PlaybackState.STATE_PLAYING else PlaybackState.STATE_PAUSED
        val state = PlaybackState.Builder()
            .setActions(
                PlaybackState.ACTION_PLAY or
                    PlaybackState.ACTION_PAUSE or
                    PlaybackState.ACTION_PLAY_PAUSE or
                    PlaybackState.ACTION_SKIP_TO_NEXT or
                    PlaybackState.ACTION_SKIP_TO_PREVIOUS or
                    PlaybackState.ACTION_STOP
            )
            .setState(stateCode, PlaybackState.PLAYBACK_POSITION_UNKNOWN, if (isPlaying) 1f else 0f)
            .build()
        mediaSession.setPlaybackState(state)

        val metaBuilder = MediaMetadata.Builder()
            .putString(MediaMetadata.METADATA_KEY_TITLE, currentTitle)
            .putString(MediaMetadata.METADATA_KEY_ARTIST, currentArtist)
        currentArtBitmap?.let {
            metaBuilder.putBitmap(MediaMetadata.METADATA_KEY_ALBUM_ART, it)
        }
        mediaSession.setMetadata(metaBuilder.build())
    }

    private fun buildNotification(): Notification {
        val openApp = PendingIntent.getActivity(
            this, 0,
            Intent(this, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            },
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )

        val prevPending = servicePendingIntent(ACTION_PREV, 10)
        val togglePending = servicePendingIntent(ACTION_TOGGLE, 11)
        val nextPending = servicePendingIntent(ACTION_NEXT, 12)

        val toggleIcon = if (isPlaying) android.R.drawable.ic_media_pause else android.R.drawable.ic_media_play
        val toggleLabel = if (isPlaying) "Pause" else "Play"

        val builder = if (Build.VERSION.SDK_INT >= 26) {
            Notification.Builder(this, CHANNEL_ID)
        } else {
            @Suppress("DEPRECATION")
            Notification.Builder(this)
        }

        builder
            .setContentTitle(currentTitle)
            .setContentText(currentArtist)
            .setSmallIcon(android.R.drawable.ic_media_play)
            .setContentIntent(openApp)
            .setOngoing(isPlaying)
            .setOnlyAlertOnce(true)
            .setVisibility(Notification.VISIBILITY_PUBLIC)
            .addAction(Notification.Action.Builder(android.graphics.drawable.Icon.createWithResource(this, android.R.drawable.ic_media_previous), "Previous", prevPending).build())
            .addAction(Notification.Action.Builder(android.graphics.drawable.Icon.createWithResource(this, toggleIcon), toggleLabel, togglePending).build())
            .addAction(Notification.Action.Builder(android.graphics.drawable.Icon.createWithResource(this, android.R.drawable.ic_media_next), "Next", nextPending).build())
            .setStyle(
                Notification.MediaStyle()
                    .setMediaSession(mediaSession.sessionToken)
                    .setShowActionsInCompactView(0, 1, 2)
            )

        currentArtBitmap?.let { builder.setLargeIcon(it) }
        return builder.build()
    }

    private fun updateNotification() {
        val nm = getSystemService(NotificationManager::class.java)
        nm.notify(NOTIF_ID, buildNotification())
    }

    private fun servicePendingIntent(action: String, reqCode: Int): PendingIntent {
        val i = Intent(this, KeepAliveService::class.java).apply { this.action = action }
        return PendingIntent.getService(
            this, reqCode, i, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
    }

    private fun dispatchCommand(cmd: String) {
        mainHandler.post {
            mediaCommandHandler?.invoke(cmd)
        }
    }

    private fun loadArtworkAsync(url: String) {
        if (url.isBlank()) {
            currentArtBitmap = null
            return
        }
        thread(name = "vtm-art") {
            val bmp = try {
                if (url.startsWith("data:image/") && url.contains(";base64,")) {
                    val b64 = url.substringAfter(";base64,")
                    val bytes = Base64.decode(b64, Base64.DEFAULT)
                    BitmapFactory.decodeByteArray(bytes, 0, bytes.size)
                } else if (url.startsWith("http")) {
                    val conn = (URL(url).openConnection() as HttpURLConnection).apply {
                        connectTimeout = 5000
                        readTimeout = 5000
                    }
                    conn.inputStream.use { BitmapFactory.decodeStream(it) }
                } else {
                    null
                }
            } catch (_: Exception) {
                null
            }
            mainHandler.post {
                if (url == currentThumbUrl) {
                    currentArtBitmap = bmp
                    updateMediaSessionState()
                    updateNotification()
                    islandArtView?.setImageBitmap(bmp)
                }
            }
        }
    }

    // ---------- Floating Dynamic Island Overlay ----------

    private fun dp(v: Int): Int =
        TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, v.toFloat(), resources.displayMetrics).toInt()

    private fun canShowOverlay(): Boolean = Settings.canDrawOverlays(this)

    private fun syncDynamicIsland() {
        val shouldShow = canShowOverlay() && !userDismissedIsland &&
            (userPinnedIsland || (!isAppInForeground && (isPlaying || currentTitle != "VTM")))
        if (!shouldShow) {
            removeDynamicIsland()
            return
        }
        if (islandRoot == null) {
            createDynamicIsland()
        }
        islandTitleView?.text = currentTitle
        islandArtistView?.text = currentArtist
        islandPlayBtn?.setImageResource(
            if (isPlaying) android.R.drawable.ic_media_pause else android.R.drawable.ic_media_play
        )
        if (currentArtBitmap != null) {
            islandArtView?.setImageBitmap(currentArtBitmap)
        } else {
            islandArtView?.setImageResource(android.R.drawable.ic_media_play)
        }
    }

    private fun createDynamicIsland() {
        val wm = windowManager ?: return
        val overlayType = if (Build.VERSION.SDK_INT >= 26) {
            WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
        } else {
            @Suppress("DEPRECATION")
            WindowManager.LayoutParams.TYPE_PHONE
        }

        val params = WindowManager.LayoutParams(
            WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.WRAP_CONTENT,
            overlayType,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN,
            PixelFormat.TRANSLUCENT
        ).apply {
            gravity = Gravity.TOP or Gravity.CENTER_HORIZONTAL
            y = dp(36)
        }

        val bg = GradientDrawable().apply {
            shape = GradientDrawable.RECTANGLE
            cornerRadius = dp(28).toFloat()
            setColor(Color.parseColor("#EE141112"))
            setStroke(dp(1), Color.parseColor("#FF5500"))
        }

        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            background = bg
            setPadding(dp(12), dp(8), dp(12), dp(8))
            elevation = dp(12).toFloat()
        }

        val topRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER_VERTICAL
        }

        val artSize = dp(30)
        val artView = ImageView(this).apply {
            layoutParams = LinearLayout.LayoutParams(artSize, artSize).apply { marginEnd = dp(10) }
            scaleType = ImageView.ScaleType.CENTER_CROP
            setBackgroundColor(Color.parseColor("#2A1B1C"))
            clipToOutline = true
            outlineProvider = object : ViewOutlineProvider() {
                override fun getOutline(view: View, outline: Outline) {
                    outline.setOval(0, 0, view.width, view.height)
                }
            }
        }

        val textCol = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            layoutParams = LinearLayout.LayoutParams(dp(145), LinearLayout.LayoutParams.WRAP_CONTENT)
        }
        val titleTv = TextView(this).apply {
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 12.5f)
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
            paint.isFakeBoldText = true
        }
        val artistTv = TextView(this).apply {
            setTextColor(Color.parseColor("#BBA9A4"))
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 10.5f)
            maxLines = 1
            ellipsize = TextUtils.TruncateAt.END
            visibility = View.GONE
        }
        textCol.addView(titleTv)
        textCol.addView(artistTv)

        val playBtn = makeIslandBtn(android.R.drawable.ic_media_play, Color.parseColor("#FF5500")) {
            dispatchCommand("toggle")
        }

        topRow.addView(artView)
        topRow.addView(textCol)
        topRow.addView(playBtn)

        val expandedRow = LinearLayout(this).apply {
            orientation = LinearLayout.HORIZONTAL
            gravity = Gravity.CENTER
            visibility = View.GONE
            setPadding(0, dp(8), 0, dp(2))
        }
        expandedRow.addView(makeIslandBtn(android.R.drawable.ic_media_previous, Color.TRANSPARENT) {
            dispatchCommand("prev")
        })
        expandedRow.addView(makeIslandBtn(android.R.drawable.ic_media_next, Color.TRANSPARENT) {
            dispatchCommand("next")
        })
        expandedRow.addView(makeIslandBtn(android.R.drawable.ic_menu_view, Color.TRANSPARENT) {
            startActivity(
                Intent(this, MainActivity::class.java).apply {
                    flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP
                }
            )
        })
        expandedRow.addView(makeIslandBtn(android.R.drawable.ic_menu_close_clear_cancel, Color.TRANSPARENT) {
            userPinnedIsland = false
            userDismissedIsland = true
            removeDynamicIsland()
        })

        root.addView(topRow)
        root.addView(expandedRow)

        // Drag + tap-to-expand touch listener
        var startX = 0
        var startY = 0
        var touchX = 0f
        var touchY = 0f
        var moved = false
        root.setOnTouchListener { _, ev ->
            when (ev.action) {
                MotionEvent.ACTION_DOWN -> {
                    startX = params.x
                    startY = params.y
                    touchX = ev.rawX
                    touchY = ev.rawY
                    moved = false
                    true
                }
                MotionEvent.ACTION_MOVE -> {
                    val dx = (ev.rawX - touchX).toInt()
                    val dy = (ev.rawY - touchY).toInt()
                    if (abs(dx) > 10 || abs(dy) > 10) moved = true
                    params.x = startX + dx
                    params.y = startY + dy
                    try { wm.updateViewLayout(root, params) } catch (_: Exception) {}
                    true
                }
                MotionEvent.ACTION_UP -> {
                    if (!moved) {
                        islandExpanded = !islandExpanded
                        expandedRow.visibility = if (islandExpanded) View.VISIBLE else View.GONE
                        artistTv.visibility = if (islandExpanded) View.VISIBLE else View.GONE
                    }
                    true
                }
                else -> false
            }
        }

        islandRoot = root
        islandLayoutParams = params
        islandArtView = artView
        islandTitleView = titleTv
        islandArtistView = artistTv
        islandPlayBtn = playBtn
        islandExpandedControls = expandedRow

        try {
            wm.addView(root, params)
        } catch (_: Exception) {
            islandRoot = null
        }
    }

    private fun makeIslandBtn(iconRes: Int, bgColor: Int, onClick: () -> Unit): ImageButton {
        val size = dp(32)
        return ImageButton(this).apply {
            layoutParams = LinearLayout.LayoutParams(size, size).apply {
                marginStart = dp(6)
                marginEnd = dp(4)
            }
            setImageResource(iconRes)
            setColorFilter(Color.WHITE)
            background = GradientDrawable().apply {
                shape = GradientDrawable.OVAL
                setColor(bgColor)
            }
            scaleType = ImageView.ScaleType.CENTER_INSIDE
            setOnClickListener { onClick() }
        }
    }

    private fun removeDynamicIsland() {
        val root = islandRoot ?: return
        try {
            windowManager?.removeView(root)
        } catch (_: Exception) {}
        islandRoot = null
        islandLayoutParams = null
        islandArtView = null
        islandTitleView = null
        islandArtistView = null
        islandPlayBtn = null
        islandExpandedControls = null
        islandExpanded = false
    }
}
