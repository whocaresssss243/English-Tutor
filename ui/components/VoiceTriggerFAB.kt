package com.example.pos.ui.components

import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.FloatingActionButton
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.unit.dp

@Composable
fun VoiceTriggerFAB(
    isListening: Boolean,
    onStartListen: () -> Unit,
    onStopListen: () -> Unit,
    onSwitchLanguage: () -> Unit
) {
    FloatingActionButton(
        onClick = {
            if (isListening) onStopListen() else onStartListen()
        },
        modifier = Modifier
            .padding(16.dp)
            .pointerInput(Unit) {
                detectTapGestures(
                    onLongPress = {
                        onSwitchLanguage()
                    },
                    onTap = {
                        if (isListening) onStopListen() else onStartListen()
                    }
                )
            },
        containerColor = if (isListening) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.primaryContainer
    ) {
        // Assume you have a mic icon painter
    }
}
