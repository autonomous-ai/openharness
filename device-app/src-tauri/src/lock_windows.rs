//! The lock and the unlock on Windows: the session tells each to a window that asked. No timer, no permission.

#[cfg(windows)]
use {
    crate::lock::{LockSource, Stop, on_thread},
    crate::types::Log,
    std::cell::OnceCell,
    std::panic::{self, AssertUnwindSafe},
    std::ptr,
    std::sync::Arc,
    std::thread,
    std::time::Duration,
    windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM},
    windows_sys::Win32::System::LibraryLoader::GetModuleHandleW,
    windows_sys::Win32::System::RemoteDesktop::{
        NOTIFY_FOR_THIS_SESSION, WTS_CURRENT_SERVER_HANDLE, WTS_CURRENT_SESSION, WTSFreeMemory, WTSINFOEXW,
        WTSQuerySessionInformationW, WTSRegisterSessionNotification, WTSSessionInfoEx,
    },
    windows_sys::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW, GetMessageW, MSG, PostQuitMessage,
        RegisterClassW, WM_CLOSE, WM_WTSSESSION_CHANGE, WNDCLASSW, WS_POPUP,
    },
};

/// WTS_SESSION_LOCK and WTS_SESSION_UNLOCK, WM_WTSSESSION_CHANGE's wParam.
const LOCK: usize = 0x7;
const UNLOCK: usize = 0x8;

/// What a session change says of the lock: None for any other (a sign-in, a remote connect).
pub fn told(change: usize) -> Option<bool> {
    match change {
        LOCK => Some(true),
        UNLOCK => Some(false),
        _ => None,
    }
}

/// WTSINFOEX_LEVEL1's SessionFlags: 0 is locked and 1 unlocked, from Windows 8 on. Anything else, as its own
/// "unknown" (-1), is not known, never unlocked.
pub fn locked_in(flags: i32) -> Option<bool> {
    match flags {
        0 => Some(true),
        1 => Some(false),
        _ => None,
    }
}

/// The session's lock, told to a hidden window on a thread of its own.
#[cfg(windows)]
pub struct WinLock {
    pub log: Arc<dyn Log>,
}

#[cfg(windows)]
impl LockSource for WinLock {
    fn start(&self, changed: Box<dyn Fn(bool) + Send + Sync>) {
        on_thread(self.log.clone(), move || follow(changed));
    }
}

#[cfg(windows)]
thread_local! {
    /// Where the window's procedure tells: it is called on the thread that made the window.
    static CHANGED: OnceCell<Box<dyn Fn(bool) + Send + Sync>> = const { OnceCell::new() };
}

/// The window's class. The Windows test finds the window by it.
#[cfg(windows)]
const CLASS: &str = "HarnessDeviceLock";

/// An app started at sign-in may come before Remote Desktop Services, which refuses until it is ready: tried again
/// every 5 s, for a minute.
#[cfg(windows)]
const RETRY: Duration = Duration::from_secs(5);
#[cfg(windows)]
const RETRIES: u32 = 12;

#[cfg(windows)]
fn follow(changed: Box<dyn Fn(bool) + Send + Sync>) -> Stop {
    let mut tries = 0;
    // Each try has a window of its own: one kept through the wait would answer no message, and hold up a program that
    // sends one to every window.
    while !listen() {
        tries += 1;
        if tries > RETRIES {
            return Stop::NotFollowed;
        }
        thread::sleep(RETRY);
    }
    // Read after the window is told, so a change in between waits in its queue and is not missed.
    if let Some(locked) = locked_now() {
        changed(locked);
    }
    CHANGED.with(|cell| {
        cell.get_or_init(|| changed);
    });
    // SAFETY: MSG is plain data; all zeros is a valid value for GetMessageW to fill.
    let mut message: MSG = unsafe { std::mem::zeroed() };
    // SAFETY: `message` is writable for the call; the null window takes every message of this thread.
    while unsafe { GetMessageW(&mut message, ptr::null_mut(), 0, 0) } > 0 {
        // SAFETY: `message` was filled by GetMessageW.
        unsafe { DispatchMessageW(&message) };
    }
    Stop::Ended
}

/// Makes the hidden window and asks for the session's changes; whether both were given.
#[cfg(windows)]
fn listen() -> bool {
    let class: Vec<u16> = CLASS.encode_utf16().chain(Some(0)).collect();
    // SAFETY: WNDCLASSW is plain data; all zeros is no style, icon, cursor, brush or menu.
    let mut definition: WNDCLASSW = unsafe { std::mem::zeroed() };
    definition.lpfnWndProc = Some(window);
    // SAFETY: null names this program.
    definition.hInstance = unsafe { GetModuleHandleW(ptr::null()) };
    definition.lpszClassName = class.as_ptr();
    // SAFETY: `definition` and the name live through both calls. A class made by an earlier try is refused and used.
    let window = unsafe {
        RegisterClassW(&definition);
        CreateWindowExW(
            0,
            class.as_ptr(),
            ptr::null(),
            WS_POPUP,
            0,
            0,
            0,
            0,
            ptr::null_mut(),
            ptr::null_mut(),
            definition.hInstance,
            ptr::null(),
        )
    };
    if window.is_null() {
        return false;
    }
    // SAFETY: a window this thread made.
    if unsafe { WTSRegisterSessionNotification(window, NOTIFY_FOR_THIS_SESSION) } == 0 {
        // SAFETY: the same window, destroyed once.
        unsafe { DestroyWindow(window) };
        return false;
    }
    true
}

