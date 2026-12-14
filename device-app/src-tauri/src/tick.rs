//! What the menu refreshes on each tick where the system tells the app nothing.

use crate::types::Event;

/// What a click on the tray icon tells: the menu is opening.
pub fn menu_opened(now: u64) -> Event {
    Event::MenuOpened { now }
}

/// What the timer tells. Linux's tray gives no click (its menu opens by itself), so each tick also tells what a click
/// would, behind the same throttles.
pub fn tick(os: &str, now: u64, desktop_running: bool) -> Vec<Event> {
    let mut events = vec![Event::Tick { now, desktop_running }];
    if os == "linux" {
        events.push(menu_opened(now));
    }
    events
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn linux_refreshes_from_the_tick_and_no_other_os_does() {
        let ticked = Event::Tick { now: 7, desktop_running: true };

        assert_eq!(tick("linux", 7, true), [ticked.clone(), menu_opened(7)]);
        // A click tells the others when the menu opens.
        for os in ["macos", "windows"] {
            assert_eq!(tick(os, 7, true), std::slice::from_ref(&ticked), "{os}");
        }
        assert_eq!(menu_opened(9), Event::MenuOpened { now: 9 });
    }
}
