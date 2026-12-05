package com.sorrelquay.ferry.ui

import androidx.compose.material3.NavigationBar
import androidx.compose.material3.NavigationBarItem
import androidx.compose.material3.Scaffold
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.res.stringResource
import com.sorrelquay.ferry.R

@Composable
fun HomeScreen() {
    var tab by remember { mutableIntStateOf(0) }
    val tabs = listOf(R.string.tab_book, R.string.tab_tickets, R.string.tab_about)
    Scaffold(bottomBar = {
        NavigationBar {
            tabs.forEachIndexed { index, label ->
                NavigationBarItem(selected = tab == index, onClick = { tab = index }, icon = {}, label = { Text(stringResource(label)) })
            }
        }
    }) {
        when (tab) {
            0 -> BookScreen()
            1 -> TicketsScreen()
            else -> AboutScreen()
        }
    }
}
