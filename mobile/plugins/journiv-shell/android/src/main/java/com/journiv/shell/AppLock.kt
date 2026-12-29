package com.journiv.shell

import android.app.KeyguardManager
import android.content.Context
import android.os.SystemClock
import androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_WEAK
import androidx.biometric.BiometricManager.Authenticators.DEVICE_CREDENTIAL
import androidx.biometric.BiometricPrompt
import androidx.core.content.ContextCompat
import androidx.core.content.edit
import androidx.fragment.app.FragmentActivity

/**
 * Asks who is holding the phone before it shows the journal: fingerprint, face
 * or the phone's PIN, pattern or password. It covers the screen and encrypts
 * nothing. The activity draws the cover, and calls `state` when it comes and goes.
 */
class AppLock(private val activity: FragmentActivity, private val onChange: () -> Unit) {
    /** The activity the plugin runs in. */
    interface Host {
        val appLock: AppLock
    }

    private val settings = activity.getSharedPreferences("app-lock", Context.MODE_PRIVATE)
    private var isAsking = false

    val state = LockState(settings.getBoolean(KEY, false), SystemClock::elapsedRealtime)

    /** Without a screen lock the phone has nothing to ask for. */
    val isAvailable: Boolean
        get() = activity.getSystemService(KeyguardManager::class.java).isDeviceSecure

    /** Someone who was handed the open app can't change it either. */
    fun setEnabled(enabled: Boolean, onDone: () -> Unit) {
        if (enabled == state.isEnabled || !isAvailable) return onDone()
        ask(R.string.change_app_lock) { isOwner ->
            if (isOwner) {
                settings.edit { putBoolean(KEY, enabled) }
                state.isEnabled = enabled
                onChange()
            }
            onDone()
        }
    }

    fun unlock() {
        // Removing the screen lock took the PIN. Staying locked would keep
        // people from writing that was never sent.
        if (!isAvailable) return open()
        ask(R.string.unlock_journiv) { if (it) open() }
    }

    private fun open() {
        state.unlock()
        onChange()
        // The page got no answer while it was locked.
        LaunchAction.onRequest?.invoke()
    }

    private fun ask(title: Int, onAnswer: (Boolean) -> Unit) {
        if (isAsking) return onAnswer(false)
        isAsking = true
        val callback = object : BiometricPrompt.AuthenticationCallback() {
            override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) =
                answer(true)

            /** Cancelled, or too many attempts. A finger that wasn't recognised
             *  isn't an answer: the prompt stays. */
            override fun onAuthenticationError(code: Int, message: CharSequence) = answer(false)

            private fun answer(isOwner: Boolean) {
                isAsking = false
                onAnswer(isOwner)
            }
        }
        val prompt = BiometricPrompt.PromptInfo.Builder()
            .setTitle(activity.getString(title))
            .setAllowedAuthenticators(BIOMETRIC_WEAK or DEVICE_CREDENTIAL)
            .build()
        BiometricPrompt(activity, ContextCompat.getMainExecutor(activity), callback)
            .authenticate(prompt)
    }

    private companion object {
        const val KEY = "enabled"
    }
}
