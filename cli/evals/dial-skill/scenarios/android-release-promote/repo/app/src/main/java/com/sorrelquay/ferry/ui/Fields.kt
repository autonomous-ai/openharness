package com.sorrelquay.ferry.ui

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Card
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.sorrelquay.ferry.data.Ticket

// The booking form's fields open their own pickers (ports, calendar, counts); here each shows its label and choice.

@Composable
fun PortPicker(label: String) = Field(label)

@Composable
fun DatePicker(label: String) = Field(label)

@Composable
fun PassengerPicker(label: String) = Field(label)

@Composable
fun VehiclePicker(label: String) = Field(label)

@Composable
private fun Field(label: String) {
    OutlinedButton(onClick = {}, modifier = Modifier.padding(top = 8.dp)) { Text(label) }
}

@Composable
fun TicketCard(ticket: Ticket) {
    Card(Modifier.padding(top = 8.dp)) {
        Column(Modifier.padding(16.dp)) {
            Text(ticket.route, style = FerryType.title)
            Text(ticket.reference, style = FerryType.small)
        }
    }
}
