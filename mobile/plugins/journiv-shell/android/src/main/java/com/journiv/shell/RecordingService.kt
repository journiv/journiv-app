package com.journiv.shell

import android.annotation.SuppressLint
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
import androidx.core.app.NotificationChannelCompat
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.ServiceCompat

/**
 * Runs while the page records a voice note. Without it, Android silences the
 * microphone a few seconds after the screen goes off or another app opens, and
 * the page can't tell. It records nothing itself.
 */
class RecordingService : Service() {
    override fun onBind(intent: Intent?) = null

    // Older versions of Android only need the service, and ServiceCompat leaves
    // out the type.
    @SuppressLint("InlinedApi")
    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val channel = NotificationChannelCompat
            .Builder(CHANNEL, NotificationManagerCompat.IMPORTANCE_LOW)
            .setName(getString(R.string.voice_notes))
            .build()
        NotificationManagerCompat.from(this).createNotificationChannel(channel)
        val openApp = packageManager.getLaunchIntentForPackage(packageName)
        // Others can read it on a locked phone: nothing from the journal.
        val notification = NotificationCompat.Builder(this, CHANNEL)
            .setSmallIcon(R.drawable.new_voice_note)
            .setContentTitle(getString(R.string.recording_voice_note))
            .setContentIntent(
                openApp?.let { PendingIntent.getActivity(this, 0, it, PendingIntent.FLAG_IMMUTABLE) },
            )
            .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .setOngoing(true)
            .build()
        try {
            ServiceCompat.startForeground(
                this, NOTIFICATION, notification, FOREGROUND_SERVICE_TYPE_MICROPHONE,
            )
        } catch (_: RuntimeException) {
            // The app was left at that very moment.
            stopSelf()
        }
        return START_NOT_STICKY
    }

    companion object {
        private const val CHANNEL = "voice-notes"

        /** The daily reminder is 1. */
        private const val NOTIFICATION = 2

        /** Only while the app is on screen: Android refuses it otherwise. */
        fun start(context: Context) {
            context.startService(Intent(context, RecordingService::class.java))
        }

        fun stop(context: Context) {
            context.stopService(Intent(context, RecordingService::class.java))
        }
    }
}
