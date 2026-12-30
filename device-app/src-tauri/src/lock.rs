//! Whether the computer is locked, for the dials to go dark and light again with it (#6434). The word goes on the
//! watch's stdin and nowhere else: never an Event, the log, the state file or the window.

use crate::types::Log;
use std::sync::Arc;

/// Where the lock and the unlock are heard. The OS tells them: no source polls.
pub trait LockSource: Send + Sync {
    /// `changed` gets whether the computer is locked now, once, then each lock and unlock. A state the source cannot
    /// read is not told: taken as unlocked, it would keep a round dial lit all night (#6433).
    fn start(&self, changed: Box<dyn Fn(bool) + Send + Sync>);
}

/// The source this platform has. One that stops, or cannot start, says so in `log`.
pub fn system(#[cfg_attr(target_os = "macos", expect(unused_variables))] log: Arc<dyn Log>) -> Arc<dyn LockSource> {
    #[cfg(target_os = "macos")]
    return Arc::new(crate::lock_macos::MacLock);
    #[cfg(windows)]
    return Arc::new(crate::lock_windows::WinLock { log });
    #[cfg(target_os = "linux")]
    return Arc::new(crate::lock_linux::BusLock { log });
}

/// Why a source tells nothing more. Each is one fixed log line, never the error's own text nor the state.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Stop {
    /// The system could not be asked to tell, or no thread could hear it.
    NotFollowed,
    /// The connection to it ended.
    Ended,
}

impl Stop {
    pub fn line(self) -> &'static str {
        match self {
            Stop::NotFollowed => "lock: not followed",
            Stop::Ended => "lock: ended",
        }
    }
}

/// `follow` on a thread of its own, then the line of why it stopped.
#[cfg(any(not(target_os = "macos"), test))]
pub fn on_thread(log: Arc<dyn Log>, follow: impl FnOnce() -> Stop + Send + 'static) {
    let told = log.clone();
    let spawned = std::thread::Builder::new().name("lock".into()).spawn(move || told.line(follow().line()));
    if spawned.is_err() {
        log.line(Stop::NotFollowed.line());
    }
}

/// What the watch has been told: only a change, and the last state again for a watch that has just started.
#[derive(Default)]
pub struct LockFeed {
    last: Option<bool>,
}

impl LockFeed {
    /// Whether `locked` is news to the watch.
    pub fn changed(&mut self, locked: bool) -> bool {
        self.last.replace(locked) != Some(locked)
    }

    /// What a new watch is told first; None until the source has told one.
    pub fn current(&self) -> Option<bool> {
        self.last
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::types::MemoryLog;
    use std::sync::mpsc;
    use std::time::Duration;

    #[test]
    fn only_a_change_is_news_and_nothing_is_known_before_the_first() {
        let mut feed = LockFeed::default();
        assert_eq!(feed.current(), None);
        // Unlocked at the start is news: the dial has not heard it.
        assert!(feed.changed(false));
        assert!(!feed.changed(false));
        assert_eq!(feed.current(), Some(false));
        assert!(feed.changed(true));
        assert!(!feed.changed(true));
        assert_eq!(feed.current(), Some(true));
    }

    #[test]
    fn a_source_that_stops_says_why_in_one_line() {
        for (stop, line) in [(Stop::NotFollowed, "lock: not followed"), (Stop::Ended, "lock: ended")] {
            struct Told(mpsc::Sender<String>, MemoryLog);
            impl Log for Told {
                fn line(&self, text: &str) {
                    self.1.line(text);
                    let _ = self.0.send(text.into());
                }
            }
            let (send, told) = mpsc::channel();
            on_thread(Arc::new(Told(send, MemoryLog::default())), move || stop);
            assert_eq!(told.recv_timeout(Duration::from_secs(5)), Ok(line.into()));
        }
    }
}
