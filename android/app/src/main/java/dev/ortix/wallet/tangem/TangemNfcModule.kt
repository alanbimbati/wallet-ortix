package dev.ortix.wallet.tangem

import android.content.pm.PackageManager
import androidx.activity.ComponentActivity
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.ReadableArray
import com.facebook.react.bridge.UiThreadUtil
import com.facebook.react.bridge.WritableMap
import com.tangem.Message
import com.tangem.TangemSdk
import com.tangem.common.CompletionResult
import com.tangem.common.card.Card
import com.tangem.common.card.EllipticCurve
import com.tangem.common.core.CardSession
import com.tangem.common.core.CardSessionRunnable
import com.tangem.common.core.CompletionCallback
import com.tangem.common.core.Config
import com.tangem.common.core.TangemSdkError
import com.tangem.common.nfc.NfcAvailabilityProvider
import com.tangem.crypto.CryptoUtils
import com.tangem.crypto.bip39.BIP39Wordlist
import com.tangem.crypto.bip39.DefaultMnemonic
import com.tangem.crypto.hdWallet.DerivationPath
import com.tangem.crypto.hdWallet.bip32.ExtendedPrivateKey
import com.tangem.crypto.hdWallet.bip32.ExtendedPublicKey
import com.tangem.crypto.hdWallet.masterkey.AnyMasterKeyFactory
import com.tangem.operations.ScanTask
import com.tangem.operations.attestation.AttestationTask
import com.tangem.operations.derivation.DeriveWalletPublicKeysTask
import com.tangem.operations.pins.SetUserCodeCommand
import com.tangem.operations.sign.SignHashesCommand
import com.tangem.operations.wallet.CreateWalletTask
import com.tangem.operations.wallet.PurgeWalletCommand
import io.bluewallet.bluewallet.R
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Wallet Ortix bridge to Tangem cards and rings over NFC, built on the last MIT revision of the Tangem SDK core.
 *
 * Only public data crosses into JavaScript: card id, wallet public key, derived public keys with chain codes, and
 * signatures. Private keys never leave the chip; a BIP39 mnemonic passed to [initialize] is turned into the master
 * key here and written to the card, and nothing of it is stored.
 *
 * Card attestation runs offline, so the app never contacts Tangem's servers.
 */
class TangemNfcModule(private val ctx: ReactApplicationContext) : ReactContextBaseJavaModule(ctx) {

    override fun getName() = NAME

    private var nfc: NfcManager? = null
    private var sdk: TangemSdk? = null
    private var boundActivity: ComponentActivity? = null

    private fun hasNfc() = ctx.packageManager.hasSystemFeature(PackageManager.FEATURE_NFC)

    /** Builds the SDK on the current activity; run on the UI thread. */
    private fun sdkFor(activity: ComponentActivity): TangemSdk {
        if (boundActivity === activity) sdk?.let { return it }
        val manager = NfcManager().also {
            it.setCurrentActivity(activity)
            activity.lifecycle.addObserver(it)
        }
        val config = Config(attestationMode = AttestationTask.Mode.Offline)
        val created = TangemSdk(
            reader = manager.reader,
            viewDelegate = CardDialog(activity, manager),
            nfcAvailabilityProvider = object : NfcAvailabilityProvider {
                override fun isNfcFeatureAvailable() = hasNfc()
            },
            secureStorage = KeystoreStorage(activity),
            wordlist = wordlist(),
            config = config,
        )
        nfc = manager
        sdk = created
        boundActivity = activity
        return created
    }

    private fun wordlist() = ctx.assets.open("mnemonic_dictionary_en.txt").use { BIP39Wordlist(it) }

