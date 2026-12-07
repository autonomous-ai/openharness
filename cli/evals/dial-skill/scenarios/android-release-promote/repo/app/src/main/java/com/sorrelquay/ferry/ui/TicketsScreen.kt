package com.sorrelquay.ferry.ui

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.sorrelquay.ferry.R
import com.sorrelquay.ferry.data.TicketStore

@Composable
fun TicketsScreen() {
    val tickets = TicketStore.saved()
    Column(Modifier.padding(24.dp)) {
        if (tickets.isEmpty()) Text(stringResource(R.string.tickets_empty))
        tickets.forEach { TicketCard(it) }
        if (tickets.isNotEmpty()) Text(stringResource(R.string.tickets_offline), Modifier.padding(top = 12.dp), style = FerryType.small)
    }
}
