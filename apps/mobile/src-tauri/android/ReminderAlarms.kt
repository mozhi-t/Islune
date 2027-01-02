package io.github.mozhit.islune.mobile

import android.app.AlarmManager
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Build
import androidx.core.app.NotificationCompat
import org.json.JSONArray
import java.security.MessageDigest

// A stopped WebView must not be needed to display a reminder. Persist only
// trigger times and opaque tags. The text stays in the encrypted vault.
internal object ReminderAlarms {
    const val OPEN = "io.github.mozhit.islune.mobile.OPEN_NOTIFICATIONS"
    private const val CHANNEL = "islune.reminders"
    private const val QUEUE = "times"
    private const val SENT = "posted"
    private fun preferences(context: Context) =
        context.getSharedPreferences("islune-alarm-schedule", Context.MODE_PRIVATE)
    private fun alarm(context: Context) = context.getSystemService(AlarmManager::class.java)
    private fun notifications(context: Context) = context.getSystemService(NotificationManager::class.java)
    private fun intent(context: Context) = PendingIntent.getBroadcast(
        context, 0, Intent(context, ReminderReceiver::class.java), PendingIntent.FLAG_IMMUTABLE
    )

    // Runs on the main thread, just like the receiver and the host commands.
    var wake: (() -> Unit)? = null
    private val relay = ReminderRelay()

    fun exact(context: Context) = Build.VERSION.SDK_INT < 31 || alarm(context).canScheduleExactAlarms()

    private fun tag(id: String) = MessageDigest.getInstance("SHA-256")
        .digest(id.toByteArray()).joinToString("") { "%02x".format(it) }

    fun update(context: Context, times: JSONArray) {
        val prefs = preferences(context)
        val value = times.toString()
        val mode = exact(context)
        val changed = prefs.getString(QUEUE, null) != value || prefs.getBoolean("exact", false) != mode
        if (!relay.needsSchedule(changed)) return
        if (changed) prefs.edit().putString(QUEUE, value).putBoolean("exact", mode).apply()
        schedule(context, times)
    }

    private fun schedule(context: Context, times: JSONArray, delayed: Boolean = false) {
        val manager = alarm(context)
        val pending = intent(context)
        if (times.length() == 0) {
            manager.cancel(pending)
            return
        }
        val at = maxOf(times.getJSONArray(0).getLong(0), System.currentTimeMillis() + if (delayed) 30_000 else 1000)
        if (exact(context)) {
            try {
                manager.setExactAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pending)
                return
            } catch (_: SecurityException) {
                // Access can be revoked between checking and scheduling.
            }
        }
        manager.setAndAllowWhileIdle(AlarmManager.RTC_WAKEUP, at, pending)
    }

    fun receive(context: Context, reschedule: Boolean) {
        val prefs = preferences(context)
        val times = runCatching { JSONArray(prefs.getString(QUEUE, "[]")) }.getOrNull() ?: return
        if (reschedule) {
            schedule(context, times)
            return
        }
        // The live app can check current grants, preferences and lock state.
        // Keep an alarm in reserve until it acknowledges the updated queue.
        val live = wake
        if (live != null && relay.tryWake()) {
            schedule(context, times, delayed = true)
            live()
            return
        }
        val now = System.currentTimeMillis()
        val pending = JSONArray()
        val posted = prefs.getStringSet(SENT, emptySet()).orEmpty().toMutableSet()
        for (index in 0 until times.length()) {
            val item = times.getJSONArray(index)
            val at = item.getLong(0)
            val key = item.getString(1)
            if (at > now) pending.put(item)
            else if (at > now - 86_400_000 && posted.add(key)) {
                notify(context, key, "Islune", "有新的提醒，轻触查看通知中心")
            }
        }
        prefs.edit().putString(QUEUE, pending.toString()).putStringSet(SENT, posted).apply()
        schedule(context, pending)
    }

    fun post(context: Context, inApp: Boolean, id: String, title: String, body: String): Boolean {
        val key = tag(id)
        val prefs = preferences(context)
        val posted = prefs.getStringSet(SENT, emptySet()).orEmpty()
        if (posted.contains(key)) {
            prefs.edit().putStringSet(SENT, posted - key).apply()
            return false
        }
        if (!inApp) notify(context, key, title, body)
        return inApp
    }

    fun dismiss(context: Context, id: String) {
        notifications(context).cancel(tag(id), 1)
    }

    private fun notify(context: Context, key: String, title: String, body: String) {
        val manager = notifications(context)
        if (!manager.areNotificationsEnabled()) return
        manager.createNotificationChannel(NotificationChannel(CHANNEL, "通知与提醒", NotificationManager.IMPORTANCE_DEFAULT))
        val launch = PendingIntent.getActivity(
            context, 0, Intent(context, MainActivity::class.java).setAction(OPEN).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP),
            PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT
        )
        val notice = NotificationCompat.Builder(context, CHANNEL)
            .setSmallIcon(android.R.drawable.ic_popup_reminder)
            .setContentTitle(title).setContentText(body).setOnlyAlertOnce(true)
            .setContentIntent(launch).setAutoCancel(true)
            .setVisibility(NotificationCompat.VISIBILITY_PRIVATE)
            .build()
        try {
            manager.notify(key, 1, notice)
        } catch (_: SecurityException) {
            // The user may have revoked notification access since the last check.
        }
    }
}

class ReminderReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        ReminderAlarms.receive(context, intent.action != null)
    }
}
