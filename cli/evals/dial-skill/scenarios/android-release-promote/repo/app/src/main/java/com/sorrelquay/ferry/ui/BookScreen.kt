package com.sorrelquay.ferry.ui

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.sorrelquay.ferry.R

@Composable
fun BookScreen() {
    Column(Modifier.padding(24.dp)) {
        PortPicker(label = stringResource(R.string.book_from))
        PortPicker(label = stringResource(R.string.book_to))
        DatePicker(label = stringResource(R.string.book_date))
        PassengerPicker(label = stringResource(R.string.book_passengers))
        VehiclePicker(label = stringResource(R.string.book_vehicle))
        Button(onClick = {}, modifier = Modifier.padding(top = 20.dp)) {
            Text(stringResource(R.string.book_search))
        }
    }
}
