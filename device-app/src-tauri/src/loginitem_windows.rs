//! Open at login on Windows: the Run value, and the switch Windows' startup settings keep beside it.

use crate::loginitem::Status;
#[cfg(windows)]
use crate::loginitem::{LoginItem, SystemLoginItem, TURNED_OFF, TURNED_ON, register_from};
use std::path::Path;
#[cfg(windows)]
use std::ptr;
#[cfg(windows)]
use windows_sys::Win32::Foundation::{ERROR_FILE_NOT_FOUND, ERROR_SUCCESS};
#[cfg(windows)]
use windows_sys::Win32::System::Registry::{
    HKEY, HKEY_CURRENT_USER, KEY_SET_VALUE, REG_BINARY, REG_OPTION_NON_VOLATILE, REG_SZ, REG_VALUE_TYPE, RRF_NOEXPAND,
    RRF_RT_ANY, RegCloseKey, RegCreateKeyExW, RegGetValueW, RegSetValueExW,
};

/// The Run value's name: the app's installed name, which the uninstaller removes too.
pub const RUN_VALUE: &str = "Harness Device";

/// Startup Apps' switch, on and off: the kind, then the time it was turned off, which only its own page reads.
#[cfg(any(windows, test))]
const ON: [u8; 12] = [2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
#[cfg(any(windows, test))]
const OFF: [u8; 12] = [3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];

/// What Windows says of the app's login item. Startup Apps keeps its switch in a value of its own: an odd first byte
/// (03, 07) is off and an even one (02, 06) on. Off holds with the Run value gone too, since a value written again
/// would stay off.
pub fn status(run: Option<&str>, approved: Option<&[u8]>) -> Status {
    match (run, approved) {
        (_, Some([first, ..])) if first & 1 == 1 => Status::RequiresApproval,
        (Some(_), _) => Status::Enabled,
        (None, _) => Status::NotRegistered,
    }
}

/// The Run value's data: the exe's path in double quotes, which a path with a space needs.
pub fn run_data(exe: &Path) -> String {
    format!("\"{}\"", exe.display())
}

/// The Run key and Startup Apps' key beside it, under HKCU.
#[cfg(windows)]
pub struct Keys {
    pub run: &'static str,
    pub approved: &'static str,
}

#[cfg(windows)]
pub const SYSTEM: Keys = Keys {
    run: r"Software\Microsoft\Windows\CurrentVersion\Run",
    approved: r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run",
};

/// Writes the Run value for `exe` only when `register_from` says so. Ok(true): it wrote it.
#[cfg(windows)]
pub fn register_in(keys: &Keys, exe: &Path) -> Result<bool, String> {
    let mut wrote = false;
    register_from(status_in(keys).map_err(failed)?, || {
        write(keys.run, RUN_VALUE, REG_SZ, &sz(&run_data(exe))).map_err(failed)?;
        wrote = true;
        Ok(())
    })?;
    Ok(wrote)
}

/// What Windows says now of the login item.
#[cfg(windows)]
pub fn status_in(keys: &Keys) -> Result<Status, u32> {
    let run = read(keys.run, RUN_VALUE)?.map(|data| text(&data));
    let approved = read(keys.approved, RUN_VALUE)?;
    Ok(status(run.as_deref(), approved.as_deref()))
}

/// The person's click on the menu's row, kept where Startup Apps keeps its own switch, so each shows the other's.
#[cfg(windows)]
pub fn set_in(keys: &Keys, exe: &Path, on: bool) -> Result<(), String> {
    let switch = |to: &[u8]| write(keys.approved, RUN_VALUE, REG_BINARY, to).map_err(failed);
    if !on {
        return switch(&OFF);
    }
    if status_in(keys).map_err(failed)? == Status::RequiresApproval {
        switch(&ON)?;
    }
    register_in(keys, exe).map(|_| ())
}

/// The error code only, as on macOS.
#[cfg(windows)]
fn failed(code: u32) -> String {
    format!("Login item not set (error {code}).")
}

/// None is called under `cargo test`: it would make the test binary a login item of the developer's account.
#[cfg(windows)]
impl LoginItem for SystemLoginItem {
    fn register(&self) -> Result<(), String> {
        self.refresh().map(|_| ())
    }

    /// The same rule at every launch: Tauri's uninstaller removes the value on an uninstall, and on a manual upgrade
    /// that uninstalls first, while state.json keeps `loginItem`, so `register` never runs again. A value deleted by
    /// hand comes back too; one Startup Apps turned off stays off.
    fn refresh(&self) -> Result<bool, String> {
        register_in(&SYSTEM, &this_exe()?)
    }

    fn is_on(&self) -> Result<bool, String> {
        let status = status_in(&SYSTEM).map_err(|code| format!("Login item not read (error {code})."))?;
        Ok(status == Status::Enabled)
    }

    fn set(&self, on: bool) -> Result<&'static str, String> {
        set_in(&SYSTEM, &this_exe()?, on)?;
        Ok(if on { TURNED_ON } else { TURNED_OFF })
    }
}