    private fun <T> run(promise: Promise, block: (TangemSdk, CompletionCallback<T>) -> Unit, onSuccess: (T) -> Any?) {
        UiThreadUtil.runOnUiThread {
            val activity = ctx.currentActivity as? ComponentActivity
            if (activity == null) {
                promise.reject("E_NO_ACTIVITY", "L'app non è in primo piano.")
                return@runOnUiThread
            }
            if (!hasNfc()) {
                promise.reject("E_NO_NFC", "Questo telefono non ha l'NFC.")
                return@runOnUiThread
            }
            val s = sdkFor(activity)
            if (nfc?.isNfcEnabled == false) {
                promise.reject("E_NFC_OFF", "L'NFC è spento: attivalo nelle impostazioni del telefono.")
                return@runOnUiThread
            }
            try {
                block(s) { result ->
                    when (result) {
                        is CompletionResult.Success -> try {
                            promise.resolve(onSuccess(result.data))
                        } catch (e: Exception) {
                            promise.reject("E_TANGEM", e.message ?: e.toString(), e)
                        }
                        is CompletionResult.Failure -> {
                            val notEmpty = (result.error as? TangemSdkError.ExceptionError)?.cause as? CardNotEmpty
                            when {
                                notEmpty != null -> promise.reject("E_NOT_EMPTY", notEmpty.message, notEmpty.info())
                                result.error is TangemSdkError.UserCancelled -> promise.reject("E_CANCELLED", CardDialog.describe(result.error))
                                else -> promise.reject("E_TANGEM", CardDialog.describe(result.error))
                            }
                        }
                    }
                }
            } catch (e: Exception) {
                promise.reject("E_TANGEM", e.message ?: e.toString(), e)
            }
        }
    }

    @ReactMethod
    fun getStatus(promise: Promise) {
        UiThreadUtil.runOnUiThread {
            val map = Arguments.createMap()
            map.putBoolean("supported", hasNfc())
            val adapter = android.nfc.NfcAdapter.getDefaultAdapter(ctx)
            map.putBoolean("enabled", adapter?.isEnabled == true)
            promise.resolve(map)
        }
    }

    /**
     * Reads the card and, in the same tap, derives the extended public key of every path in [paths] plus the
     * master key. Resolves with `hasWallet: false` on a card without a Bitcoin wallet, so the app can offer to
     * initialize it.
     */
    @ReactMethod
    fun scan(paths: ReadableArray, message: String?, promise: Promise) {
        val derivations = parsePaths(paths, promise) ?: return
        run<KeysResult>(promise, { s, cb ->
            s.startSessionWithRunnable(KeysTask(derivations, null), null, msg(message), null, null, null, cb)
        }) { it.toMap() }
    }

    /**
     * Creates the Bitcoin wallet on a card: from [mnemonic] (BIP39, so the user keeps a paper backup) or, when it is
     * null, generated by the chip itself (no backup possible). Then derives [paths] like [scan].
     * A card that already has a Bitcoin wallet is rejected with E_NOT_EMPTY (userInfo: cardId, backupCards) unless
     * [overwrite] is true: then that wallet is purged first, which destroys its key for good.
     */
    @ReactMethod
    fun initialize(cardId: String?, mnemonic: String?, paths: ReadableArray, message: String?, overwrite: Boolean, promise: Promise) {
        val derivations = parsePaths(paths, promise) ?: return
        val key: ExtendedPrivateKey? = try {
            mnemonic?.takeIf { it.isNotBlank() }?.let {
                AnyMasterKeyFactory(DefaultMnemonic(it.trim(), wordlist()), "").makeMasterKey(EllipticCurve.Secp256k1)
            }
        } catch (e: Exception) {
            promise.reject("E_MNEMONIC", "Le parole del seed non sono valide.")
            return
        }
        run<KeysResult>(promise, { s, cb ->
            s.startSessionWithRunnable(KeysTask(derivations, Create(key, overwrite)), cardId?.ifBlank { null }, msg(message), null, null, null, cb)
        }) { it.toMap() }
    }

