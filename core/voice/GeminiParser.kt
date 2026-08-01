package com.example.pos.core.voice

import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import java.net.HttpURLConnection
import java.net.URL
import org.json.JSONObject

class GeminiParser {
    // Moved key into a cloud proxy for safe, zero-client footprint calls
    private val CLOUD_FUNCTION_URL = "https://us-central1-your-project.cloudfunctions.net/parseAppointments"

    suspend fun parseAppointments(transcript: String): String? {
        return withContext(Dispatchers.IO) {
            try {
                val url = URL(CLOUD_FUNCTION_URL)
                val connection = url.openConnection() as HttpURLConnection
                connection.requestMethod = "POST"
                connection.setRequestProperty("Content-Type", "application/json")
                
                connection.doOutput = true
                val payload = JSONObject().apply {
                    put("transcript", transcript)
                    // Upgraded model to gemini-2.5-flash-lite on free tier proxy
                    put("model", "gemini-2.5-flash-lite") 
                }
                
                connection.outputStream.use { os ->
                    val input = payload.toString().toByteArray(Charsets.UTF_8)
                    os.write(input, 0, input.size)
                }

                if (connection.responseCode == HttpURLConnection.HTTP_OK) {
                    connection.inputStream.bufferedReader().readText()
                } else null
            } catch (e: Exception) {
                e.printStackTrace()
                null
            }
        }
    }
}
