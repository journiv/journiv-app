package com.journiv.shell

/** What a widget, a shortcut or the share sheet asked the app to open. It waits here until the
 *  page takes it. Only for the main thread. */
enum class LaunchAction {
    // Named as the page knows them.
    newEntry, newVoiceNote, share;

    class Request(val action: LaunchAction, val requestedAt: Long)

    companion object {
        private var waiting: Request? = null
        internal var onRequest: (() -> Unit)? = null

        fun request(action: LaunchAction) {
            waiting = Request(action, System.currentTimeMillis())
            onRequest?.invoke()
        }

        /** Something is in the `ShareInbox`, where it waits by itself. */
        fun onShare() {
            onRequest?.invoke()
        }

        internal fun take(): Request? = waiting.also { waiting = null }
    }
}