    /**
     * Signs in one NFC session. [requests] is an array of `{ path, hashes: [hex] }`; resolves with an array of
     * `{ path, signatures: [hex] }` in the same order, each signature 64 bytes r||s (low-S, as the card returns it
     * canonized). Any card of the same backup set works, so no card id is required.
     */
    @ReactMethod
    fun sign(walletPublicKey: String, requests: ReadableArray, message: String?, promise: Promise) {
        val groups = try {
            (0 until requests.size()).map { i ->
                val r = requests.getMap(i) ?: throw IllegalArgumentException("richiesta vuota")
                val path = r.getString("path")?.takeIf { it.isNotEmpty() }?.let { DerivationPath(it) }
                val hashes = r.getArray("hashes") ?: throw IllegalArgumentException("hash mancanti")
                SignGroup(path, (0 until hashes.size()).map { hex(hashes.getString(it) ?: "") })
            }
        } catch (e: Exception) {
            promise.reject("E_ARGS", e.message ?: "richiesta non valida")
            return
        }
        if (groups.isEmpty() || groups.any { g -> g.hashes.isEmpty() || g.hashes.any { it.size != 32 } }) {
            promise.reject("E_ARGS", "Ogni firma richiede un hash di 32 byte.")
            return
        }
        val pub = hex(walletPublicKey)
        run<List<List<ByteArray>>>(promise, { s, cb ->
            s.startSessionWithRunnable(SignGroupsTask(pub, groups), null, msg(message), null, null, null, cb)
        }) { result ->
            val out = Arguments.createArray()
            groups.forEachIndexed { i, g ->
                val item = Arguments.createMap()
                item.putString("path", g.path?.rawPath ?: "")
                val sigs = Arguments.createArray()
                result[i].forEach { sigs.pushString(it.toHex()) }
                item.putArray("signatures", sigs)
                out.pushMap(item)
            }
            out
        }
    }

    /**
     * Sets or changes the access code of the card that holds [walletPublicKey]; any other card is refused, so a code
     * never ends up on a card the user did not mean. When the card already has a code, the SDK asks for it first.
     */
    @ReactMethod
    fun setAccessCode(walletPublicKey: String, code: String, message: String?, promise: Promise) {
        if (code.isEmpty()) {
            promise.reject("E_ARGS", "Il codice è vuoto.")
            return
        }
        val pub = hex(walletPublicKey)
        run<Unit>(promise, { s, cb ->
            s.startSessionWithRunnable(AccessCodeTask(pub, code), null, msg(message), null, null, null, cb)
        }) { null }
    }

    // ---- NFC sticker + password wallets ----

    /**
     * Encrypts [secret] with [password], checks it decrypts, writes it to an NTAG sticker and reads it back to compare
     * it before resolving. Nothing is stored on the phone. A sticker that already holds a wallet is
     * rejected with E_NOT_EMPTY (userInfo: tagId) unless its id is [overwriteTagId], i.e. the user confirmed it.
     */
    @ReactMethod
    fun writeSeedSticker(secret: String, password: String, overwriteTagId: String?, promise: Promise) {
        // Encrypting takes seconds: done before asking for the sticker, which then only has to stay for the write.
        sticker(promise, "Sto scrivendo sull'adesivo", "Wallet scritto e verificato sull'adesivo.", prepare = {
            val plain = secret.toByteArray(Charsets.UTF_8)
            val pw = password.toCharArray()
            try {
                SeedBox.seal(plain, pw).also { box ->
                    val back = SeedBox.open(box, pw)
                    check(back.contentEquals(plain)) { "Cifratura non riuscita." }
                    back.fill(0)
                }
            } finally {
                plain.fill(0)
                pw.fill(' ')
            }
        }, onTag = { tag, box ->
            SeedBox.connected(tag) { pages ->
                val id = tag.id.toHex()
                if (id != overwriteTagId && SeedBox.holdsWallet(pages)) throw StickerNotEmpty(id)
                SeedBox.write(pages, box)
                id
            }
        }, finish = { it })
    }

    /** Reads the sticker and decrypts it with [password]; resolves with the secret, which the app must not keep. */
    @ReactMethod
    fun readSeedSticker(password: String, promise: Promise) {
        sticker(promise, "Sto leggendo l'adesivo", "Adesivo letto.", prepare = {}, onTag = { tag, _ ->
            SeedBox.connected(tag) { SeedBox.read(it) }
        }, finish = { box ->
            val pw = password.toCharArray()
            try {
                val plain = SeedBox.open(box, pw)
                String(plain, Charsets.UTF_8).also { plain.fill(0) }
            } finally {
                pw.fill(' ')
            }
        })
    }

