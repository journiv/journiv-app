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

    @Test
    fun `offers files again until the page is done with them`() {
        val share = inbox.newShare()
        val photos = listOf("1", "2").map { SharedContent.Item(it, "$it.jpg", "image/jpeg") }
        photos.forEach { File(share, it.path).writeText(it.name) }
        inbox.add(SharedContent("In the draft", files = photos), share)
        inbox.add(SharedContent("Only text"), inbox.newShare())
        val first = inbox.take(taken).flatMap { it.files }
        assertEquals(2, first.size)
        inbox.remove(listOf(first[0].path, root.root.path), taken)

        // The page went away during the second upload, three times.
        repeat(2) {
            inbox.offerAgain(taken)
            val again = inbox.take(taken).single()
            assertEquals(null, again.text)
            assertEquals("2.jpg", File(again.files.single().path).readText())
        }
        inbox.offerAgain(taken)
        assertEquals(emptyList<String>(), inbox.waiting())
        assertFalse(taken.exists())
    }

    @Test
    fun `offers nothing again once every file is done with`() {
        val share = inbox.newShare()
        File(share, "1").writeText("photo")
        inbox.add(SharedContent(files = listOf(SharedContent.Item("1", "1.jpg", "image/jpeg"))), share)
        inbox.remove(inbox.take(taken).flatMap { it.files }.map { it.path }, taken)
        assertEquals(emptyList<String>(), taken.list().orEmpty().toList())
        inbox.offerAgain(taken)
        assertEquals(emptyList<String>(), inbox.waiting())
    }
}
