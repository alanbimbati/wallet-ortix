// Ported from tangem-sdk-android@3f3599b (MIT License, Copyright (c) 2019 Tangem), see tangem-core/LICENSE.
@file:Suppress("DEPRECATION_ERROR", "DEPRECATION")

package dev.ortix.wallet.tangem

import android.nfc.tech.IsoDep
import com.tangem.Log
import java.io.IOException

internal fun IsoDep.connectInternal(onError: () -> Unit) {
    Log.nfc { "connectInternal" }
    try {
        this.connect()
    } catch (e: IOException) {
        Log.nfc { "connectInternal error $e" }
        onError()
    }
}

internal fun IsoDep.closeInternal(onError: () -> Unit) {
    Log.nfc { "closeInternal" }
    try {
        this.close()
    } catch (e: IOException) {
        Log.nfc { "closeInternal error $e" }
        onError()
    }
}