#[cfg(windows)]
fn this_exe() -> Result<std::path::PathBuf, String> {
    std::env::current_exe().map_err(|error| failed(error.raw_os_error().unwrap_or_default() as u32))
}

/// `text` NUL-terminated, for the W calls.
#[cfg(windows)]
fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain([0]).collect()
}

/// A REG_SZ value's bytes.
#[cfg(windows)]
fn sz(text: &str) -> Vec<u8> {
    wide(text).iter().flat_map(|unit| unit.to_le_bytes()).collect()
}

/// A REG_SZ value's text, without its NUL.
#[cfg(windows)]
fn text(data: &[u8]) -> String {
    let units: Vec<u16> = data.as_chunks().0.iter().map(|pair| u16::from_le_bytes(*pair)).collect();
    String::from_utf16_lossy(&units).trim_end_matches('\0').to_string()
}

/// A value's bytes under HKCU, None when it or its key is missing.
#[cfg(windows)]
fn read(subkey: &str, name: &str) -> Result<Option<Vec<u8>>, u32> {
    let (subkey, name) = (wide(subkey), wide(name));
    // Unexpanded: a REG_EXPAND_SZ value's expanded size may exceed the size first asked for.
    let flags = RRF_RT_ANY | RRF_NOEXPAND;
    let mut size = 0;
    // SAFETY: both strings are NUL-terminated and outlive the call; no data is written with a null buffer.
    let code = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            subkey.as_ptr(),
            name.as_ptr(),
            flags,
            ptr::null_mut(),
            ptr::null_mut(),
            &mut size,
        )
    };
    if code == ERROR_FILE_NOT_FOUND {
        return Ok(None);
    }
    if code != ERROR_SUCCESS {
        return Err(code);
    }
    let mut data = vec![0u8; size as usize];
    // SAFETY: as above, and `data` holds the `size` bytes the call may write.
    let code = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            subkey.as_ptr(),
            name.as_ptr(),
            flags,
            ptr::null_mut(),
            data.as_mut_ptr().cast(),
            &mut size,
        )
    };
    if code != ERROR_SUCCESS {
        return Err(code);
    }
    data.truncate(size as usize);
    Ok(Some(data))
}