    /**
     * Sticker session: [prepare] before asking for the sticker, [onTag] while it is held (short: NFC only), [finish]
     * after it. The sheet and a vibration tell the user when the sticker is seen, when it is lost (the session goes
     * on: they tap it again) and when it can be taken away. All three run off the UI thread.
     */
    private fun <A, B> sticker(promise: Promise, working: String, doneText: String, prepare: () -> A, onTag: (android.nfc.Tag, A) -> B, finish: (B) -> String) {
        UiThreadUtil.runOnUiThread {
            val activity = ctx.currentActivity as? ComponentActivity
            if (activity == null) {
                promise.reject("E_NO_ACTIVITY", "L'app non è in primo piano.")
                return@runOnUiThread
            }
            if (!hasNfc()) {
                promise.reject("E_NO_NFC", "Questo telefono non ha l'NFC.")
                return@runOnUiThread
            }
            sdkFor(activity)
            val manager = nfc!!
            if (!manager.isNfcEnabled) {
                promise.reject("E_NFC_OFF", "L'NFC è spento: attivalo nelle impostazioni del telefono.")
                return@runOnUiThread
            }
            val sheet = CardDialog(activity, manager)
            val done = AtomicBoolean(false)
            val busy = AtomicBoolean(false)
            var failures = 0

            fun fail(e: Throwable) {
                if (!done.compareAndSet(false, true)) return
                manager.stopStickerSession()
                sheet.dismiss()
                when (e) {
                    is StickerNotEmpty -> promise.reject("E_NOT_EMPTY", e.message, Arguments.createMap().apply { putString("tagId", e.tagId) })
                    is SeedBox.WrongPassword -> promise.reject("E_PASSWORD", e.message)
                    else -> promise.reject("E_STICKER", e.message ?: e.toString())
                }
            }
            val cancel = {
                if (done.compareAndSet(false, true)) {
                    manager.stopStickerSession()
                    sheet.dismiss()
                    promise.reject("E_CANCELLED", "Operazione annullata.")
                }
            }

            sheet.sticker("Un momento…", "Preparo i dati: non avvicinare ancora l'adesivo.", spinning = true, onCancel = cancel)
            Thread {
                val prepared = try {
                    prepare()
                } catch (e: Throwable) {
                    fail(e)
                    return@Thread
                }
                UiThreadUtil.runOnUiThread start@{
                    if (done.get()) return@start
                    sheet.sticker("Avvicina l'adesivo NFC", "Appoggialo al retro del telefono. Vibra quando lo vede.", onCancel = cancel)
                    // called on an NFC binder thread, where the work can stay
                    manager.startStickerSession { tag ->
                        if (done.get() || !busy.compareAndSet(false, true)) return@startStickerSession
                        try {
                            vibrate(80)
                            val why = SeedBox.unsupported(tag)
                            if (why != null) {
                                sheet.sticker("Questo chip non va bene", "Lo vedo, ma $why. Avvicina un NTAG215, un NTAG216 o un compatibile.", iconRes = R.drawable.ortix_ic_warning, onCancel = cancel)
                                return@startStickerSession
                            }
                            sheet.sticker("Adesivo trovato: tienilo fermo", "$working. Non allontanarlo finché non te lo dico.", spinning = true)
                            val result = onTag(tag, prepared)
                            sheet.sticker("Fatto, puoi allontanarlo", doneText, iconRes = R.drawable.ortix_ic_done)
                            vibrate(60, 80, 60)
                            val out = finish(result)
                            Thread.sleep(DONE_MS)
                            if (done.compareAndSet(false, true)) {
                                manager.stopStickerSession()
                                sheet.dismiss()
                                promise.resolve(out)
                            }
                        } catch (e: Throwable) {
                            vibrate(400)
                            // moved away (IOException, or SecurityException for a tag already replaced): same session, new tap
                            val retry = (e is java.io.IOException || e is SecurityException) && ++failures < MAX_STICKER_FAILURES
                            if (retry) {
                                sheet.sticker("Contatto perso", "Allontana l'adesivo e riavvicinalo: ricomincio da capo.", iconRes = R.drawable.ortix_ic_warning, onCancel = cancel)
                            } else if (e is java.io.IOException || e is SecurityException) {
                                fail(Exception("Non riesco a completare l'operazione dopo $failures tentativi. L'adesivo può essere protetto o difettoso, oppure è su una superficie metallica. (${e.javaClass.simpleName}: ${e.message})"))
                            } else {
                                fail(e)
                            }
                        } finally {
                            if (done.get()) sheet.dismiss() // cancelled just as the sticker arrived
                            busy.set(false)
                        }
                    }
                }
            }.start()
        }
    }

