package com.journiv.shell

import java.net.ConnectException
import java.net.SocketTimeoutException
import java.net.UnknownHostException
import java.util.concurrent.CopyOnWriteArrayList
import javax.net.ssl.SSLHandshakeException
import kotlinx.coroutines.runBlocking
import mockwebserver3.Dispatcher
import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import mockwebserver3.RecordedRequest
import mockwebserver3.SocketEffect
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Before
import org.junit.Test

private class Seen(request: RecordedRequest) {
    val path = request.target
    val headers = request.headers
    val body: Map<String, Any> = request.body?.utf8().orEmpty().let {
        if (it.isEmpty()) emptyMap()
        else JSONObject(it).run { keys().asSequence().associateWith(::get) }
    }
}

private class MemoryStore(
    val values: MutableMap<String, String> = mutableMapOf(),
    val writable: Boolean = true,
) : SecretStore {
    class Full : Exception()

    var deletable = true

    /** Runs once a token is stored, before the one who stored it goes on. */
    var afterWrite: suspend () -> Unit = {}

    /** The same for a token that was deleted because it hadn't changed. */
    var afterDelete: suspend () -> Unit = {}

    override suspend fun read(key: String) = values[key]

    override suspend fun write(key: String, value: String) {
        if (!writable) throw Full()
        values[key] = value
        afterWrite()
    }

    override suspend fun delete(key: String) {
        if (!deletable) throw Full()
        values.remove(key)
    }

    override suspend fun delete(key: String, ifStill: String): Boolean {
        if (!deletable) throw Full()
        if (values[key] != ifStill) return false
        values.remove(key)
        afterDelete()
        return true
    }
}

private class MemoryNotes : Notes {
    private val names = mutableSetOf<String>()
    override fun get(name: String) = name in names
    override fun set(name: String, value: Boolean) {
        if (value) names += name else names -= name
    }
}

class AuthServiceTest {
    private val web = MockWebServer()
    private val requests = CopyOnWriteArrayList<Seen>()
    private var reply: (Seen) -> MockResponse = { http(500) }
    private val notes = MemoryNotes()
    private lateinit var home: ServerAddress
    private lateinit var other: ServerAddress

    private val signedIn =
        """{"access_token":"access","refresh_token":"secret","token_type":"bearer","user":{"id":"user-1"}}"""

    @Before
    fun startServer() {
        web.dispatcher = object : Dispatcher() {
            override fun dispatch(request: RecordedRequest): MockResponse {
                val seen = Seen(request)
                requests += seen
                return reply(seen)
            }
        }
        web.start()
        home = ServerAddress.parse("http://localhost:${web.port}/notes")!!
        other = ServerAddress.parse("http://127.0.0.1:${web.port}")!!
    }

    @After
    fun stopServer() = web.close()

    private fun http(status: Int, body: String = "", vararg headers: Pair<String, String>) =
        MockResponse.Builder().code(status).body(body)
            .apply { headers.forEach { (name, value) -> addHeader(name, value) } }.build()

    private fun service(store: MemoryStore = MemoryStore(), timeoutMs: Long = 10_000) =
        AuthService(ServerClient("1.2.3", timeoutMs = timeoutMs), store, notes)

    private suspend fun failing(work: suspend () -> Unit) {
        try {
            work()
        } catch (_: MemoryStore.Full) {
            return
        }
        fail("Expected an error")
    }

    @Test
    fun `sign-in keeps the refresh token from the page`() = runBlocking {
        val store = MemoryStore()
        reply = { http(200, signedIn) }
        val answer = service(store).login(home, "a@example.com", "pw")

        assertEquals("access", answer["accessToken"])
        assertEquals("user-1", (answer["user"] as JSONObject).getString("id"))
        assertFalse("secret" in answer.toString())
        assertEquals(mapOf(home.key to "secret"), store.values)

        val request = requests.single()
        assertEquals("/notes/api/v1/auth/login", request.path)
        assertEquals(mapOf("email" to "a@example.com", "password" to "pw"), request.body)
        assertEquals("mobile", request.headers["X-Journiv-Client"])
        assertEquals("1.2.3", request.headers["X-Journiv-App-Version"])
        assertNull(request.headers["Cookie"])
    }

    @Test
    fun `cookies are neither kept nor sent`() = runBlocking {
        reply = { http(200, signedIn, "Set-Cookie" to "journiv_refresh=secret; Path=/") }
        val auth = service()
        auth.login(home, "a", "b")
        auth.login(home, "a", "b")
        assertNull(requests.last().headers["Cookie"])
    }

    @Test
    fun `a refusal carries the server's answer`() = runBlocking {
        reply = { http(401, """{"detail":"Incorrect"}""") }
        val answer = service().login(home, "a", "b")
        assertEquals(mapOf("status" to 401, "body" to """{"detail":"Incorrect"}"""), answer)
    }

    @Test
    fun `an unexpected success never reaches the page`() = runBlocking {
        for (body in listOf("""{"refresh_token":"secret"}""", "secret", "")) {
            reply = { http(200, body) }
            assertEquals(mapOf("errorKind" to "other"), service().login(home, "a", "b"))
        }
    }

