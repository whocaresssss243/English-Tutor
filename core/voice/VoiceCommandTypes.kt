package com.example.pos.core.voice

data class VoiceIndexedProduct(
    val id: String,
    val name: String,
    val price: Double,
    val stock: Double,
    val category: String,
    val unit: String
)

sealed class VoiceCommandIntent {
    data class AddItem(
        val product: VoiceIndexedProduct,
        val quantity: Double,
        val priceOverride: Double? = null,
        val unit: String? = null
    ) : VoiceCommandIntent()
    
    object CheckoutCash : VoiceCommandIntent()
    object CheckoutCard : VoiceCommandIntent()
    object CheckoutUpi : VoiceCommandIntent()
    object ClearCart : VoiceCommandIntent()
    
    data class Unrecognized(val transcript: String, val confidence: Float) : VoiceCommandIntent()
}

sealed class VoiceState {
    object Idle : VoiceState()
    object Listening : VoiceState()
    data class Processing(val transcript: String) : VoiceState()
    data class Success(val intent: VoiceCommandIntent, val transcript: String) : VoiceState()
    data class Error(val message: String, val canRetry: Boolean) : VoiceState()
}