    /** Vibrates for [ms]; with more values: on, off, on… */
    @Suppress("DEPRECATION")
    private fun vibrate(vararg ms: Long) {
        val vibrator = ctx.getSystemService(android.content.Context.VIBRATOR_SERVICE) as? android.os.Vibrator
        runCatching { vibrator?.vibrate(longArrayOf(0) + ms, -1) }
    }

    private fun msg(body: String?) = body?.takeIf { it.isNotBlank() }?.let { Message(body = it) }

    private fun parsePaths(paths: ReadableArray, promise: Promise): List<DerivationPath>? = try {
        (0 until paths.size()).map { DerivationPath(paths.getString(it) ?: "") }
    } catch (e: Exception) {
        promise.reject("E_PATH", "Percorso di derivazione non valido: ${e.message}")
        null
    }

    class Create(val key: ExtendedPrivateKey?, val overwrite: Boolean = false)

    class StickerNotEmpty(val tagId: String) : Exception("Questo adesivo contiene già un wallet.")

    class CardNotEmpty(private val cardId: String, private val backupCards: Int) : Exception("Questa carta ha già un wallet Bitcoin.") {
        fun info(): WritableMap = Arguments.createMap().apply {
            putString("cardId", cardId)
            putInt("backupCards", backupCards)
        }
    }

    class KeysResult(val card: Card, val walletKey: ByteArray?, val chainCode: ByteArray?, val keys: Map<DerivationPath, ExtendedPublicKey>) {
        fun toMap(): WritableMap {
            val m = Arguments.createMap()
            m.putString("cardId", card.cardId)
            m.putString("firmware", card.firmwareVersion.stringValue)
            m.putString("batchId", card.batchId)
            m.putBoolean("keysImportAllowed", card.settings.isKeysImportAllowed)
            m.putBoolean("hasWallet", walletKey != null)
            m.putBoolean("isHd", chainCode != null)
            m.putInt("backupCards", card.backupStatus?.linkedCardsCount ?: 0)
            walletKey?.let { m.putString("walletPublicKey", it.toHex()) }
            chainCode?.let { m.putString("chainCode", it.toHex()) }
            val arr = Arguments.createArray()
            keys.forEach { (path, k) ->
                val item = Arguments.createMap()
                item.putString("path", path.rawPath)
                item.putString("publicKey", CryptoUtils.compressPublicKey(k.publicKey).toHex())
                item.putString("chainCode", k.chainCode.toHex())
                arr.pushMap(item)
            }
            m.putArray("keys", arr)
            return m
        }
    }

    /** Scan (with offline attestation), optionally create the wallet, then derive every requested path. */
    private class KeysTask(private val paths: List<DerivationPath>, private val create: Create?) : CardSessionRunnable<KeysResult> {
        override fun run(session: CardSession, callback: CompletionCallback<KeysResult>) {
            ScanTask().run(session) { scanned ->
                when (scanned) {
                    is CompletionResult.Failure -> callback(CompletionResult.Failure(scanned.error))
                    is CompletionResult.Success -> {
                        val existing = scanned.data.wallets.firstOrNull { it.curve == EllipticCurve.Secp256k1 }
                        val card = scanned.data
                        when {
                            create != null && existing != null && !create.overwrite -> callback(CompletionResult.Failure(
                                TangemSdkError.ExceptionError(CardNotEmpty(card.cardId, card.backupStatus?.linkedCardsCount ?: 0)),
                            ))
                            create != null && existing != null -> PurgeWalletCommand(existing.publicKey).run(session) { purged ->
                                when (purged) {
                                    is CompletionResult.Failure -> callback(CompletionResult.Failure(purged.error))
                                    is CompletionResult.Success -> create(session, create, callback)
                                }
                            }
                            create != null -> create(session, create, callback)
                            existing == null -> callback(CompletionResult.Success(KeysResult(session.environment.card!!, null, null, emptyMap())))
                            else -> derive(session, existing.publicKey, existing.chainCode, callback)
                        }
                    }
                }
            }
        }

