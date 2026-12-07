package com.sorrelquay.ferry.ui

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp

private val Harbour = Color(0xFF0B4F6C)
private val Sorrel = Color(0xFFB5523B)

@Composable
fun FerryTheme(content: @Composable () -> Unit) {
    MaterialTheme(colorScheme = lightColorScheme(primary = Harbour, secondary = Sorrel), content = content)
}

object FerryType {
    val title = TextStyle(fontSize = 22.sp, fontWeight = FontWeight.SemiBold)
    val small = TextStyle(fontSize = 12.sp, color = Color(0xFF6B7280))
}
