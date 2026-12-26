package com.journiv.shell

import android.content.ActivityNotFoundException
import android.content.Intent
import android.net.Uri
import androidx.activity.ComponentActivity
import androidx.activity.result.ActivityResultLauncher
import androidx.browser.auth.AuthTabIntent
import androidx.browser.customtabs.CustomTabsClient
import androidx.lifecycle.lifecycleScope
import java.net.URI
import java.net.URISyntaxException
import java.net.URLDecoder
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.Base64
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/**
 * One single sign-on attempt: what is sent to the server, and what may come back.
 * Only this app knows the verifier, so a ticket that another app caught is of no
 * use to it.
 */
class SingleSignOnRequest {
    val verifier = random(32)
    val state = random(24)

    fun loginUrl(origin: ServerAddress): String {
        val hash = MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray())
        return origin.url(
            "/api/v1/auth/oidc/login?client=mobile&app_challenge=${base64Url(hash)}&app_state=$state",
        )
    }

    sealed interface Outcome {
        data class Ticket(val ticket: String) : Outcome
        data class Refused(val code: String) : Outcome

        /** Not an answer to this attempt. */
        data object Invalid : Outcome
    }

    fun outcome(callback: String): Outcome {
        val uri = try {
            URI(callback)
        } catch (_: URISyntaxException) {
            return Outcome.Invalid
        }
        val values = uri.rawQuery.orEmpty().split("&").reversed().associate {
            it.substringBefore("=") to decode(it.substringAfter("=", ""))
        }
        if (uri.scheme != CALLBACK_SCHEME || uri.host != "oidc-finish" || values["app_state"] != state)
            return Outcome.Invalid
        val ticket = values["ticket"]
        return if (!ticket.isNullOrEmpty()) Outcome.Ticket(ticket)
        else Outcome.Refused(values["error"] ?: "server_error")
    }

    private fun decode(text: String) = try {
        URLDecoder.decode(text, "UTF-8")
    } catch (_: IllegalArgumentException) {
        text
    }

    companion object {
        const val CALLBACK_SCHEME = "journiv"

        private fun random(count: Int) =
            base64Url(ByteArray(count).also { SecureRandom().nextBytes(it) })

        private fun base64Url(bytes: ByteArray) =
            Base64.getUrlEncoder().withoutPadding().encodeToString(bytes)
    }
}

/**
 * Shows the identity provider in the phone's browser, on top of the app. Make it
 * while the screen is being created: Android requires that of [launcher].
 */
class SignInWindow(private val activity: ComponentActivity) {
    private class Attempt(val accepts: (String) -> Boolean) {
        val callback = CompletableDeferred<String>()
    }

    private var attempt: Attempt? = null

    private val launcher: ActivityResultLauncher<Intent> =
        AuthTabIntent.registerActivityResultLauncher(activity) { result ->
            val uri = result.resultUri
            when {
                result.resultCode == AuthTabIntent.RESULT_OK && uri != null ->
                    attempt?.callback?.complete(uri.toString())
                result.resultCode == AuthTabIntent.RESULT_CANCELED -> closed()
                else -> attempt?.callback?.completeExceptionally(NoAnswer(ErrorKind.OTHER))
            }
        }

    /**
     * The address the sign-in ended on. Throws [NoAnswer] when the window was
     * closed or can't open. [asksWho] ignores who the browser is signed in as;
     * browsers that can't do that use their own session after all.
     */
    suspend fun open(url: String, asksWho: Boolean, accepts: (String) -> Boolean): String {
        val attempt = Attempt(accepts)
        this.attempt?.callback?.completeExceptionally(NoAnswer(ErrorKind.CANCELLED))
        this.attempt = attempt
        try {
            val tab = AuthTabIntent.Builder().setEphemeralBrowsingEnabled(asksWho).build()
            // By name, or Android may offer the address to another app, such as
            // this server's own installed web app.
            tab.intent.setPackage(CustomTabsClient.getPackageName(activity, null))
            tab.launch(launcher, Uri.parse(url), SingleSignOnRequest.CALLBACK_SCHEME)
            return attempt.callback.await()
        } catch (_: ActivityNotFoundException) {
            throw NoAnswer(ErrorKind.OTHER)
        } finally {
            if (this.attempt === attempt) this.attempt = null
        }
    }

    /**
     * For browsers without sign-in tabs, which open the app with the address
     * instead. Any app or page can do that, so only an answer to this attempt
     * counts.
     */
    fun openedWith(address: String) {
        attempt?.takeIf { it.accepts(address) }?.callback?.complete(address)
    }

    /** Those browsers report the window as closed first, even on success. */
    private fun closed() {
        val closed = attempt ?: return
        activity.lifecycleScope.launch {
            delay(1_000)
            closed.callback.completeExceptionally(NoAnswer(ErrorKind.CANCELLED))
        }
    }
}