/// Whether this session is locked now; None when Windows does not say.
#[cfg(windows)]
fn locked_now() -> Option<bool> {
    let (mut buffer, mut bytes) = (ptr::null_mut(), 0);
    // SAFETY: both are writable; Windows sets `buffer` to memory of its own, freed below.
    let read = unsafe {
        WTSQuerySessionInformationW(
            WTS_CURRENT_SERVER_HANDLE,
            WTS_CURRENT_SESSION,
            WTSSessionInfoEx,
            &mut buffer,
            &mut bytes,
        )
    };
    if read == 0 || buffer.is_null() {
        return None;
    }
    // SAFETY: Windows filled `bytes` bytes there. Read whole and unaligned, and its level names the union's field.
    let flags = (bytes as usize >= size_of::<WTSINFOEXW>())
        .then(|| unsafe { ptr::read_unaligned(buffer.cast::<WTSINFOEXW>()) })
        .filter(|info| info.Level == 1)
        .map(|info| unsafe { info.Data.WTSInfoExLevel1 }.SessionFlags);
    // SAFETY: the buffer the query gave, freed once.
    unsafe { WTSFreeMemory(buffer.cast()) };
    locked_in(flags?)
}

#[cfg(windows)]
unsafe extern "system" fn window(window: HWND, message: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    match message {
        WM_WTSSESSION_CHANGE => {
            if let Some(locked) = told(wparam) {
                CHANGED.with(|cell| {
                    // A panic cannot unwind into Windows, which would end the app: it ends following, as the front's.
                    if let Some(changed) = cell.get()
                        && panic::catch_unwind(AssertUnwindSafe(|| changed(locked))).is_err()
                    {
                        // SAFETY: takes no pointer; ends this thread's message loop.
                        unsafe { PostQuitMessage(0) };
                    }
                });
            }
            0
        }
        // A program that asks every window to close would end the hearing, not the app.
        WM_CLOSE => 0,
        // SAFETY: the arguments Windows gave.
        _ => unsafe { DefWindowProcW(window, message, wparam, lparam) },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_lock_and_an_unlock_are_told() {
        assert_eq!(told(0x7), Some(true));
        assert_eq!(told(0x8), Some(false));
        // Console and remote connects, a sign-in and a sign-out, remote control.
        for other in [0x1, 0x2, 0x3, 0x4, 0x5, 0x6, 0x9] {
            assert_eq!(told(other), None, "{other}");
        }
    }

    #[test]
    fn a_state_windows_does_not_know_is_not_unlocked() {
        assert_eq!(locked_in(0), Some(true));
        assert_eq!(locked_in(1), Some(false));
        assert_eq!(locked_in(-1), None);
        assert_eq!(locked_in(2), None);
    }

    /// The window hears a session change as Windows posts it: the test posts one, and locks nothing.
    #[cfg(windows)]
    #[test]
    fn the_window_tells_a_lock_and_an_unlock_and_stays_when_asked_to_close() {
        use crate::types::MemoryLog;
        use std::sync::mpsc;
        use std::time::Instant;
        use windows_sys::Win32::UI::WindowsAndMessaging::{FindWindowW, PostMessageW};

        let (send, heard) = mpsc::channel();
        WinLock { log: Arc::new(MemoryLog::default()) }.start(Box::new(move |locked| {
            let _ = send.send(locked);
        }));
        let class: Vec<u16> = CLASS.encode_utf16().chain(Some(0)).collect();
        let deadline = Instant::now() + Duration::from_secs(20);
        // SAFETY: the class name lives through the call.
        let mut window = unsafe { FindWindowW(class.as_ptr(), ptr::null()) };
        while window.is_null() {
            assert!(Instant::now() < deadline, "no window within 20 s");
            thread::yield_now();
            // SAFETY: as above.
            window = unsafe { FindWindowW(class.as_ptr(), ptr::null()) };
        }
        // SAFETY: a window of this process; each message carries no pointer.
        unsafe {
            PostMessageW(window, WM_WTSSESSION_CHANGE, LOCK, 0);
            PostMessageW(window, WM_CLOSE, 0, 0);
            PostMessageW(window, WM_WTSSESSION_CHANGE, UNLOCK, 0);
        }
        // The state now may come first, where this session has one.
        let mut told = Vec::new();
        while !told.ends_with(&[true, false]) {
            told.push(heard.recv_timeout(Duration::from_secs(20)).expect("a lock, then an unlock"));
        }
        assert!(told.len() <= 3, "{told:?}");
    }
}