    @Test
    fun `a password is not sent on to where a redirect points`() = runBlocking {
        reply = { http(307, "", "Location" to other.url("/elsewhere")) }
        val answer = service().login(home, "a", "b")
        assertEquals(307, answer["status"])
        assertEquals(1, requests.size)
    }

    @Test
    fun `sign-in fails when the token can't be stored`() = runBlocking {
        reply = { http(200, signedIn) }
        failing { service(MemoryStore(writable = false)).login(home, "a", "b") }
    }

    @Test
    fun `changing the password replaces the token`() = runBlocking {
        val store = MemoryStore(mutableMapOf(home.key to "old"))
        reply = { http(200, signedIn) }
        service(store).changePassword(home, accessToken = "abc", current = "1", new = "2")
        assertEquals("Bearer abc", requests.single().headers["Authorization"])
        assertEquals(mapOf("current_password" to "1", "new_password" to "2"), requests.single().body)
        assertEquals(mapOf(home.key to "secret"), store.values)
    }

    @Test
    fun `a sign-in that finishes late doesn't replace a newer one`() = runBlocking {
        val store = MemoryStore()
        val auth = service(store)
        fun success(token: String) =
            http(200, """{"access_token":"access","refresh_token":"$token","user":{"id":"user-1"}}""")
        reply = { request ->
            if (request.body["email"] == "old@example.com") {
                // The newer one starts and finishes while this one waits.
                runBlocking { auth.login(home, "new@example.com", "pw") }
                success("old")
            } else success("new")
        }
        val late = auth.login(home, "old@example.com", "pw")
        assertEquals(mapOf("errorKind" to "cancelled"), late)
        assertEquals(mapOf(home.key to "new"), store.values)
    }

    @Test
    fun `a session that couldn't be deleted is never used again`() = runBlocking {
        val store = MemoryStore(mutableMapOf(home.key to "secret"))
        store.deletable = false
        failing { service(store).clearSession(home) }

        // Another service, as after a restart that lost the page's storage.
        assertEquals(mapOf("status" to "unauthenticated"), service(store).refresh(home))
        assertEquals(0, requests.size)

        store.deletable = true
        service(store).refresh(home)
        assertEquals(emptyMap<String, String>(), store.values)
    }

    @Test
    fun `signing in again after a failed sign-out keeps the new session`() = runBlocking {
        val store = MemoryStore(mutableMapOf(home.key to "old"))
        store.deletable = false
        failing { service(store).clearSession(home) }
        reply = { http(200, signedIn) }
        service(store).login(home, "a", "b")

        reply = { http(200, """{"access_token":"fresh"}""") }
        val answer = service(store).refresh(home)
        assertEquals(mapOf("status" to "restored", "accessToken" to "fresh"), answer)
        assertEquals(mapOf("refresh_token" to "secret"), requests.last().body)
    }

    @Test
    fun `cleaning up after a sign-out leaves the token of a new sign-in`() = runBlocking {
        val store = MemoryStore(mutableMapOf(home.key to "old"))
        store.deletable = false
        val auth = service(store)
        failing { auth.clearSession(home) }
        store.deletable = true

        store.afterWrite = { auth.refresh(home) }
        reply = { http(200, signedIn) }
        auth.login(home, "a", "b")
        assertEquals(mapOf(home.key to "secret"), store.values)
    }

    @Test
    fun `a finished sign-in doesn't stop the clean-up after a sign-out`() = runBlocking {
        val store = MemoryStore()
        val auth = service(store)
        reply = { http(200, signedIn) }
        auth.login(home, "a", "b")
        store.deletable = false
        failing { auth.clearSession(home) }
        reply = { http(401) }
        auth.login(home, "a", "wrong")

        store.deletable = true
        auth.refresh(home)
        assertEquals(emptyMap<String, String>(), store.values)
    }

    @Test
    fun `a late clean-up doesn't forget a newer sign-out`() = runBlocking {
        val store = MemoryStore(mutableMapOf(home.key to "old"))
        store.deletable = false
        val auth = service(store)
        failing { auth.clearSession(home) }
        store.deletable = true
        reply = { http(200, signedIn) }

        // Someone signs in and out again before the clean-up goes on.
        store.afterDelete = {
            auth.login(home, "a", "b")
            store.deletable = false
            failing { auth.clearSession(home) }
        }
        auth.refresh(home)

        requests.clear()
        assertEquals(mapOf("status" to "unauthenticated"), service(store).refresh(home))
        assertEquals(0, requests.size)
    }

    @Test
    fun `refresh sends a token only to its own server`() = runBlocking {
        val store = MemoryStore(mutableMapOf(home.key to "home-token"))
        reply = { http(200, """{"access_token":"fresh"}""") }
        assertEquals(mapOf("status" to "unauthenticated"), service(store).refresh(other))
        assertEquals(0, requests.size)

        val restored = service(store).refresh(home)
        assertEquals(mapOf("status" to "restored", "accessToken" to "fresh"), restored)
        assertEquals(mapOf("refresh_token" to "home-token"), requests.single().body)
    }

