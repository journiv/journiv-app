package com.journiv.shell

/** When the app is locked. Without anything of Android's, so it can be tested. */
class LockState(isEnabled: Boolean, private val now: () -> Long) {
    var isLocked = isEnabled
        private set
    var isEnabled = isEnabled
        set(value) {
            field = value
            if (!value) isLocked = false
        }

    private var isPicking = false
    private var leftToPickAt: Long? = null
    private var hasAskedByItself = false

    /** Android opens the camera, the photo picker and the share sheet as other
     *  apps. Coming back with a photo shouldn't take a fingerprint each time. */
    fun startedPicking() {
        isPicking = true
    }

    fun left() {
        hasAskedByItself = false
        if (!isEnabled || isLocked) return
        if (isPicking) leftToPickAt = now() else isLocked = true
    }

    /** The app is on the screen again, but nothing of it is drawn yet. */
    fun returned() {
        leftToPickAt?.let { if (now() - it > PICKING_LIMIT) isLocked = true }
        leftToPickAt = null
    }

    /** The app is in front. Whether to ask now: once, because someone who
     *  cancelled has the button. */
    fun appeared(): Boolean {
        isPicking = false
        if (!isLocked || hasAskedByItself) return false
        hasAskedByItself = true
        return true
    }

    fun unlock() {
        isLocked = false
    }

    companion object {
        const val PICKING_LIMIT = 2 * 60 * 1000L
    }
}
