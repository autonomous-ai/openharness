//! The lock and the unlock on Linux: the desktop's screen saver says each on the session bus. No poll.
//!
//! KDE's says exactly the lock. GNOME's, Cinnamon's, MATE's and Xfce's say that the screen saver is up, which with
//! locking turned off is not a lock: the dial then goes dark with the screen. sway's and Hyprland's lockers say
//! nothing here. logind's LockedHint is not read: it says "no" on a desktop that never sets it, which would keep a
//! dial lit all night.

use crate::lock::{LockSource, Stop, on_thread};
use crate::types::Log;
use dbus::Message;
use dbus::blocking::Connection;
use std::sync::Arc;
use std::time::Duration;

/// One desktop's screen saver on the bus: `GetActive` answers its state, and `ActiveChanged` tells each change.
struct Saver {
    name: &'static str,
    path: &'static str,
    interface: &'static str,
}

const SAVERS: [Saver; 6] = [
    // By the name only KDE takes: other programs own org.freedesktop.ScreenSaver too.
    Saver {
        name: "org.kde.screensaver",
        path: "/org/freedesktop/ScreenSaver",
        interface: "org.freedesktop.ScreenSaver",
    },
    // GNOME Shell's own name, then the one it had before it: later a relay's, which may not run.
    Saver {
        name: "org.gnome.Shell.ScreenShield",
        path: "/org/gnome/ScreenSaver",
        interface: "org.gnome.ScreenSaver",
    },
    Saver { name: "org.gnome.ScreenSaver", path: "/org/gnome/ScreenSaver", interface: "org.gnome.ScreenSaver" },
    Saver {
        name: "org.cinnamon.ScreenSaver",
        path: "/org/cinnamon/ScreenSaver",
        interface: "org.cinnamon.ScreenSaver",
    },
    Saver { name: "org.mate.ScreenSaver", path: "/org/mate/ScreenSaver", interface: "org.mate.ScreenSaver" },
    Saver { name: "org.xfce.ScreenSaver", path: "/org/xfce/ScreenSaver", interface: "org.xfce.ScreenSaver" },
];

const BUS: &str = "org.freedesktop.DBus";
/// How long the bus or a screen saver has to answer.
const ANSWER: Duration = Duration::from_secs(2);
/// The longest one wait for a signal lasts; the next begins at once.
const WAIT: Duration = Duration::from_secs(24 * 60 * 60);

/// The screen savers of the session bus.
pub struct BusLock {
    pub log: Arc<dyn Log>,
}

impl LockSource for BusLock {
    fn start(&self, changed: Box<dyn Fn(bool) + Send + Sync>) {
        on_thread(self.log.clone(), move || follow(&*changed));
    }
}

fn follow(changed: &dyn Fn(bool)) -> Stop {
    let Ok(bus) = Connection::new_session() else { return Stop::NotFollowed };
    // Followed before the ask, so a change in between is a signal still to read.
    if SAVERS.iter().any(|saver| listen(&bus, saver).is_err()) {
        return Stop::NotFollowed;
    }
    // None answers on a desktop that has none: nothing is told.
    if let Some(locked) = SAVERS.iter().find_map(|saver| active(&bus, saver)) {
        changed(locked);
    }
    loop {
        match bus.channel().blocking_pop_message(WAIT) {
            Ok(Some(message)) => {
                if let Some(locked) = heard(&bus, &message) {
                    changed(locked);
                }
            }
            Ok(None) => {}
            Err(_) => return Stop::Ended,
        }
    }
}

/// The saver's changes, and its name taken: at login it may start after the app.
fn listen(bus: &Connection, saver: &Saver) -> Result<(), dbus::Error> {
    let Saver { name, path, interface } = saver;
    bus.add_match_no_cb(&format!(
        "type='signal',sender='{name}',path='{path}',interface='{interface}',member='ActiveChanged'"
    ))?;
    bus.add_match_no_cb(&format!(
        "type='signal',sender='{BUS}',interface='{BUS}',member='NameOwnerChanged',arg0='{name}'"
    ))
}

/// The saver's state; None when it is not there or does not answer. A name with no owner is not asked: the bus would
/// start a desktop's saver that is installed and not in use.
fn active(bus: &Connection, saver: &Saver) -> Option<bool> {
    let daemon = bus.with_proxy(BUS, "/org/freedesktop/DBus", ANSWER);
    let (owned,): (bool,) = daemon.method_call(BUS, "NameHasOwner", (saver.name,)).ok()?;
    if !owned {
        return None;
    }
    let (active,): (bool,) =
        bus.with_proxy(saver.name, saver.path, ANSWER).method_call(saver.interface, "GetActive", ()).ok()?;
    Some(active)
}

fn heard(bus: &Connection, message: &Message) -> Option<bool> {
    let (path, interface, member) = (message.path()?, message.interface()?, message.member()?);
    if &*member == "NameOwnerChanged" && message.sender().is_some_and(|sender| &*sender == BUS) {
        let (name, _, owner) = message.read3::<&str, &str, &str>().ok()?;
        let saver = SAVERS.iter().find(|saver| saver.name == name && !owner.is_empty())?;
        return active(bus, saver);
    }
    let known = SAVERS.iter().any(|saver| saver.path == &*path && saver.interface == &*interface);
    if known && &*member == "ActiveChanged" { message.read1().ok() } else { None }
}
