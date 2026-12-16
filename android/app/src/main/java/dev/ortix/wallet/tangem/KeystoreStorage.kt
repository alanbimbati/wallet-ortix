package dev.ortix.wallet.tangem

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import com.tangem.common.services.secure.SecureStorage
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * The SDK's [SecureStorage] (it keeps the terminal key used to link this phone to the card, and the
 * list of cards already attested). Values are encrypted with an AES-GCM key that never leaves the
 * Android Keystore. Nothing in here can move funds: the wallet key stays on the card.
 */
class KeystoreStorage(context: Context) : SecureStorage {
    private val prefs = context.getSharedPreferences("tangem_secure", Context.MODE_PRIVATE)

    private val key: SecretKey by lazy {
        val ks = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
        (ks.getEntry(ALIAS, null) as? KeyStore.SecretKeyEntry)?.secretKey ?: KeyGenerator
            .getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
            .apply {
                init(
                    KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
                        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                        .setKeySize(256)
                        .build(),
                )
            }.generateKey()
    }

    override fun get(account: String): ByteArray? {
        val stored = prefs.getString(account, null) ?: return null
        return try {
            val raw = Base64.decode(stored, Base64.NO_WRAP)
            val cipher = Cipher.getInstance(TRANSFORM)
            cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(128, raw, 0, 12))
            cipher.doFinal(raw, 12, raw.size - 12)
        } catch (_: Exception) {
            null
        }
    }

    override fun getAsString(key: String): String? = get(key)?.toString(Charsets.UTF_8)

    override fun store(key: String, value: String) = store(value.toByteArray(Charsets.UTF_8), key)

    override fun store(data: ByteArray, account: String) {
        val cipher = Cipher.getInstance(TRANSFORM)
        cipher.init(Cipher.ENCRYPT_MODE, key)
        val out = cipher.iv + cipher.doFinal(data)
        prefs.edit().putString(account, Base64.encodeToString(out, Base64.NO_WRAP)).apply()
    }

    override fun storeKey(key: ByteArray, account: String) = store(key, account)

    override fun delete(account: String) {
        prefs.edit().remove(account).apply()
    }

    private companion object {
        const val ALIAS = "custode_sdk_storage"
        const val TRANSFORM = "AES/GCM/NoPadding"
    }
}