    @Test
    fun `only a 401 ends the session`() = runBlocking {
        val store = MemoryStore(mutableMapOf(home.key to "token"))
        val cutOff = MockResponse.Builder().onResponseStart(SocketEffect.ShutdownConnection).build()
        for (answer in listOf(http(500), http(403), http(302), http(200, "<html>"), cutOff)) {
            reply = { answer }
            assertEquals(mapOf("status" to "offline"), service(store).refresh(home))
        }
        assertEquals(mapOf(home.key to "token"), store.values)

        reply = { http(401) }
        assertEquals(mapOf("status" to "unauthenticated"), service(store).refresh(home))
        assertEquals(emptyMap<String, String>(), store.values)
    }

    @Test
    fun `an old refresh doesn't end a new session`() = runBlocking {
        val store = MemoryStore(mutableMapOf(home.key to "old"))
        reply = {
            runBlocking { store.write(home.key, "new") }
            http(401)
        }
        assertEquals(mapOf("status" to "offline"), service(store).refresh(home))
        assertEquals(mapOf(home.key to "new"), store.values)
    }

    @Test
    fun `only the first sign-in may use the browser's session`() = runBlocking {
        val auth = service()
        // The page does this for every server someone chooses.
        auth.clearSession(home)
        assertFalse(auth.asksWhoSignsIn(home))

        reply = { http(200, signedIn) }
        auth.exchange(home, ticket = "t1", verifier = "v1")
        assertEquals(mapOf("ticket" to "t1", "app_verifier" to "v1"), requests.single().body)
        auth.clearSession(home)
        assertTrue(service().asksWhoSignsIn(home))
        assertFalse(auth.asksWhoSignsIn(other))
    }

    @Test
    fun `a refused account is not tried again`() {
        val auth = service()
        for (code in listOf("invalid_state", "server_error")) {
            auth.singleSignOnRefused(home, code)
            assertFalse(code, auth.asksWhoSignsIn(home))
        }
        auth.singleSignOnRefused(home, "email_not_verified")
        assertTrue(service().asksWhoSignsIn(home))
        assertFalse(auth.asksWhoSignsIn(other))
    }

    @Test
    fun `probe reports redirects without following them`() = runBlocking {
        reply = { http(301, "", "Location" to "https://new.example.com/") }
        val moved = service().probe(home, "/api/v1/health")
        assertEquals(301, moved["status"])
        assertEquals("https://new.example.com/", moved["location"])
        assertEquals(1, requests.size)
    }

    @Test
    fun `probe stops reading an endless answer`() = runBlocking {
        reply = { http(200, "x".repeat(3_000_000)) }
        val answer = service().probe(home, "/api/v1/health")
        assertEquals(ServerClient.MAX_BODY_BYTES, (answer["body"] as String).length)
    }

    @Test
    fun `gives up on an answer that keeps trickling in`() = runBlocking {
        // Each byte comes well within the time a read may take.
        reply = {
            MockResponse.Builder().code(200).body("x".repeat(1_000))
                .throttleBody(1, 50, java.util.concurrent.TimeUnit.MILLISECONDS).build()
        }
        val answer = service(timeoutMs = 500).probe(home, "/api/v1/health")
        assertEquals(mapOf("errorKind" to "timeout"), answer)
    }

    @Test
    fun `nothing listening is refused`() = runBlocking {
        web.close()
        val answer = service().probe(home, "/api/v1/health")
        assertEquals(mapOf("errorKind" to "refused"), answer)
    }

    @Test
    fun `error kinds`() {
        fun refusedBecause(reason: String) =
            ConnectException("Failed to connect").apply { initCause(Exception(reason)) }
        val expected = listOf(
            UnknownHostException() to ErrorKind.DNS,
            refusedBecause("ECONNREFUSED (Connection refused)") to ErrorKind.REFUSED,
            refusedBecause("ETIMEDOUT (Connection timed out)") to ErrorKind.TIMEOUT,
            refusedBecause("ENETUNREACH (Network is unreachable)") to ErrorKind.OFFLINE,
            SocketTimeoutException() to ErrorKind.TIMEOUT,
            SSLHandshakeException("untrusted") to ErrorKind.TLS,
            java.io.EOFException() to ErrorKind.OTHER,
        )
        for ((error, kind) in expected) assertEquals(kind, ErrorKind.of(error, isOnline = true))
        assertEquals(ErrorKind.OFFLINE, ErrorKind.of(UnknownHostException(), isOnline = false))
    }

    @Test
    fun `server addresses`() {
        for (good in listOf("https://a.example.com", "http://192.168.1.5:8000", "http://[::1]:8000/sub", "http://my_nas:8000"))
            assertEquals(good, ServerAddress.parse(good)?.key)
        for (bad in listOf(null, "", "journal", "file:///etc", "https://a.example.com/", "https://u:p@a.example.com", "https://a.example.com?x=1", "https://a.example.com#x", "https://"))
            assertNull(bad, ServerAddress.parse(bad))
    }
}
