package com.journiv.app

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.Context
import android.content.Intent
import android.widget.RemoteViews

/** Today's date, and buttons for a new entry and a voice note. It shows nothing
 *  of the journal: anyone can see a widget, also with app lock on. */
class TodayWidget : AppWidgetProvider() {
    override fun onUpdate(context: Context, manager: AppWidgetManager, ids: IntArray) {
        val views = RemoteViews(context.packageName, R.layout.today_widget).apply {
            setOnClickPendingIntent(android.R.id.background, open(context, null))
            setOnClickPendingIntent(R.id.new_entry, open(context, RequestActivity.NEW_ENTRY))
            setOnClickPendingIntent(R.id.new_voice_note, open(context, RequestActivity.NEW_VOICE_NOTE))
        }
        manager.updateAppWidget(ids, views)
    }

    private fun open(context: Context, action: String?): PendingIntent =
        PendingIntent.getActivity(
            context, 0,
            Intent(context, RequestActivity::class.java).setAction(action)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
            PendingIntent.FLAG_IMMUTABLE,
        )
}
