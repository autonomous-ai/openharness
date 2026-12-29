package com.sorrelquay.ferry.ui

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Button
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.sorrelquay.ferry.R

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun WhatsNewSheet(onDismiss: () -> Unit) {
    ModalBottomSheet(onDismissRequest = onDismiss) {
        Column(Modifier.padding(24.dp)) {
            Text(stringResource(R.string.whats_new_title), style = FerryType.title)
            Text(stringResource(R.string.whats_new_offline), Modifier.padding(top = 12.dp))
            Text(stringResource(R.string.whats_new_vehicle), Modifier.padding(top = 8.dp))
            Button(onClick = onDismiss, modifier = Modifier.padding(top = 20.dp)) {
                Text(stringResource(R.string.whats_new_dismiss))
            }
        }
    }
}
