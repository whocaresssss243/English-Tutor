package com.example.pos.core.voice

import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.speech.RecognitionListener
import android.speech.RecognizerIntent
import android.speech.SpeechRecognizer
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow

class VoiceEngineLifecycleController(private val context: Context) {
    private val _voiceState = MutableStateFlow<VoiceState>(VoiceState.Idle)
    val voiceState: StateFlow<VoiceState> = _voiceState.asStateFlow()

    private var speechRecognizer: SpeechRecognizer? = null
    
    // Vosk/Offline preferred configuration
    private var primaryLanguage: String = "en-IN"
    
    fun setLanguage(bcp47: String) {
        primaryLanguage = bcp47
    }

    fun startListening() {
        if (!SpeechRecognizer.isRecognitionAvailable(context)) {
            _voiceState.value = VoiceState.Error("Speech recognition not available on this device", false)
            return
        }

        speechRecognizer = SpeechRecognizer.createSpeechRecognizer(context).apply {
            setRecognitionListener(object : RecognitionListener {
                override fun onReadyForSpeech(params: Bundle?) {
                    _voiceState.value = VoiceState.Listening
                }

                override fun onBeginningOfSpeech() {}
                override fun onRmsChanged(rmsdB: Float) {}
                override fun onBufferReceived(buffer: ByteArray?) {}
                
                override fun onEndOfSpeech() {
                    _voiceState.value = VoiceState.Processing("Processing audio...")
                }

                override fun onError(error: Int) {
                    val message = when (error) {
                        SpeechRecognizer.ERROR_AUDIO -> "Audio recording error"
                        SpeechRecognizer.ERROR_CLIENT -> "Client side error"
                        SpeechRecognizer.ERROR_INSUFFICIENT_PERMISSIONS -> "Insufficient permissions"
                        SpeechRecognizer.ERROR_NETWORK -> "Network error"
                        SpeechRecognizer.ERROR_NO_MATCH -> "No match, try again"
                        SpeechRecognizer.ERROR_SERVER -> "Error from server"
                        SpeechRecognizer.ERROR_SPEECH_TIMEOUT -> "No speech input"
                        else -> "Didn't catch that, please retry"
                    }
                    _voiceState.value = VoiceState.Error(message, canRetry = true)
                }

                override fun onResults(results: Bundle?) {
                    val matches = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                    val transcript = matches?.firstOrNull() ?: ""
                    handleTranscript(transcript)
                }

                override fun onPartialResults(results: Bundle?) {
                    val matches = results?.getStringArrayList(SpeechRecognizer.RESULTS_RECOGNITION)
                    val transcript = matches?.firstOrNull() ?: ""
                    if (isCompletionWord(transcript)) {
                        stopListening()
                    }
                }

                override fun onEvent(eventType: Int, params: Bundle?) {}
            })
        }

        val intent = Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH).apply {
            putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM)
            putExtra(RecognizerIntent.EXTRA_LANGUAGE, primaryLanguage)
            putExtra(RecognizerIntent.EXTRA_PREFER_OFFLINE, true) // Force offline fallback
            putExtra(RecognizerIntent.EXTRA_PARTIAL_RESULTS, true)
        }

        speechRecognizer?.startListening(intent)
    }

    private fun handleTranscript(transcript: String) {
        if (transcript.isBlank()) {
            _voiceState.value = VoiceState.Error("No match, try again", true)
        } else {
            _voiceState.value = VoiceState.Success(VoiceCommandIntent.Unrecognized(transcript, 1.0f), transcript)
        }
    }

    fun stopListening() {
        speechRecognizer?.stopListening()
    }
    
    fun cancel() {
        speechRecognizer?.cancel()
        _voiceState.value = VoiceState.Idle
    }

    private fun isCompletionWord(transcript: String): Boolean {
        val words = transcript.lowercase().split("\\s+".toRegex())
        val lastWords = words.takeLast(2).joinToString(" ")
        val lastWord = words.lastOrNull() ?: ""
        
        val completionKeywords = setOf(
            "done", "complete", "finish", "ho gaya", "hogaya", "ho gya", 
            "thai gayu", "thai gyu", "thay gayu", "bas", "khatam", 
            "khattam", "pura", "puri", "bill banao", "total karo"
        )
        return completionKeywords.contains(lastWords) || completionKeywords.contains(lastWord)
    }
}
