package com.journiv.app

import android.app.Activity
import android.content.Intent
import android.os.Bundle
import com.journiv.shell.LaunchAction

/**
 * Where the widget and the launcher's shortcuts arrive. It shows nothing, leaves
 * the request for the page and opens the app. Not exported, unlike the main
 * activity: no other app may start a recording.
 */
class RequestActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        when (intent.action) {
            NEW_ENTRY -> LaunchAction.request(LaunchAction.newEntry)
            NEW_VOICE_NOTE -> LaunchAction.request(LaunchAction.newVoiceNote)
        }
        startActivity(Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        finish()
    }

    companion object {
        // Also in res/xml/shortcuts.xml.
        const val NEW_ENTRY = "com.journiv.app.NEW_ENTRY"
        const val NEW_VOICE_NOTE = "com.journiv.app.NEW_VOICE_NOTE"
    }
}
