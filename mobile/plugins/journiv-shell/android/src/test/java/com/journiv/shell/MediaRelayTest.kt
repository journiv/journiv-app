package com.journiv.shell

import mockwebserver3.MockResponse
import mockwebserver3.MockWebServer
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Before
import org.junit.Test

class MediaRelayTest {
    private val server = MockWebServer()
    private val relay = MediaRelay(timeoutMs = 2_000)
    private val address get() = "${server.hostName}:${server.port}/api/v1/media/a/signed?sig=s"

    @Before fun start() = server.start()

    @After fun stop() = server.close()

    private fun answer(status: Int, type: String?, body: String, vararg headers: Pair<String, String>) =
        server.enqueue(
            MockResponse.Builder().code(status).body(body).apply {
                type?.let { setHeader("Content-Type", it) }
                headers.forEach { (name, value) -> setHeader(name, value) }
            }.build(),
        )

    @Test
    fun `passes a photo on with its type and nothing that could hold a secret`() {
        answer(200, "image/jpeg", "photo", "Set-Cookie" to "a=b", "Cache-Control" to "private")
        val photo = relay.get(address, null)
        assertEquals(200, photo.status)
        assertEquals("image/jpeg", photo.type)
        assertEquals("photo", photo.body.readBytes().decodeToString())
        assertEquals("private", photo.headers["Cache-Control"])
        assertEquals("nosniff", photo.headers["X-Content-Type-Options"])
        assertNull(photo.headers["Set-Cookie"])
        val request = server.takeRequest()
        assertEquals("/api/v1/media/a/signed?sig=s", request.target)
        assertNull(request.headers["Authorization"])
    }

    @Test
    fun `counts the web view's skip to a range the server already skipped to`() {
        answer(206, "audio/mp4", "later", "Content-Range" to "bytes 100-104/105")
        val sound = relay.get(address, "bytes=100-")
        assertEquals("bytes=100-", server.takeRequest().headers["Range"])
        assertEquals(206, sound.status)
        assertEquals("bytes 100-104/105", sound.headers["Content-Range"])
        assertEquals(0, sound.body.available())
        assertEquals(60, sound.body.skip(60))
        assertEquals(40, sound.body.skip(60))
        assertEquals("later", sound.body.readBytes().decodeToString())
    }

    @Test
    fun `passes on nothing but media, as it would have the app's rights`() {
        for (type in listOf("text/html", "text/javascript", "application/json", null)) {
            answer(200, type, "<script></script>")
            val refused = relay.get(address, null)
            assertEquals("$type", 502, refused.status)
            assertEquals("$type", "", refused.body.readBytes().decodeToString())
        }
    }

    @Test
    fun `follows no redirect and says what the server refused`() {
        answer(302, "image/jpeg", "", "Location" to "http://example.com/a.jpg")
        assertEquals(502, relay.get(address, null).status)
        answer(403, "application/json", "{}")
        assertEquals(403, relay.get(address, null).status)
        assertEquals(2, server.requestCount)
    }

    @Test
    fun `answers when there is no server`() {
        val gone = address
        server.close()
        assertEquals(502, relay.get(gone, null).status)
        for (invalid in listOf("", ":x", "/api")) {
            assert(relay.get(invalid, null).status >= 400) { invalid }
        }
    }
}
