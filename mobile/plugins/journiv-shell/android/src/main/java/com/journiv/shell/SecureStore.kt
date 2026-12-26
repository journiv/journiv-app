package com.journiv.shell

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyPermanentlyInvalidatedException
import android.security.keystore.KeyProperties
import android.util.Base64
import java.io.IOException
import java.security.GeneralSecurityException
import java.security.KeyStore
import java.security.UnrecoverableKeyException
import javax.crypto.AEADBadTagException
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

/** Small secrets by key. */
interface SecretStore {
    suspend fun read(key: String): String?
    suspend fun write(key: String, value: String)
    suspend fun delete(key: String)

    /**
     * Deletes the secret only if it is still [value], with nothing written in
     * between. Returns whether it was.
     */
    suspend fun delete(key: String, ifStill: String): Boolean
}

/**
 * Secrets encrypted with a key that never leaves this phone's Keystore. Android
 * deletes both with the app. Each use has its own [namespace], and one object.
 */
class SecureStore(context: Context, namespace: String) : SecretStore {
    private val keyName = "journiv.$namespace"
    private val files = context.getSharedPreferences("journiv.secrets.$namespace", Context.MODE_PRIVATE)
    private val lock = Mutex()

    override suspend fun read(key: String): String? = exclusively { stored(key) }

    override suspend fun write(key: String, value: String) = exclusively {
        val sealed = try {
            seal(key, value)
        } catch (error: GeneralSecurityException) {
            // Some phones lose or break a key, for instance in a system update.
            // What it had sealed is lost then, so start again with a new one.
            keyStore().deleteEntry(keyName)
            seal(key, value)
        }
        save { putString(key, sealed) }
    }

    override suspend fun delete(key: String) = exclusively { save { remove(key) } }

    override suspend fun delete(key: String, ifStill: String): Boolean = exclusively {
        if (stored(key) != ifStill) return@exclusively false
        save { remove(key) }
        true
    }

    private suspend fun <T> exclusively(work: () -> T): T =
        withContext(Dispatchers.IO) { lock.withLock { work() } }

    private fun save(change: android.content.SharedPreferences.Editor.() -> Unit) {
        val saved = files.edit().apply(change).commit()
        if (!saved) throw IOException("The phone's storage couldn't be written")
    }

    /**
     * Null also when the secret can never be read again. Throws when it can't be
     * read now, which may pass.
     */
    private fun stored(key: String): String? {
        val sealed = files.getString(key, null) ?: return null
        return try {
            val secretKey = keyStore().getKey(keyName, null) as SecretKey? ?: return null
            val bytes = Base64.decode(sealed, Base64.NO_WRAP)
            val cipher = Cipher.getInstance(CIPHER)
            cipher.init(Cipher.DECRYPT_MODE, secretKey, GCMParameterSpec(TAG_BITS, bytes, 0, IV_BYTES))
            cipher.updateAAD(key.toByteArray())
            String(cipher.doFinal(bytes, IV_BYTES, bytes.size - IV_BYTES))
        } catch (error: AEADBadTagException) {
            null
        } catch (error: KeyPermanentlyInvalidatedException) {
            null
        } catch (error: UnrecoverableKeyException) {
            null
        }
    }

    /** Sealed together with its [key], so one can't be passed off as another. */
    private fun seal(key: String, value: String): String {
        val cipher = Cipher.getInstance(CIPHER)
        cipher.init(Cipher.ENCRYPT_MODE, keyStore().getKey(keyName, null) as SecretKey? ?: newKey())
        cipher.updateAAD(key.toByteArray())
        val sealed = cipher.doFinal(value.toByteArray())
        return Base64.encodeToString(cipher.iv + sealed, Base64.NO_WRAP)
    }

    private fun newKey(): SecretKey {
        val purposes = KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
        val spec = KeyGenParameterSpec.Builder(keyName, purposes)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build()
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE)
            .apply { init(spec) }
            .generateKey()
    }

    private fun keyStore() = KeyStore.getInstance(KEYSTORE).apply { load(null) }

    private companion object {
        const val KEYSTORE = "AndroidKeyStore"
        const val CIPHER = "AES/GCM/NoPadding"
        const val IV_BYTES = 12
        const val TAG_BITS = 128
    }
}
