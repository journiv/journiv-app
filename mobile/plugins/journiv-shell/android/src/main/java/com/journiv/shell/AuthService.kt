package com.journiv.shell

import android.content.Context
import android.net.ConnectivityManager
import java.net.MalformedURLException
import java.net.URL
import java.util.concurrent.ConcurrentHashMap
import org.json.JSONException
import org.json.JSONObject

/** What the page gets back: the types in frontend/src/platform/nativePlugins.ts. */
typealias Answer = Map<String, Any>

/** Yes-or-no notes that outlive the app. */
interface Notes {
    operator fun get(name: String): Boolean
    operator fun set(name: String, value: Boolean)
}

/**
 * Signs in to Journiv servers and keeps each one's refresh token. The token
 * never leaves this class except to the server it belongs to; the contract is
 * docs/features/mobile-app.md in frontend/. The Swift version next to this one
 * behaves the same: change both.
 */
class AuthService(
    private val client: ServerClient,
    private val tokens: SecretStore,
    /**
     * Remembers which servers were signed out of, in case a token can't be
     * deleted: the page's own note goes when its storage is cleared.
     */
    private val notes: Notes,
) {
    /** How many sign-ins have started, by server key. */
    private val started = ConcurrentHashMap<String, Int>()

    /** How many sign-ins are under way, by server key. */
    private val underWay = ConcurrentHashMap<String, Int>()

    suspend fun probe(server: ServerAddress, path: String): Answer = try {
        val answer = client.get(server.url(path))
        buildMap {
            put("status", answer.status)
            put("body", answer.text)
            answer.location?.let { put("location", it) }
        }
    } catch (error: NoAnswer) {
        failure(error.kind)
    }

    suspend fun login(server: ServerAddress, email: String, password: String) =
        signIn(server, "login", mapOf("email" to email, "password" to password))

    suspend fun changePassword(
        server: ServerAddress,
        accessToken: String,
        current: String,
        new: String,
    ) = signIn(
        server, "change-password",
        mapOf("current_password" to current, "new_password" to new),
        accessToken,
    )

    suspend fun exchange(server: ServerAddress, ticket: String, verifier: String) =
        signIn(server, "oidc/exchange", mapOf("ticket" to ticket, "app_verifier" to verifier))

    suspend fun refresh(server: ServerAddress): Answer {
        try {
            if (notes[signedOut(server)]) {
                try {
                    deleteSignedOutToken(server)
                } catch (_: Exception) {
                    // The next refresh tries again.
                }
                return mapOf("status" to "unauthenticated")
            }
            val token = tokens.read(server.key) ?: return mapOf("status" to "unauthenticated")
            val answer = client.post(server.url("/api/v1/auth/refresh"), mapOf("refresh_token" to token))
            if (answer.status == 401) {
                // Unless a sign-in replaced it while this request was under way.
                val ended = tokens.delete(server.key, ifStill = token)
                return mapOf("status" to if (ended) "unauthenticated" else "offline")
            }
            val accessToken = if (answer.isSuccess) json(answer)?.text("access_token") else null
            return if (accessToken == null) mapOf("status" to "offline")
            else mapOf("status" to "restored", "accessToken" to accessToken)
        } catch (_: Exception) {
            return mapOf("status" to "offline")
        }
    }

    suspend fun clearSession(server: ServerAddress) {
        // Only the next sign-in takes this back. Doing so here, once the token is
        // gone, could undo a newer sign-out.
        notes[signedOut(server)] = true
        tokens.delete(server.key)
    }

    /**
     * Finishes a [clearSession] that failed. The token read may be that of a new
     * sign-in, which is then still under way or has removed the note. Asked in
     * that order, so that none can finish in between.
     */
    private suspend fun deleteSignedOutToken(server: ServerAddress) {
        val token = tokens.read(server.key) ?: return
        if ((underWay[server.key] ?: 0) != 0 || !notes[signedOut(server)]) return
        tokens.delete(server.key, ifStill = token)
    }

    /**
     * Whether single sign-on must ignore who the phone's browser is signed in as
     * at the provider. The first sign-in in this app may use that. Later, or
     * after a refusal, it would bring the same person back, with no way to
     * choose another.
     */
    fun asksWhoSignsIn(server: ServerAddress) = notes[asksWho(server)]

    /** [code] is the server's, from app/api/v1/endpoints/oidc.py. */
    fun singleSignOnRefused(server: ServerAddress, code: String) {
        // These two say nothing about the account.
        if (code == "invalid_state" || code == "server_error") return
        notes[asksWho(server)] = true
    }

    private fun signedOut(server: ServerAddress) = "signedOut.${server.key}"
    private fun asksWho(server: ServerAddress) = "asksWhoSignsIn.${server.key}"

    /**
     * Throws only when the token can't be stored. One that finishes after a newer
     * one has started is `cancelled`: its token must not replace theirs.
     */
    private suspend fun signIn(
        server: ServerAddress,
        endpoint: String,
        body: Map<String, String>,
        accessToken: String? = null,
    ): Answer {
        underWay.merge(server.key, 1, Int::plus)
        try {
            val attempt = started.merge(server.key, 1, Int::plus)
            val answer = try {
                client.post(server.url("/api/v1/auth/$endpoint"), body, accessToken)
            } catch (error: NoAnswer) {
                return failure(error.kind)
            }
            if (!answer.isSuccess) return mapOf("status" to answer.status, "body" to answer.text)
            val login = json(answer)
            val access = login?.text("access_token")
            val refresh = login?.text("refresh_token")
            val user = login?.optJSONObject("user")
            // Without the body: it may hold a refresh token.
            if (access == null || refresh == null || user == null) return failure(ErrorKind.OTHER)
            if (started[server.key] != attempt) return failure(ErrorKind.CANCELLED)
            tokens.write(server.key, refresh)
            notes[asksWho(server)] = true
            notes[signedOut(server)] = false
            return mapOf("accessToken" to access, "user" to user)
        } finally {
            underWay.merge(server.key, -1, Int::plus)
        }
    }

    private fun json(answer: ServerAnswer): JSONObject? = try {
        JSONObject(answer.text)
    } catch (_: JSONException) {
        null
    }

    private fun JSONObject.text(name: String) = opt(name) as? String

    private fun failure(kind: ErrorKind): Answer = mapOf("errorKind" to kind.code)

    companion object {
        @Volatile
        private var shared: AuthService? = null

        /**
         * One for the whole app: Android can replace the screen, and the plugin
         * with it, while a sign-in is under way.
         */
        fun shared(context: Context): AuthService = shared ?: synchronized(this) {
            shared ?: create(context.applicationContext).also { shared = it }
        }

        private fun create(context: Context): AuthService {
            val version = context.packageManager.getPackageInfo(context.packageName, 0).versionName
            val network = context.getSystemService(ConnectivityManager::class.java)
            val saved = context.getSharedPreferences("journiv.auth", Context.MODE_PRIVATE)
            return AuthService(
                client = ServerClient(version.orEmpty(), isOnline = { network.activeNetwork != null }),
                tokens = SecureStore(context, "refresh"),
                notes = object : Notes {
                    override fun get(name: String) = saved.getBoolean(name, false)
                    override fun set(name: String, value: Boolean) {
                        // On the disk before the token is touched.
                        saved.edit().run { if (value) putBoolean(name, true) else remove(name) }.commit()
                    }
                },
            )
        }
    }
}

/** A server as the page names it: scheme, host, port and any sub-path. */
class ServerAddress private constructor(
    /** What its refresh token is stored under. */
    val key: String,
) {
    /** [path] starts with a slash and needs no escaping. */
    fun url(path: String) = key + path

    companion object {
        fun parse(text: String?): ServerAddress? {
            val url = try {
                URL(text ?: return null)
            } catch (_: MalformedURLException) {
                return null
            }
            val named = url.protocol in listOf("https", "http") && !url.host.isNullOrEmpty()
            val bare = url.userInfo == null && url.query == null && url.ref == null && !text.endsWith("/")
            return if (named && bare) ServerAddress(text) else null
        }
    }
}
