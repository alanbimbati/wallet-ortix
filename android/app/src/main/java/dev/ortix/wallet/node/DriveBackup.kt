package dev.ortix.wallet.node

import android.content.Context
import android.net.Uri
import android.util.Base64
import okhttp3.FormBody
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.io.IOException
import java.net.InetAddress
import java.net.ServerSocket
import java.net.SocketException
import java.net.URLDecoder
import java.security.MessageDigest
import java.security.SecureRandom
import java.util.concurrent.TimeUnit

/**
 * The channel backup in the user's Google Drive, in the app's hidden folder (appDataFolder): the app sees only its own
 * files there, and the user sees none of them in Drive. No Google library and no Play Services: the login happens in
 * the phone's browser (OAuth for installed apps, PKCE, answer on 127.0.0.1), then plain HTTPS calls to the Drive API.
 * On another phone, after the 24 words, the same login finds the file again by its name, which comes from the seed.
 */
class DriveBackup(context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences("ortix_drive_backup", Context.MODE_PRIVATE)
    private val http = OkHttpClient.Builder().callTimeout(60, TimeUnit.SECONDS).build()
    private var accessToken: String? = null
    private var accessExpiry = 0L
    @Volatile private var loginSocket: ServerSocket? = null

    class LoginCancelled : IOException("Login cancelled")

    val isConfigured get() = CLIENT_ID.isNotEmpty()
    val isLinked get() = prefs.getString(REFRESH, null) != null
    /** The Google account, as the user knows it */
    val account get() = prefs.getString(EMAIL, "") ?: ""
    val lastSaved get() = prefs.getLong(LAST, 0)
    /** Why the last write failed, null if it worked */
    val error: String? get() = prefs.getString(ERROR, null)

    fun isCurrent(contents: String) = prefs.getString(HASH, null) == ChannelBackup.sha256(contents)

    /**
     * Opens Google's login page with [open] and waits for the browser to come back to 127.0.0.1. Blocks: not on the main
     * thread. Returns the account. [cancelLogin] stops the wait.
     */
    fun login(open: (Uri) -> Unit, done: Uri): String {
        check(isConfigured) { "Google Drive is not configured in this build" }
        val verifier = randomToken()
        val state = randomToken()
        ServerSocket(0, 1, InetAddress.getByName("127.0.0.1")).use { server ->
            loginSocket = server
            server.soTimeout = LOGIN_TIMEOUT_MS
            val redirect = "http://127.0.0.1:${server.localPort}"
            open(
                Uri.parse(AUTH_URL).buildUpon()
                    .appendQueryParameter("client_id", CLIENT_ID)
                    .appendQueryParameter("redirect_uri", redirect)
                    .appendQueryParameter("response_type", "code")
                    .appendQueryParameter("scope", SCOPES)
                    .appendQueryParameter("code_challenge", challengeOf(verifier))
                    .appendQueryParameter("code_challenge_method", "S256")
                    .appendQueryParameter("state", state)
                    .appendQueryParameter("access_type", "offline")
                    .appendQueryParameter("prompt", "consent select_account")
                    .build(),
            )
            try {
                while (true) {
                    server.accept().use { socket ->
                        // browsers open spare connections that never send anything: do not wait on them
                        socket.soTimeout = 5_000
                        val line = try {
                            socket.getInputStream().bufferedReader().readLine()
                        } catch (e: java.net.SocketTimeoutException) {
                            null
                        } ?: return@use
                        val query = queryOf(line)
                        val out = socket.getOutputStream()
                        if (query["state"] != state) {
                            // the browser asking for /favicon.ico, or a page that is not ours
                            out.write("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".toByteArray())
                            return@use
                        }
                        val page = donePage(done, query.containsKey("code"))
                        out.write("HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: ${page.size}\r\nConnection: close\r\n\r\n".toByteArray())
                        out.write(page)
                        out.flush()
                        val code = query["code"] ?: throw IOException(query["error"] ?: "No answer from Google")
                        return finishLogin(code, verifier, redirect)
                    }
                }
            } catch (e: SocketException) {
                if (loginSocket == null) throw LoginCancelled()
                throw e
            } finally {
                loginSocket = null
            }
        }
    }

    fun cancelLogin() {
        val socket = loginSocket
        loginSocket = null
        runCatching { socket?.close() }
    }

    private fun finishLogin(code: String, verifier: String, redirect: String): String {
        val json = post(
            TOKEN_URL,
            FormBody.Builder()
                .add("code", code)
                .add("client_id", CLIENT_ID)
                .add("client_secret", CLIENT_SECRET)
                .add("redirect_uri", redirect)
                .add("grant_type", "authorization_code")
                .add("code_verifier", verifier)
                .build(),
        )
        val refresh = json.optString("refresh_token").ifEmpty { throw IOException("Google gave no refresh token") }
        val email = emailOf(json.optString("id_token"))
        accessToken = json.getString("access_token")
        accessExpiry = System.currentTimeMillis() + json.optLong("expires_in", 3600) * 1000 - 60_000
        prefs.edit().clear().putString(REFRESH, refresh).putString(EMAIL, email).apply()
        return email
    }

    /** Forgets the account here and tells Google. The file stays in Drive. */
    fun unlink() {
        prefs.getString(REFRESH, null)?.let { token ->
            runCatching { http.newCall(Request.Builder().url(REVOKE_URL).post(FormBody.Builder().add("token", token).build()).build()).execute().close() }
        }
        accessToken = null
        prefs.edit().clear().apply()
    }

    /** Writes the file (created the first time) and reads it back. Throws, and remembers why. */
    fun write(name: String, contents: String) {
        try {
            val id = find(name)
            val media = contents.toRequestBody(TEXT)
            if (id == null) {
                val metadata = JSONObject().put("name", name).put("parents", org.json.JSONArray().put("appDataFolder")).toString()
                val body = MultipartBody.Builder().setType("multipart/related".toMediaType())
                    .addPart(metadata.toRequestBody("application/json; charset=utf-8".toMediaType()))
                    .addPart(media)
                    .build()
                call(Request.Builder().url("$UPLOAD_URL?uploadType=multipart").post(body)).close()
            } else {
                call(Request.Builder().url("$UPLOAD_URL/$id?uploadType=media").patch(media)).close()
            }
            if (read(name)?.trim() != contents.trim()) throw IOException("The file in Drive does not hold what was written")
            prefs.edit().putString(HASH, ChannelBackup.sha256(contents)).putLong(LAST, System.currentTimeMillis()).remove(ERROR).apply()
        } catch (e: Exception) {
            prefs.edit().putString(ERROR, e.message ?: e.javaClass.simpleName).apply()
            throw e
        }
    }

    /** The file of this name in the app's folder, null if there is none */
    fun read(name: String): String? {
        val id = find(name) ?: return null
        return call(Request.Builder().url("$FILES_URL/$id?alt=media").get()).use { it.body?.string() ?: "" }
    }

    private fun find(name: String): String? {
        val url = FILES_URL.toHttpUrl().newBuilder()
            .addQueryParameter("spaces", "appDataFolder")
            .addQueryParameter("q", "name = '${name.replace("'", "\\'")}' and trashed = false")
            .addQueryParameter("orderBy", "modifiedTime desc")
            .addQueryParameter("fields", "files(id)")
            .build()
        val files = call(Request.Builder().url(url).get()).use { JSONObject(it.body?.string() ?: "") }.getJSONArray("files")
        return if (files.length() > 0) files.getJSONObject(0).getString("id") else null
    }

    private fun call(builder: Request.Builder): okhttp3.Response {
        val response = http.newCall(builder.header("Authorization", "Bearer ${token()}").build()).execute()
        if (!response.isSuccessful) {
            val code = response.code
            response.close()
            if (code == 401) accessToken = null
            throw IOException("Google Drive: HTTP $code")
        }
        return response
    }

    @Synchronized
    private fun token(): String {
        accessToken?.let { if (System.currentTimeMillis() < accessExpiry) return it }
        val refresh = prefs.getString(REFRESH, null) ?: throw IOException("Not logged in to Google")
        val json = try {
            post(
                TOKEN_URL,
                FormBody.Builder()
                    .add("refresh_token", refresh)
                    .add("client_id", CLIENT_ID)
                    .add("client_secret", CLIENT_SECRET)
                    .add("grant_type", "refresh_token")
                    .build(),
            )
        } catch (e: Refused) {
            // access taken away in the Google account, or the password changed: a new login is needed
            if (e.error == "invalid_grant") throw IOException("Google login expired: log in again")
            throw e
        }
        accessExpiry = System.currentTimeMillis() + json.optLong("expires_in", 3600) * 1000 - 60_000
        return json.getString("access_token").also { accessToken = it }
    }

    private class Refused(val error: String) : IOException("Google: $error")

    private fun post(url: String, body: RequestBody): JSONObject =
        http.newCall(Request.Builder().url(url).post(body).build()).execute().use {
            val json = runCatching { JSONObject(it.body?.string() ?: "") }.getOrDefault(JSONObject())
            if (!it.isSuccessful) throw Refused(json.optString("error", "HTTP ${it.code}"))
            json
        }

    companion object {
        /**
         * OAuth client of type "Desktop app" in the Wallet Ortix Google Cloud project. For installed apps Google does not
         * treat the secret as secret (it ships in every copy): PKCE protects the login. Empty = Drive hidden in the app.
         */
        const val CLIENT_ID = ""
        const val CLIENT_SECRET = ""

        private const val AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
        private const val TOKEN_URL = "https://oauth2.googleapis.com/token"
        private const val REVOKE_URL = "https://oauth2.googleapis.com/revoke"
        private const val FILES_URL = "https://www.googleapis.com/drive/v3/files"
        private const val UPLOAD_URL = "https://www.googleapis.com/upload/drive/v3/files"
        private const val SCOPES = "openid email https://www.googleapis.com/auth/drive.appdata"
        private const val LOGIN_TIMEOUT_MS = 10 * 60 * 1000
        private val TEXT = "text/plain; charset=utf-8".toMediaType()

        private const val REFRESH = "refresh"
        private const val EMAIL = "email"
        private const val HASH = "hash"
        private const val LAST = "last"
        private const val ERROR = "error"

        private const val BASE64URL = Base64.URL_SAFE or Base64.NO_PADDING or Base64.NO_WRAP

        fun randomToken(): String = Base64.encodeToString(ByteArray(32).also { SecureRandom().nextBytes(it) }, BASE64URL)

        fun challengeOf(verifier: String): String =
            Base64.encodeToString(MessageDigest.getInstance("SHA-256").digest(verifier.toByteArray()), BASE64URL)

        /** "GET /?code=4%2F0A&state=x HTTP/1.1" → {code=4/0A, state=x} */
        fun queryOf(requestLine: String): Map<String, String> {
            val target = requestLine.split(' ').getOrNull(1) ?: return emptyMap()
            val query = target.substringAfter('?', "")
            if (query.isEmpty()) return emptyMap()
            return query.split('&').mapNotNull { pair ->
                val key = pair.substringBefore('=')
                if (key.isEmpty()) null else URLDecoder.decode(key, "UTF-8") to URLDecoder.decode(pair.substringAfter('=', ""), "UTF-8")
            }.toMap()
        }

        /** The email in the id_token Google just sent over TLS: shown to the user, not trusted for anything else. */
        fun emailOf(idToken: String): String = runCatching {
            val payload = idToken.split('.')[1]
            JSONObject(String(Base64.decode(payload, BASE64URL))).optString("email")
        }.getOrDefault("")

        /** Brings the user back to the app: the browser opens [done], an intent only Wallet Ortix answers. */
        private fun donePage(done: Uri, ok: Boolean): ByteArray {
            val text = if (ok) "Fatto. Torna a Wallet Ortix." else "Accesso non riuscito. Torna a Wallet Ortix."
            return """<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>Wallet Ortix</title></head><body style="font-family:sans-serif;text-align:center;padding-top:20vh">
<p>$text</p><p><a href="$done">Apri Wallet Ortix</a></p><script>location.href = "$done";</script></body></html>""".toByteArray()
        }
    }
}
