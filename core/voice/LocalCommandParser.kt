package com.example.pos.core.voice

import kotlin.math.max

class LocalCommandParser {

    private val numberMap = mapOf(
        // Hindi
        "aadha" to 0.5, "ardhu" to 0.5, "half" to 0.5,
        "pa" to 0.25, "pao" to 0.25, "quarter" to 0.25,
        "ek" to 1.0, "do" to 2.0, "teen" to 3.0, "chaar" to 4.0, "paanch" to 5.0,
        "chhe" to 6.0, "saat" to 7.0, "aath" to 8.0, "nau" to 9.0, "das" to 10.0,
        "gyarah" to 11.0, "baarah" to 12.0, "bees" to 20.0, "sau" to 100.0, "so" to 100.0,
        "hazaar" to 1000.0, "hajar" to 1000.0,
        // Gujarati
        "be" to 2.0, "tran" to 3.0, "char" to 4.0, "panch" to 5.0,
        "chha" to 6.0, "sat" to 7.0, "ath" to 8.0, "nav" to 9.0,
        "soo" to 100.0
    )

    private val completionKeywords = setOf(
        "done", "complete", "finish", "ho gaya", "hogaya", "ho gya",
        "thai gayu", "thai gyu", "thay gayu", "bas", "khatam",
        "khattam", "pura", "puri", "bill banao", "total karo"
    )

    fun parse(transcript: String, catalog: List<VoiceIndexedProduct>): List<VoiceCommandIntent> {
        val intents = mutableListOf<VoiceCommandIntent>()
        var normalized = transcript.lowercase().trim()
        
        completionKeywords.forEach { kw ->
            normalized = normalized.replace(Regex("\\b$kw\\b"), "")
        }

        if (normalized.contains("cash") || normalized.contains("rokhad")) {
            intents.add(VoiceCommandIntent.CheckoutCash)
            normalized = normalized.replace(Regex("\\b(cash|rokhad)\\b"), "")
        }
        if (normalized.contains("card")) {
            intents.add(VoiceCommandIntent.CheckoutCard)
            normalized = normalized.replace(Regex("\\bcard\\b"), "")
        }
        if (normalized.contains("upi") || normalized.contains("gpay") || normalized.contains("phonepe")) {
            intents.add(VoiceCommandIntent.CheckoutUpi)
            normalized = normalized.replace(Regex("\\b(upi|gpay|phonepe)\\b"), "")
        }
        if (normalized.contains("clear") || normalized.contains("cancel") || normalized.contains("radd")) {
            intents.add(VoiceCommandIntent.ClearCart)
            normalized = normalized.replace(Regex("\\b(clear|cancel|radd)\\b"), "")
        }

        val phrases = normalized.split(Regex("\\b(and|aur|ane)\\b")).map { it.trim() }.filter { it.isNotEmpty() }
        
        for (phrase in phrases) {
            val intent = parseItemPhrase(phrase, catalog)
            if (intent != null) intents.add(intent)
        }

        if (intents.isEmpty() && normalized.isNotEmpty()) {
            intents.add(VoiceCommandIntent.Unrecognized(transcript, 0.4f))
        }

        return intents
    }

    private fun parseItemPhrase(phrase: String, catalog: List<VoiceIndexedProduct>): VoiceCommandIntent? {
        val words = phrase.split("\\s+".toRegex())
        var quantity = 1.0
        var priceOverride: Double? = null
        val productWords = mutableListOf<String>()
        var i = 0

        while (i < words.size) {
            val word = words[i]
            if ((word == "price" || word == "rate" || word == "bhav") && i + 1 < words.size) {
                val num = parseNumber(words[i + 1])
                if (num != null) {
                    priceOverride = num
                    i += 2
                    continue
                }
            }
            val num = parseNumber(word)
            if (num != null) {
                quantity = num
            } else {
                productWords.add(word)
            }
            i++
        }

        val productNameQuery = productWords.joinToString(" ").trim()
        if (productNameQuery.isEmpty()) return null

        val match = findBestProductMatch(productNameQuery, catalog)
        return if (match != null && match.confidence > 0.6f) {
            VoiceCommandIntent.AddItem(
                product = match.product,
                quantity = quantity,
                priceOverride = priceOverride
            )
        } else {
            VoiceCommandIntent.Unrecognized(phrase, match?.confidence ?: 0.0f)
        }
    }

    private fun parseNumber(word: String): Double? {
        word.toDoubleOrNull()?.let { return it }
        return numberMap[word]
    }

    private data class MatchResult(val product: VoiceIndexedProduct, val confidence: Float)

    private fun findBestProductMatch(query: String, catalog: List<VoiceIndexedProduct>): MatchResult? {
        var bestProduct: VoiceIndexedProduct? = null
        var bestConfidence = 0.0f

        for (product in catalog) {
            val pName = product.name.lowercase()
            if (pName == query || pName.contains(query) || query.contains(pName)) {
                return MatchResult(product, 1.0f)
            }

            val dist = levenshtein(query, pName)
            val maxLen = max(query.length, pName.length)
            val conf = 1.0f - (dist.toFloat() / maxLen.toFloat())
            if (conf > bestConfidence) {
                bestConfidence = conf
                bestProduct = product
            }
        }
        return bestProduct?.let { MatchResult(it, bestConfidence) }
    }

    private fun levenshtein(lhs: CharSequence, rhs: CharSequence): Int {
        val lhsLength = lhs.length
        val rhsLength = rhs.length
        var cost = IntArray(lhsLength + 1) { it }
        var newCost = IntArray(lhsLength + 1)

        for (i in 1..rhsLength) {
            newCost[0] = i
            for (j in 1..lhsLength) {
                val match = if (lhs[j - 1] == rhs[i - 1]) 0 else 1
                val costReplace = cost[j - 1] + match
                val costInsert = cost[j] + 1
                val costDelete = newCost[j - 1] + 1
                newCost[j] = minOf(costInsert, costDelete, costReplace)
            }
            val swap = cost
            cost = newCost
            newCost = swap
        }
        return cost[lhsLength]
    }
}
