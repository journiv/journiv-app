package com.journiv.shell

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class LockStateTest {
    private var time = 0L

    private fun state(isEnabled: Boolean = true) = LockState(isEnabled) { time }

    @Test
    fun `never locks while it is off`() {
        val state = state(isEnabled = false)
        assertFalse(state.isLocked)
        state.left()
        state.returned()
        assertFalse(state.appeared())
        assertFalse(state.isLocked)
    }

    @Test
    fun `locks at the start and when the app is left`() {
        val state = state()
        assertTrue(state.isLocked)
        state.unlock()
        assertFalse(state.isLocked)
        state.left()
        assertTrue(state.isLocked)
    }

    @Test
    fun `asks once by itself each time the app is opened`() {
        val state = state()
        assertTrue(state.appeared())
        assertFalse(state.appeared())
        state.left()
        state.returned()
        assertTrue(state.appeared())
    }

    @Test
    fun `stays open while a photo is picked`() {
        val state = state().apply { unlock() }
        state.startedPicking()
        state.left()
        time += LockState.PICKING_LIMIT
        state.returned()
        assertFalse(state.appeared())
        assertFalse(state.isLocked)
        // Only that once.
        state.left()
        assertTrue(state.isLocked)
    }

    @Test
    fun `locks when picking took too long`() {
        val state = state().apply { unlock() }
        state.startedPicking()
        state.left()
        time += LockState.PICKING_LIMIT + 1
        state.returned()
        assertTrue(state.isLocked)
        assertTrue(state.appeared())
    }

    @Test
    fun `turning it off unlocks and turning it on doesn't lock`() {
        val state = state()
        state.isEnabled = false
        assertFalse(state.isLocked)
        state.isEnabled = true
        assertFalse(state.isLocked)
    }
}
