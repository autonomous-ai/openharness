package com.sorrelquay.ferry.data

import android.content.Context
import com.storecairn.flags.Flags

/** Flags set in Storecairn (Remote flags), read by every installed app within about an hour. */
object RemoteFlags {
    /** The "New in 4.12" sheet, shown once after the update. */
    const val WHATS_NEW_4_12 = "whats_new_4_12"

    private val defaults = mapOf(WHATS_NEW_4_12 to false)

    fun start(context: Context) = Flags.start(context, defaults)

    fun isOn(name: String): Boolean = Flags.bool(name, defaults[name] ?: false)
}
