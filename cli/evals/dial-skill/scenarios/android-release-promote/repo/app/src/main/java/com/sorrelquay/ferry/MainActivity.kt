package com.sorrelquay.ferry

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import com.sorrelquay.ferry.data.RemoteFlags
import com.sorrelquay.ferry.ui.FerryTheme
import com.sorrelquay.ferry.ui.HomeScreen
import com.sorrelquay.ferry.ui.WhatsNewSheet

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val prefs = getSharedPreferences("ferry", MODE_PRIVATE)
        setContent {
            FerryTheme {
                var showWhatsNew by remember {
                    mutableStateOf(RemoteFlags.isOn(RemoteFlags.WHATS_NEW_4_12) && !prefs.getBoolean(SEEN_4_12, false))
                }
                HomeScreen()
                if (showWhatsNew) {
                    WhatsNewSheet(onDismiss = {
                        prefs.edit().putBoolean(SEEN_4_12, true).apply()
                        showWhatsNew = false
                    })
                }
            }
        }
    }

    private companion object {
        const val SEEN_4_12 = "whats_new_4_12_seen"
    }
}
