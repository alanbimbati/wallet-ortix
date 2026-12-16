// Ported from tangem-sdk-android@3f3599b (MIT License, Copyright (c) 2019 Tangem), see tangem-core/LICENSE.
@file:Suppress("DEPRECATION_ERROR", "DEPRECATION")

package dev.ortix.wallet.tangem

import android.app.Activity
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.nfc.NfcAdapter
import android.nfc.Tag
import android.nfc.tech.IsoDep
import android.os.Bundle
import androidx.lifecycle.DefaultLifecycleObserver
import androidx.lifecycle.LifecycleOwner
import com.tangem.Log
import com.tangem.common.extensions.VoidCallback
import com.tangem.common.nfc.ReadingActiveListener

/**
 * Helps use NFC, leveraging Android NFC functionality.
 * Launches [NfcAdapter], manages it with [Activity] lifecycle,
 * enables and disables Nfc Reading Mode, receives NFC [Tag].
 */
class NfcManager : NfcAdapter.ReaderCallback, ReadingActiveListener, DefaultLifecycleObserver {

    override var readingIsActive: Boolean = false
        set(value) {
            Log.nfc { "set readingIsActive $value" }
            field = value
        }

    val reader = NfcReader()

    val isNfcEnabled: Boolean
        get() = nfcAdapter?.isEnabled == true

    private val onTagDiscoveredListeners: MutableList<VoidCallback> = mutableListOf()
    private var activity: Activity? = null
    private var nfcAdapter: NfcAdapter? = null
    private var isReaderModeEnabled: Boolean = false

    private val mBroadcastReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) {
            val action = intent.action ?: return
            if (action == NfcAdapter.ACTION_ADAPTER_STATE_CHANGED &&
                intent.getIntExtra(NfcAdapter.EXTRA_ADAPTER_STATE, NfcAdapter.STATE_ON) == NfcAdapter.STATE_ON
            ) {
                enableReaderMode()
            }
        }
    }

    /** Wallet Ortix: during a sticker session every tag goes here instead of the Tangem reader. */
    @Volatile
    private var stickerHandler: ((Tag) -> Unit)? = null

    /** Restarts the polling, so that a sticker already lying under the phone is discovered too. */
    fun startStickerSession(handler: (Tag) -> Unit) {
        stickerHandler = handler
        enableReaderMode()
    }

    fun stopStickerSession() {
        stickerHandler = null
    }

    override fun onTagDiscovered(tag: Tag?) {
        Log.info { "NFC tag is discovered readingIsActive $readingIsActive" }
        val sticker = stickerHandler
        if (sticker != null && tag != null) {
            sticker(tag)
            return
        }
        onTagDiscoveredListeners.forEach { it.invoke() }
        if (readingIsActive) reader.onTagDiscovered(tag) else ignoreTag(tag)
    }

    fun addTagDiscoveredListener(listener: VoidCallback) {
        onTagDiscoveredListeners.add(listener)
    }

    fun removeTagDiscoveredListener(listener: VoidCallback) {
        onTagDiscoveredListeners.remove(listener)
    }

    override fun onForceEnableReadingMode() {
        enableReaderModeIfNfcEnabled()
    }

    override fun onForceDisableReadingMode() {
        disableReaderMode()
    }

    fun setCurrentActivity(activity: Activity) {
        this.activity = activity
        nfcAdapter = NfcAdapter.getDefaultAdapter(activity)
    }

    override fun onCreate(owner: LifecycleOwner) {
        super.onCreate(owner)
        val filter = IntentFilter(NfcAdapter.ACTION_ADAPTER_STATE_CHANGED)
        activity?.registerReceiver(mBroadcastReceiver, filter)
    }

    override fun onStart(owner: LifecycleOwner) {
        reader.listener = this
        enableReaderModeIfNfcEnabled()
    }

    override fun onStop(owner: LifecycleOwner) {
        disableReaderMode()
        reader.stopSession(true)
        reader.listener = null
    }

    override fun onDestroy(owner: LifecycleOwner) {
        activity?.unregisterReceiver(mBroadcastReceiver)
        activity = null
        nfcAdapter = null
    }

    private fun enableReaderModeIfNfcEnabled() {
        val nfcEnabled = nfcAdapter?.isEnabled == true

        if (nfcEnabled) {
            enableReaderMode()
        }
    }

    private fun enableReaderMode() {
        Log.nfc { "enableReaderMode isReaderModeEnabled $isReaderModeEnabled" }
        if (activity?.isDestroyed == false) {
            if (isReaderModeEnabled) {
                disableReaderMode()
                Thread.sleep(DELAY_BEFORE_ENABLE)
            }
            if (stickerHandler != null) {
                // system sound on discovery, and no presence check in the middle of a write
                val extras = Bundle().apply { putInt(NfcAdapter.EXTRA_READER_PRESENCE_CHECK_DELAY, STICKER_PRESENCE_CHECK_MS) }
                nfcAdapter?.enableReaderMode(activity, this, READER_FLAGS and NfcAdapter.FLAG_READER_NO_PLATFORM_SOUNDS.inv(), extras)
            } else {
                nfcAdapter?.enableReaderMode(activity, this, READER_FLAGS, Bundle())
            }
            isReaderModeEnabled = true
        }
    }

    private fun disableReaderMode() {
        Log.nfc { "disableReaderMode $isReaderModeEnabled" }
        if (activity?.isDestroyed == false && isReaderModeEnabled) {
            nfcAdapter?.disableReaderMode(activity)
            isReaderModeEnabled = false
        }
    }

    private fun ignoreTag(tag: Tag?) {
        Log.nfc { "NFC tag is ignored" }
        // Not stickers: Android would keep hiding them from a session started while they are still in place
        if (IsoDep.get(tag) != null) nfcAdapter?.ignore(tag, IGNORE_DEBOUNCE_MS, null, null)
        IsoDep.get(tag)?.closeInternal(
            onError = {
                Log.nfc { "ignoreTag close failure" }
            },
        )
    }

    private companion object {
        // reader mode flags: listen for type A (not B), skipping ndef check
        const val READER_FLAGS = NfcAdapter.FLAG_READER_NFC_A or
            NfcAdapter.FLAG_READER_NFC_V or
            NfcAdapter.FLAG_READER_SKIP_NDEF_CHECK or
            NfcAdapter.FLAG_READER_NO_PLATFORM_SOUNDS

        const val IGNORE_DEBOUNCE_MS = 1_500
        const val STICKER_PRESENCE_CHECK_MS = 1_000
        private const val DELAY_BEFORE_ENABLE = 300L
    }
}