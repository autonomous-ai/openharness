package com.sorrelquay.ferry

import android.app.Application
import com.sorrelquay.ferry.data.RemoteFlags

class FerryApp : Application() {
    override fun onCreate() {
        super.onCreate()
        // Fetched in the background; until it answers, every flag reads its default below (off).
        RemoteFlags.start(this)
    }
}
