package com.example.pos.ui.screens.billing

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import com.example.pos.core.voice.LocalCommandParser
import com.example.pos.core.voice.VoiceCommandIntent
import com.example.pos.core.voice.VoiceIndexedProduct
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.launch

class BillingViewModel(
    private val commandParser: LocalCommandParser,
    private val catalogProvider: () -> List<VoiceIndexedProduct>
) : ViewModel() {

    private val _cart = MutableStateFlow<List<CartItem>>(emptyList())
    val cart: StateFlow<List<CartItem>> = _cart.asStateFlow()

    private val _voiceFeedback = MutableStateFlow<String?>(null)
    val voiceFeedback: StateFlow<String?> = _voiceFeedback.asStateFlow()

    fun handleVoiceIntent(transcript: String) {
        viewModelScope.launch {
            val catalog = catalogProvider()
            val intents = commandParser.parse(transcript, catalog)
            
            val feedbackMsgs = mutableListOf<String>()
            
            for (intent in intents) {
                when (intent) {
                    is VoiceCommandIntent.AddItem -> {
                        val actualQty = if (intent.quantity > intent.product.stock) {
                            feedbackMsgs.add("Only ${intent.product.stock} ${intent.product.name} in stock.")
                            intent.product.stock
                        } else {
                            intent.quantity
                        }
                        
                        _cart.value = _cart.value + CartItem(
                            product = intent.product,
                            quantity = actualQty,
                            price = intent.priceOverride ?: intent.product.price
                        )
                        feedbackMsgs.add("Added $actualQty ${intent.product.name}")
                    }
                    VoiceCommandIntent.CheckoutCard -> feedbackMsgs.add("Proceed to Card Checkout")
                    VoiceCommandIntent.CheckoutCash -> feedbackMsgs.add("Proceed to Cash Checkout")
                    VoiceCommandIntent.CheckoutUpi -> feedbackMsgs.add("Proceed to UPI Checkout")
                    VoiceCommandIntent.ClearCart -> {
                        _cart.value = emptyList()
                        feedbackMsgs.add("Cart cleared")
                    }
                    is VoiceCommandIntent.Unrecognized -> {
                        feedbackMsgs.add("Didn't catch: '${intent.transcript}'")
                    }
                }
            }
            
            _voiceFeedback.value = feedbackMsgs.joinToString(" | ")
        }
    }
    
    fun dismissFeedback() {
        _voiceFeedback.value = null
    }
}

data class CartItem(val product: VoiceIndexedProduct, val quantity: Double, val price: Double)