/// Sets a value under HKCU, making its key when a fresh profile has none.
#[cfg(windows)]
fn write(subkey: &str, name: &str, kind: REG_VALUE_TYPE, data: &[u8]) -> Result<(), u32> {
    let (subkey, name) = (wide(subkey), wide(name));
    let mut key: HKEY = ptr::null_mut();
    // SAFETY: the subkey is NUL-terminated and outlives the call; `key` receives the opened key.
    let code = unsafe {
        RegCreateKeyExW(
            HKEY_CURRENT_USER,
            subkey.as_ptr(),
            0,
            ptr::null(),
            REG_OPTION_NON_VOLATILE,
            KEY_SET_VALUE,
            ptr::null(),
            &mut key,
            ptr::null_mut(),
        )
    };
    if code != ERROR_SUCCESS {
        return Err(code);
    }
    // SAFETY: `key` is open; the name is NUL-terminated and `data` holds the bytes named.
    let code = unsafe { RegSetValueExW(key, name.as_ptr(), 0, kind, data.as_ptr(), data.len() as u32) };
    // SAFETY: `key` is open and closed once.
    unsafe { RegCloseKey(key) };
    if code == ERROR_SUCCESS { Ok(()) } else { Err(code) }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::loginitem::Status;
    use std::path::Path;

    const EXE: &str = r#""C:\Users\Nguyễn Văn A\AppData\Local\Harness Device\harness-device.exe""#;

    #[test]
    fn only_a_missing_value_is_written_and_a_turned_off_one_stays_off() {
        assert_eq!(status(None, None), Status::NotRegistered);
        assert_eq!(status(Some(EXE), None), Status::Enabled);
        assert_eq!(status(Some(EXE), Some(&ON)), Status::Enabled);
        assert_eq!(status(Some(EXE), Some(&OFF)), Status::RequiresApproval);
        // Turned off in Startup Apps, then its value removed: a value written again would stay off, so none is.
        assert_eq!(status(None, Some(&OFF)), Status::RequiresApproval);
        assert_eq!(status(Some(EXE), Some(&[])), Status::Enabled);
    }

    #[test]
    fn startup_apps_switch_is_off_when_its_first_byte_is_odd() {
        // Windows 11 keeps 06 for an item it has on (SecurityHealth), beside 02; 03 and 07 are off.
        let first = |byte: u8| [byte, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
        assert_eq!(status(None, Some(&first(6))), Status::NotRegistered);
        assert_eq!(status(Some(EXE), Some(&first(6))), Status::Enabled);
        assert_eq!(status(None, Some(&first(7))), Status::RequiresApproval);
        assert_eq!(status(Some(EXE), Some(&first(7))), Status::RequiresApproval);
    }

    #[test]
    fn the_value_is_the_quoted_exe() {
        let exe = Path::new(r"C:\Users\Nguyễn Văn A\AppData\Local\Harness Device\harness-device.exe");
        assert_eq!(run_data(exe), EXE);
    }

    /// Scratch keys under HKCU, removed when dropped, so no test touches the machine's real Run key.
    #[cfg(windows)]
    struct Scratch(Vec<u16>);

    #[cfg(windows)]
    impl Drop for Scratch {
        fn drop(&mut self) {
            use windows_sys::Win32::System::Registry::{HKEY_CURRENT_USER, RegDeleteTreeW};
            // SAFETY: the subkey is NUL-terminated and outlives the call.
            unsafe { RegDeleteTreeW(HKEY_CURRENT_USER, self.0.as_ptr()) };
        }
    }

    #[cfg(windows)]
    #[test]
    fn register_writes_the_value_once_and_never_turns_one_back_on() {
        use windows_sys::Win32::System::Registry::{HKEY_CURRENT_USER, REG_BINARY, RegDeleteKeyValueW};
        let root = format!(r"Software\HarnessDeviceTest-{}", std::process::id());
        let _scratch = Scratch(wide(&root));
        let keys = Keys { run: format!(r"{root}\Run").leak(), approved: format!(r"{root}\StartupApproved\Run").leak() };
        let exe = Path::new(r"C:\Users\Nguyễn Văn A\AppData\Local\Harness Device\harness-device.exe");
        let run = || read(keys.run, RUN_VALUE).unwrap();

        register_in(&keys, exe).unwrap();
        assert_eq!(run(), Some(sz(&run_data(exe))));

        // A value there is never written again, also by another build.
        register_in(&keys, Path::new(r"C:\Other\harness-device.exe")).unwrap();
        assert_eq!(run(), Some(sz(&run_data(exe))));

        // Turned off in Startup Apps, then the value removed: it stays off.
        write(keys.approved, RUN_VALUE, REG_BINARY, &OFF).unwrap();
        // SAFETY: both strings are NUL-terminated and outlive the call.
        unsafe { RegDeleteKeyValueW(HKEY_CURRENT_USER, wide(keys.run).as_ptr(), wide(RUN_VALUE).as_ptr()) };
        register_in(&keys, exe).unwrap();
        assert_eq!(run(), None);

        // Turned on again in Startup Apps: the missing value is written.
        write(keys.approved, RUN_VALUE, REG_BINARY, &ON).unwrap();
        register_in(&keys, exe).unwrap();
        assert_eq!(run(), Some(sz(&run_data(exe))));
    }

    #[cfg(windows)]
    #[test]
    fn a_click_turns_startup_apps_switch_and_off_outlasts_a_new_launch() {
        use windows_sys::Win32::System::Registry::{REG_BINARY, RegDeleteKeyValueW};
        let root = format!(r"Software\HarnessDeviceTest-{}-click", std::process::id());
        let _scratch = Scratch(wide(&root));
        let keys = Keys { run: format!(r"{root}\Run").leak(), approved: format!(r"{root}\StartupApproved\Run").leak() };
        let exe = Path::new(r"C:\Users\Nguyễn Văn A\AppData\Local\Harness Device\harness-device.exe");
        let run = || read(keys.run, RUN_VALUE).unwrap();
        let switch = || read(keys.approved, RUN_VALUE).unwrap();

        // On from nothing: the value alone, as the first start writes it.
        set_in(&keys, exe, true).unwrap();
        assert_eq!((run(), switch()), (Some(sz(&run_data(exe))), None));
        assert_eq!(status_in(&keys), Ok(Status::Enabled));

        set_in(&keys, exe, false).unwrap();
        assert_eq!((run(), switch()), (Some(sz(&run_data(exe))), Some(OFF.to_vec())));
        assert_eq!(status_in(&keys), Ok(Status::RequiresApproval));
        // A new launch, and an update's; then one after a reinstall, whose uninstaller took the value.
        assert_eq!(register_in(&keys, exe), Ok(false));
        // SAFETY: both strings are NUL-terminated and outlive the call.
        unsafe { RegDeleteKeyValueW(HKEY_CURRENT_USER, wide(keys.run).as_ptr(), wide(RUN_VALUE).as_ptr()) };
        assert_eq!(register_in(&keys, exe), Ok(false));
        assert_eq!(status_in(&keys), Ok(Status::RequiresApproval));

        // On again: the switch, and the value that was gone. Off in Startup Apps, whose switch keeps the time, too.
        for off in [OFF, [7, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8]] {
            write(keys.approved, RUN_VALUE, REG_BINARY, &off).unwrap();
            set_in(&keys, exe, true).unwrap();
            assert_eq!((run(), switch()), (Some(sz(&run_data(exe))), Some(ON.to_vec())));
            assert_eq!(status_in(&keys), Ok(Status::Enabled));
        }
    }

    /// Tauri's uninstaller removes the Run value on an uninstall, and on a manual upgrade that uninstalls first, and
    /// leaves state.json and Startup Apps' switch: each launch writes it again, unless that switch is off.
    #[cfg(windows)]
    #[test]
    fn a_removed_value_comes_back_unless_startup_apps_turned_it_off() {
        use windows_sys::Win32::System::Registry::{HKEY_CURRENT_USER, REG_BINARY, RegDeleteKeyValueW};
        let root = format!(r"Software\HarnessDeviceTest-{}-removed", std::process::id());
        let _scratch = Scratch(wide(&root));
        let keys = Keys { run: format!(r"{root}\Run").leak(), approved: format!(r"{root}\StartupApproved\Run").leak() };
        let exe = Path::new(r"C:\Users\Nguyễn Văn A\AppData\Local\Harness Device\harness-device.exe");
        let run = || read(keys.run, RUN_VALUE).unwrap();
        // SAFETY: both strings are NUL-terminated and outlive the call.
        let uninstall =
            || unsafe { RegDeleteKeyValueW(HKEY_CURRENT_USER, wide(keys.run).as_ptr(), wide(RUN_VALUE).as_ptr()) };

        assert_eq!(register_in(&keys, exe), Ok(true));
        assert_eq!(register_in(&keys, exe), Ok(false));
        for approved in [None, Some(ON)] {
            if let Some(approved) = approved {
                write(keys.approved, RUN_VALUE, REG_BINARY, &approved).unwrap();
            }
            uninstall();
            assert_eq!(register_in(&keys, exe), Ok(true), "{approved:?}");
            assert_eq!(run(), Some(sz(&run_data(exe))));
        }
        write(keys.approved, RUN_VALUE, REG_BINARY, &OFF).unwrap();
        uninstall();
        assert_eq!(register_in(&keys, exe), Ok(false));
        assert_eq!(run(), None);
    }
}
