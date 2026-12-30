#!/usr/bin/env python3
"""A desktop's screen saver for linux.sh, on the session bus: it locks and unlocks no screen.

    screen-saver.py NAME PATH INTERFACE on|off
                                 owns NAME; GetActive at PATH answers its state, first on or off, and each SIGUSR1 turns
                                 it over and says so with ActiveChanged. Runs until it is killed.
"""

import signal
import sys

import dbus
import dbus.service
from dbus.mainloop.glib import DBusGMainLoop
from gi.repository import GLib

NAME, PATH, INTERFACE, STATE = sys.argv[1:]


class ScreenSaver(dbus.service.Object):
    active = STATE == "on"

    @dbus.service.method(INTERFACE, out_signature="b")
    def GetActive(self):
        return self.active

    @dbus.service.signal(INTERFACE, signature="b")
    def ActiveChanged(self, active):
        pass

    def turn(self):
        self.active = not self.active
        self.ActiveChanged(self.active)
        return True


DBusGMainLoop(set_as_default=True)
bus = dbus.SessionBus()
saver = ScreenSaver(bus, PATH)
GLib.unix_signal_add(GLib.PRIORITY_DEFAULT, signal.SIGUSR1, saver.turn)
# Last, so whoever sees the name may ask and may signal.
name = dbus.service.BusName(NAME, bus, do_not_queue=True)
GLib.MainLoop().run()
