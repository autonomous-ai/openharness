//! On Windows, Harness's path settings and flags take a full path on this computer (#5070): the rule of the CLI's
//! `cli/src/config/localPath.ts`, which the tests below run on the same vectors. A path that starts with two separators
//! names another computer or a device (`\\host\share`, `\\?\…`, `\\.\…`), one that starts `\??\` the object manager's
//! own namespace, and a drive with no separator after it (`C:data`) a current folder per drive the process did not
//! choose. What the OS owns is taken from the account, not the environment: the profile from the process's token.

use std::ffi::OsStr;
use std::path::PathBuf;

/// Whether Windows would take [value] off this computer, or from a folder the process did not choose. [windows] is
/// `cfg!(windows)` but in the tests, which run the Windows rule everywhere.
pub fn refused_on(value: &str, windows: bool) -> bool {
    if !windows {
        return false;
    }
    // What JavaScript's trimStart passes over too (U+FEFF), so the copies agree.
    let text = value.trim_start_matches(|c: char| c.is_whitespace() || c == '\u{feff}');
    let path = text.as_bytes();
    let sep = |at: usize| matches!(path.get(at), Some(b'\\' | b'/'));
    // Windows takes any one UTF-16 unit before a colon as a drive (`1:data` as `C:data`).
    let mut chars = text.chars();
    let drive_relative = chars.next().is_some_and(|c| c.len_utf16() == 1 && c != '\\' && c != '/')
        && chars.next() == Some(':')
        && !matches!(chars.next(), Some('\\' | '/'));
    (sep(0) && sep(1)) || (sep(0) && path.get(1) == Some(&b'?') && path.get(2) == Some(&b'?') && sep(3)) || drive_relative
}

/// [refused_on] for this platform; a value that is not text is refused on Windows.
pub fn refused(value: &OsStr) -> bool {
    value.to_str().map_or(cfg!(windows), |text| refused_on(text, cfg!(windows)))
}

/// The message a refused setting or flag gets: it names the setting, never the value.
pub fn refusal(setting: &str) -> String {
    format!("{setting} must be a full path on this computer.")
}

/// PATH's entries as Harness's own lookups search them: on Windows a drive's full path only (`C:\…`), as the CLI's
/// `pathEntries`. A share's is another computer, and any other is found from the folder the lookup runs in.
pub fn path_entries(path: &OsStr, windows: bool) -> Vec<PathBuf> {
    std::env::split_paths(path)
        .filter(|entry| {
            !windows || {
                let text = entry.to_string_lossy();
                let bytes = text.as_bytes();
                bytes.len() >= 3 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' && matches!(bytes[2], b'\\' | b'/')
            }
        })
        .collect()
}

/// The profile Windows keeps for the account that runs this process (GetUserProfileDirectoryW on its token), as the
/// CLI's `accountHome` reads it: not USERPROFILE, which any process may set for its children.
#[cfg(windows)]
pub fn account_profile() -> Option<PathBuf> {
    use std::ffi::OsString;
    use std::os::windows::ffi::OsStringExt;
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::Security::TOKEN_QUERY;
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};
    use windows_sys::Win32::UI::Shell::GetUserProfileDirectoryW;

    let mut token: HANDLE = std::ptr::null_mut();
    // SAFETY: the current process's pseudo handle, and an out pointer to a local.
    if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) } == 0 {
        return None;
    }
    let mut size: u32 = 0;
    // SAFETY: a null buffer with size 0 asks for the size, in characters with the terminator.
    unsafe { GetUserProfileDirectoryW(token, std::ptr::null_mut(), &mut size) };
    let mut buffer = vec![0u16; size as usize];
    // SAFETY: a buffer of the size just asked for.
    let read = size > 0 && unsafe { GetUserProfileDirectoryW(token, buffer.as_mut_ptr(), &mut size) } != 0;
    // SAFETY: the token opened above, closed once.
    unsafe { CloseHandle(token) };
    if !read {
        return None;
    }
    let end = buffer.iter().position(|&unit| unit == 0).unwrap_or(buffer.len());
    Some(PathBuf::from(OsString::from_wide(&buffer[..end]))).filter(|profile| !profile.as_os_str().is_empty())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn vectors() -> (Vec<String>, Vec<String>) {
        let file = concat!(env!("CARGO_MANIFEST_DIR"), "/../cli/src/config/__fixtures__/local-path-vectors.json");
        let json: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(file).unwrap()).unwrap();
        let list = |key: &str| json[key].as_array().unwrap().iter().map(|v| v.as_str().unwrap().to_owned()).collect();
        (list("refused"), list("taken"))
    }

    #[test]
    fn refuses_what_the_cli_refuses_on_windows_and_nothing_elsewhere() {
        let (refused, taken) = vectors();
        assert!(refused.len() > 10 && taken.len() > 5);
        for value in &refused {
            assert!(refused_on(value, true), "{value:?} is refused");
            assert!(!refused_on(value, false), "{value:?} is taken off Windows");
        }
        for value in &taken {
            assert!(!refused_on(value, true), "{value:?} is taken");
        }
    }

    #[test]
    fn path_entries_on_windows_are_drive_paths_only() {
        let path = OsStr::new(if cfg!(windows) { r"\\h\s;C:\Windows;tools;\root;C:rel;D:/bin" } else { "/usr/bin:rel:/bin" });
        let entries: Vec<String> = path_entries(path, cfg!(windows)).iter().map(|p| p.to_string_lossy().into_owned()).collect();
        if cfg!(windows) {
            assert_eq!(entries, [r"C:\Windows", "D:/bin"]);
        } else {
            assert_eq!(entries, ["/usr/bin", "rel", "/bin"]);
        }
    }

    #[test]
    fn the_refusal_names_the_setting_alone() {
        assert_eq!(refusal("--home"), "--home must be a full path on this computer.");
    }

    #[cfg(windows)]
    #[test]
    fn the_account_profile_is_the_tokens_whatever_userprofile_says() {
        let profile = account_profile().expect("a profile");
        assert!(profile.is_absolute() && profile.is_dir(), "{profile:?}");
        // A child given another USERPROFILE still reads the token's: asked in a child process, so this one's stays.
        let exe = std::env::current_exe().unwrap();
        let out = std::process::Command::new(exe)
            .args(["--exact", "local_path::tests::prints_the_account_profile", "--nocapture", "--include-ignored"])
            .env("USERPROFILE", r"\\127.0.0.1\x")
            .output()
            .unwrap();
        let text = String::from_utf8_lossy(&out.stdout);
        assert!(text.contains(&format!("PROFILE={}", profile.display())), "{text}");
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "run by the_account_profile_is_the_tokens_whatever_userprofile_says"]
    fn prints_the_account_profile() {
        println!("PROFILE={}", account_profile().unwrap().display());
    }
}
