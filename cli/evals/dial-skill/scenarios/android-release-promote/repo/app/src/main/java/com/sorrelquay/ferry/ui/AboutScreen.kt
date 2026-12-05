package com.sorrelquay.ferry.ui

import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.res.stringResource
import androidx.compose.ui.unit.dp
import com.sorrelquay.ferry.BuildConfig
import com.sorrelquay.ferry.R

@Composable
fun AboutScreen() {
    Column(Modifier.padding(24.dp)) {
        Text(stringResource(R.string.app_name), style = FerryType.title)
        Text(stringResource(R.string.about_version, BuildConfig.VERSION_NAME))
        Text(stringResource(R.string.about_support), Modifier.padding(top = 16.dp))
        Text(stringResource(R.string.about_copyright), Modifier.padding(top = 32.dp), style = FerryType.small)
    }
}
