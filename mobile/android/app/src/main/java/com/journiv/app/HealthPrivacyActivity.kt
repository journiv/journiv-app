package com.journiv.app

import android.app.Activity
import android.os.Bundle
import android.view.View
import android.widget.Button
import android.widget.TextView

/** What Journiv does with health data. Health Connect links to it, and lets no
 *  app ask for permission without one. */
class HealthPrivacyActivity : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        setContentView(R.layout.share)
        findViewById<View>(R.id.progress).visibility = View.GONE
        findViewById<TextView>(R.id.message).setText(R.string.health_privacy)
        findViewById<Button>(R.id.close).apply {
            setText(android.R.string.ok)
            setOnClickListener { finish() }
        }
    }
}
