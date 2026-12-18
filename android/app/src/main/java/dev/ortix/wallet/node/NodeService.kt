package dev.ortix.wallet.node

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import io.bluewallet.bluewallet.R

/**
 * Keeps the app's process, and so the LND inside it, alive while the app is closed: the node stays online and receives
 * payments. Android allows that only with a notification always shown. No Google service involved.
 */
class NodeService : Service() {
    override fun onBind(intent: Intent?) = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        val shown = notification(this, NODE_CHANNEL, intent?.getStringExtra(TITLE).orEmpty(), intent?.getStringExtra(TEXT).orEmpty())
            .setOngoing(true)
            .setSilent(true)
            .build()
        if (Build.VERSION.SDK_INT >= 34) {
            startForeground(NODE_ID, shown, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE)
        } else {
            startForeground(NODE_ID, shown)
        }
        running = true
        // after the process is killed nobody can unlock the node: no restart without the app
        return START_NOT_STICKY
    }

    override fun onDestroy() {
        running = false
        super.onDestroy()
    }

    companion object {
        private const val NODE_CHANNEL = "ortix_node"
        private const val PAYMENT_CHANNEL = "ortix_payments"
        private const val NODE_ID = 0x0b7e
        private const val TITLE = "title"
        private const val TEXT = "text"
        @Volatile private var running = false

        /** Shows [title] and [text] in the notification, starting the service if needed (the app must be in front then). */
        fun show(ctx: Context, channelName: String, title: String, text: String) {
            channel(ctx, NODE_CHANNEL, channelName, NotificationManager.IMPORTANCE_LOW)
            if (running) {
                // starting a foreground service from the background is refused on Android 12+: change the notification only
                manager(ctx).notify(NODE_ID, notification(ctx, NODE_CHANNEL, title, text).setOngoing(true).setSilent(true).build())
                return
            }
            val intent = Intent(ctx, NodeService::class.java).putExtra(TITLE, title).putExtra(TEXT, text)
            ContextCompat.startForegroundService(ctx, intent)
        }

        fun stop(ctx: Context) {
            ctx.stopService(Intent(ctx, NodeService::class.java))
        }

        /** A payment arrived while the app was in the background. */
        fun received(ctx: Context, channelName: String, title: String, text: String) {
            channel(ctx, PAYMENT_CHANNEL, channelName, NotificationManager.IMPORTANCE_DEFAULT)
            manager(ctx).notify(System.currentTimeMillis().toInt(), notification(ctx, PAYMENT_CHANNEL, title, text).setAutoCancel(true).build())
        }

        private fun manager(ctx: Context) = ctx.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager

        private fun channel(ctx: Context, id: String, name: String, importance: Int) {
            if (Build.VERSION.SDK_INT < 26) return
            manager(ctx).createNotificationChannel(NotificationChannel(id, name, importance))
        }

        private fun notification(ctx: Context, channel: String, title: String, text: String): NotificationCompat.Builder {
            val open = ctx.packageManager.getLaunchIntentForPackage(ctx.packageName)
            val tap = PendingIntent.getActivity(ctx, 0, open, PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
            return NotificationCompat.Builder(ctx, channel)
                .setSmallIcon(R.drawable.notification_icon)
                .setContentTitle(title)
                .setContentText(text)
                .setContentIntent(tap)
                .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
        }
    }
}
