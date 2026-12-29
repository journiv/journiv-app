package com.journiv.shell

import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class LaunchActionTest {
    @After
    fun forget() {
        LaunchAction.onRequest = null
        LaunchAction.take()
    }

    @Test
    fun `a request waits for the page and is answered once`() {
        val before = System.currentTimeMillis()
        LaunchAction.request(LaunchAction.newVoiceNote)
        val after = System.currentTimeMillis()
        val taken = LaunchAction.take()!!
        assertEquals(LaunchAction.newVoiceNote, taken.action)
        assertTrue(taken.requestedAt in before..after)
        assertNull(LaunchAction.take())
    }

    @Test
    fun `a running page is told and gets the latest request`() {
        var told = 0
        LaunchAction.onRequest = { told++ }
        LaunchAction.request(LaunchAction.newVoiceNote)
        LaunchAction.request(LaunchAction.newEntry)
        assertEquals(2, told)
        assertEquals(LaunchAction.newEntry, LaunchAction.take()?.action)
    }
}
