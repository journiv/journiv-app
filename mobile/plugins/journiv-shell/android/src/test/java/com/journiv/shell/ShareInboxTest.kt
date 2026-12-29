package com.journiv.shell

import java.io.File
import java.io.IOException
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class ShareInboxTest {
    @get:Rule
    val root = TemporaryFolder()

    private lateinit var folder: File
    private lateinit var taken: File
    private lateinit var inbox: ShareInbox

    @Before
    fun setUp() {
        folder = File(root.root, "inbox")
        taken = File(root.root, "taken")
        inbox = ShareInbox(folder)
    }

    @Test
    fun `hands over each share once in order`() {
        assertEquals(emptyList<SharedContent>(), inbox.take(taken))

        val first = inbox.newShare()
        File(first, "1").writeText("photo")
        // Invisible to the page until it is complete.
        assertEquals(emptyList<String>(), inbox.waiting())
        inbox.add(SharedContent(files = listOf(SharedContent.Item("1", "IMG 1.jpg", "image/jpeg"))), first)
        Thread.sleep(5)
        val page = SharedContent("A page", "https://example.com")
        inbox.add(page, inbox.newShare())
        assertEquals(2, inbox.waiting().size)

        val shares = inbox.take(taken)
        assertEquals(2, shares.size)
        assertEquals(page, shares.last())
        val file = shares.first().files.single()
        assertEquals("IMG 1.jpg", file.name)
        assertEquals("photo", File(file.path).readText())
        assertEquals(emptyList<SharedContent>(), inbox.take(taken))
    }

    @Test
    fun `leaves out what can't be read`() {
        File(folder, "1-broken").mkdirs()
        val text = SharedContent("Fine")
        inbox.add(text, inbox.newShare())
        assertEquals(listOf(text), inbox.take(taken))
        assertEquals(emptyList<String>(), inbox.waiting())
    }

    @Test
    fun `cleans up only what was abandoned`() {
        val copying = inbox.newShare()
        val abandoned = inbox.newShare()
        abandoned.setLastModified(System.currentTimeMillis() - 90_000_000)
        inbox.removeAbandoned()
        assertTrue(copying.exists())
        assertFalse(abandoned.exists())
    }

    @Test
    fun `removing everything also stops what is being copied`() {
        inbox.add(SharedContent("Old"), inbox.newShare())
        val copying = inbox.newShare()
        inbox.removeAll()
        assertEquals(emptyList<String>(), inbox.waiting())
        assertThrows(IOException::class.java) { inbox.add(SharedContent("Late"), copying) }

        val new = SharedContent("New")
        inbox.add(new, inbox.newShare())
        assertEquals(listOf(new), inbox.take(taken))
    }
}