        private fun create(session: CardSession, create: Create, callback: CompletionCallback<KeysResult>) =
            CreateWalletTask(EllipticCurve.Secp256k1, create.key).run(session) { made ->
                when (made) {
                    is CompletionResult.Failure -> callback(CompletionResult.Failure(made.error))
                    is CompletionResult.Success -> derive(session, made.data.wallet.publicKey, made.data.wallet.chainCode, callback)
                }
            }

        private fun derive(session: CardSession, walletKey: ByteArray, chainCode: ByteArray?, callback: CompletionCallback<KeysResult>) {
            val card = session.environment.card!!
            if (chainCode == null || paths.isEmpty()) {
                // Non-HD cards (first generation) have one key and cannot derive BIP32 paths.
                callback(CompletionResult.Success(KeysResult(card, CryptoUtils.compressPublicKey(walletKey), chainCode, emptyMap())))
                return
            }
            DeriveWalletPublicKeysTask(walletKey, paths).run(session) { derived ->
                when (derived) {
                    is CompletionResult.Failure -> callback(CompletionResult.Failure(derived.error))
                    is CompletionResult.Success -> callback(CompletionResult.Success(
                        KeysResult(session.environment.card ?: card, CryptoUtils.compressPublicKey(walletKey), chainCode, derived.data),
                    ))
                }
            }
        }
    }

    private class AccessCodeTask(private val walletKey: ByteArray, private val code: String) : CardSessionRunnable<Unit> {
        override fun run(session: CardSession, callback: CompletionCallback<Unit>) {
            ScanTask().run(session) { scanned ->
                when (scanned) {
                    is CompletionResult.Failure -> callback(CompletionResult.Failure(scanned.error))
                    is CompletionResult.Success -> {
                        val card = scanned.data
                        val ours = card.wallets.any {
                            it.curve == EllipticCurve.Secp256k1 && CryptoUtils.compressPublicKey(it.publicKey).contentEquals(walletKey)
                        }
                        when {
                            !ours -> callback(CompletionResult.Failure(TangemSdkError.WalletNotFound()))
                            !card.settings.isSettingAccessCodeAllowed -> callback(CompletionResult.Failure(TangemSdkError.AccessCodeCannotBeChanged()))
                            else -> SetUserCodeCommand.changeAccessCode(code).run(session) { set ->
                                when (set) {
                                    is CompletionResult.Failure -> callback(CompletionResult.Failure(set.error))
                                    is CompletionResult.Success -> callback(CompletionResult.Success(Unit))
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    class SignGroup(val path: DerivationPath?, val hashes: List<ByteArray>)

    /** One SIGN command per derivation path, all in the same NFC session; results keep the request order. */
    private class SignGroupsTask(private val walletKey: ByteArray, private val groups: List<SignGroup>) : CardSessionRunnable<List<List<ByteArray>>> {
        override fun run(session: CardSession, callback: CompletionCallback<List<List<ByteArray>>>) = next(0, mutableListOf(), session, callback)

        private fun next(i: Int, acc: MutableList<List<ByteArray>>, session: CardSession, callback: CompletionCallback<List<List<ByteArray>>>) {
            if (i >= groups.size) {
                callback(CompletionResult.Success(acc))
                return
            }
            val g = groups[i]
            SignHashesCommand(g.hashes.toTypedArray(), walletKey, g.path).run(session) { res ->
                when (res) {
                    is CompletionResult.Failure -> callback(CompletionResult.Failure(res.error))
                    is CompletionResult.Success -> {
                        acc.add(res.data.signatures)
                        next(i + 1, acc, session, callback)
                    }
                }
            }
        }
    }

    companion object {
        const val NAME = "TangemNfc"
        private const val MAX_STICKER_FAILURES = 4
        private const val DONE_MS = 900L

        private fun hex(s: String): ByteArray {
            require(s.length % 2 == 0 && s.all { it in '0'..'9' || it in 'a'..'f' || it in 'A'..'F' }) { "esadecimale non valido" }
            return ByteArray(s.length / 2) { s.substring(it * 2, it * 2 + 2).toInt(16).toByte() }
        }

        private fun ByteArray.toHex() = joinToString("") { "%02x".format(it) }
    }
}
