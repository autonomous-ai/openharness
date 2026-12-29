//! `harness-pty read-file --max <bytes> -- <path>` run as the CLI runs it: on Windows one JSON
//! line and the file's bytes, read only from the account's temporary folder
//! (docs/plans/2026-12-09-windows-send-read-design.md); elsewhere `{"unsupported":true}` and
//! exit 3, as `raise` answers. Bad arguments exit 2 on every OS, which is also what an older host
//! answers, and stderr never names the path.
use std::ffi::{OsStr, OsString};
use std::process::{Command, Output};

const PTY: &str = env!("CARGO_BIN_EXE_harness-pty");

fn run<S: AsRef<OsStr>>(args: &[S]) -> Output {
    Command::new(PTY).args(args).output().unwrap()
}

/// Each path carries a mark of its own, so stderr is seen to name none of them.
#[test]
fn bad_arguments_exit_2_and_name_no_path() {
    let path = r"C:\path-7f3\x";
    for args in [
        &["read-file"][..],
        &["read-file", "--max"],
        &["read-file", "--max", "5"],
        &["read-file", "--max", "5", "--"],
        &["read-file", "--max", "0", "--", path],
        &["read-file", "--max", "20971522", "--", path],
        &["read-file", "--max", "x", "--", path],
        &["read-file", "--max", "-1", "--", path],
        &["read-file", "--max", "+5", "--", path],
        &["read-file", "--max", "5", path],
        &["read-file", "--", path],
        &["read-file", "--max", "5", "--", path, r"C:\path-8a1\y"],
        &["read-file", "--max", "5", "--", r"secret-5c2\file"],
        &["read-file", "--max", "5", "--", "C:path-9d4"],
        &["read-file", "--max", "5", "--", r"\path-6e5\x"],
    ] {
        let out = run(args);
        assert_eq!(out.status.code(), Some(2), "{args:?}");
        assert!(out.stdout.is_empty(), "{args:?}");
        let stderr = String::from_utf8_lossy(&out.stderr);
        for mark in ["7f3", "8a1", "5c2", "9d4", "6e5"] {
            assert!(!stderr.contains(mark), "{args:?}: {stderr}");
        }
    }
}

/// A path the OS can hold but that is no Unicode (a byte that is no UTF-8, a lone UTF-16
/// surrogate) is refused as usage, and not named either.
#[test]
fn an_argument_that_is_not_unicode_exits_2_and_names_no_path() {
    #[cfg(unix)]
    let path = {
        use std::os::unix::ffi::OsStringExt;
        OsString::from_vec(b"C:\\path-3b7\\\xff".to_vec())
    };
    #[cfg(windows)]
    let path = {
        use std::os::windows::ffi::OsStringExt;
        let units: Vec<u16> = r"C:\path-3b7\".encode_utf16().chain([0xD800]).collect();
        OsString::from_wide(&units)
    };
    let out = run(&[
        OsStr::new("read-file"),
        OsStr::new("--max"),
        OsStr::new("5"),
        OsStr::new("--"),
        &path,
    ]);
    assert_eq!(out.status.code(), Some(2));
    assert!(out.stdout.is_empty());
    let stderr = String::from_utf8_lossy(&out.stderr);
    assert!(!stderr.contains("3b7"), "{stderr}");
}

#[cfg(not(windows))]
#[test]
fn off_windows_it_is_unsupported() {
    // The bounds of --max, and each form of an absolute Windows path.
    for args in [
        ["read-file", "--max", "1", "--", r"C:\x"],
        ["read-file", "--max", "20971521", "--", "c:/x"],
        ["read-file", "--max", "5", "--", r"\\srv\share\x"],
    ] {
        let out = run(&args);
        assert_eq!(out.status.code(), Some(3), "{args:?}");
        assert_eq!(out.stdout, b"{\"unsupported\":true}\n", "{args:?}");
        assert!(out.stderr.is_empty(), "{args:?}");
    }
}

#[cfg(windows)]
mod windows {
    use super::PTY;
    use std::ffi::OsStr;
    use std::fs::{self, File};
    use std::os::windows::fs::OpenOptionsExt;
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use std::os::windows::process::CommandExt;
    use std::path::{Path, PathBuf};
    use std::process::{Command, Output, Stdio};
    use std::ptr::{null, null_mut};
    use std::sync::{OnceLock, mpsc};
    use std::time::Duration;

    use windows_sys::Win32::Foundation::{HANDLE, INVALID_HANDLE_VALUE, LUID};
    use windows_sys::Win32::Security::{
        AdjustTokenPrivileges, LUID_AND_ATTRIBUTES, LookupPrivilegeValueW, SE_BACKUP_NAME,
        SE_PRIVILEGE_ENABLED, TOKEN_ADJUST_PRIVILEGES, TOKEN_PRIVILEGES, TOKEN_QUERY,
    };
    use windows_sys::Win32::Storage::FileSystem::{
        BY_HANDLE_FILE_INFORMATION, FILE_FLAG_BACKUP_SEMANTICS, FILE_ID_DESCRIPTOR,
        FILE_ID_DESCRIPTOR_0, FILE_READ_ATTRIBUTES, FILE_SHARE_DELETE, FILE_SHARE_READ,
        FILE_SHARE_WRITE, FileIdType, GetFileInformationByHandle, GetShortPathNameW, OpenFileById,
    };
    use windows_sys::Win32::System::Registry::{
        HKEY, HKEY_CURRENT_USER, KEY_QUERY_VALUE, KEY_SET_VALUE, REG_SZ, RegCloseKey,
        RegDeleteValueW, RegOpenKeyExW, RegQueryValueExW, RegSetValueExW,
    };
    use windows_sys::Win32::System::Threading::{
        CREATE_NO_WINDOW, GetCurrentProcess, OpenProcessToken,
    };
    use windows_sys::Win32::UI::Shell::GetUserProfileDirectoryW;

    /// The most `--max` takes: the CLI's 20 MiB and one byte more.
    const MAX: u64 = 20 * 1024 * 1024 + 1;

    /// One answer: the exit, the first line, and the bytes after it.
    struct Answer {
        code: i32,
        line: String,
        bytes: Vec<u8>,
    }

    fn command(max: u64, path: impl AsRef<OsStr>) -> Command {
        let mut command = Command::new(PTY);
        command
            .args(["read-file", "--max", &max.to_string(), "--"])
            .arg(path);
        command
    }

    /// [out] as an answer. Nothing ever goes to stderr.
    fn answer(out: Output) -> Answer {
        assert!(
            out.stderr.is_empty(),
            "stderr: {}",
            String::from_utf8_lossy(&out.stderr)
        );
        let split = out
            .stdout
            .iter()
            .position(|&b| b == b'\n')
            .map_or(out.stdout.len(), |at| at + 1);
        Answer {
            code: out.status.code().expect("an exit code"),
            line: String::from_utf8(out.stdout[..split].to_vec()).expect("a UTF-8 line"),
            bytes: out.stdout[split..].to_vec(),
        }
    }

    fn read_max(max: u64, path: impl AsRef<OsStr>) -> Answer {
        answer(command(max, path).output().unwrap())
    }

    fn read(path: impl AsRef<OsStr>) -> Answer {
        read_max(MAX, path)
    }

    /// [path] read whole: its size, then all its bytes.
    fn assert_read(path: impl AsRef<OsStr>, bytes: &[u8]) {
        let path = path.as_ref();
        let read = read(path);
        let size = format!("{{\"size\":{}}}\n", bytes.len());
        assert_eq!((read.code, read.line.as_str()), (0, size.as_str()), "{path:?}");
        assert_eq!(read.bytes, bytes, "{path:?}");
    }

    /// The refusal line for [why], naming the account's folder.
    fn refusal(why: &str) -> String {
        let folder = serde_json::to_string(account_folder()).unwrap();
        format!("{{\"refused\":\"{why}\",\"folder\":{folder}}}\n")
    }

    /// [answer] is [why]'s refusal, and nothing of the file follows it.
    fn assert_refusal(answer: Answer, why: &str, path: &OsStr) {
        assert_eq!(
            (answer.code, answer.line.as_str()),
            (1, refusal(why).as_str()),
            "{path:?}"
        );
        assert!(answer.bytes.is_empty(), "{path:?}");
    }

    fn assert_refused(path: impl AsRef<OsStr>, why: &str) {
        let path = path.as_ref();
        assert_refusal(read(path), why, path);
    }

    fn assert_missing(path: impl AsRef<OsStr>, code: &str) {
        let path = path.as_ref();
        let read = read(path);
        let line = format!("{{\"refused\":\"missing\",\"code\":\"{code}\"}}\n");
        assert_eq!((read.code, read.line.as_str()), (1, line.as_str()), "{path:?}");
        assert!(read.bytes.is_empty(), "{path:?}");
    }

    /// The account's temporary folder as `read-file` names it, from its refusal of a path
    /// outside: files made in it are where the binary itself reads.
    fn account_folder() -> &'static str {
        static FOLDER: OnceLock<String> = OnceLock::new();
        FOLDER.get_or_init(|| {
            let outside = Path::new(env!("CARGO_TARGET_TMPDIR")).join("read-file-not-there");
            let read = read(&outside);
            assert_eq!(read.code, 1, "{}", read.line);
            let line: serde_json::Value = serde_json::from_str(&read.line).unwrap();
            assert_eq!(line["refused"], "outside", "{}", read.line);
            line["folder"].as_str().expect("the folder is named").to_owned()
        })
    }

    /// [path] as Windows names it, `\\?\` trimmed by hand.
    fn resolved(path: &Path) -> String {
        let full = fs::canonicalize(path).unwrap();
        let full = full.to_str().unwrap();
        full.strip_prefix(r"\\?\").unwrap_or(full).to_owned()
    }

    /// [path] with each name in its 8.3 form where it has one, as `GetShortPathNameW` gives it.
    fn short_form(path: &str) -> String {
        let long: Vec<u16> = path.encode_utf16().chain([0]).collect();
        let mut short = vec![0u16; 32 * 1024];
        let len = unsafe {
            GetShortPathNameW(long.as_ptr(), short.as_mut_ptr(), short.len() as u32)
        } as usize;
        assert!(
            len > 0 && len < short.len(),
            "GetShortPathNameW: {}",
            std::io::Error::last_os_error()
        );
        String::from_utf16(&short[..len]).unwrap()
    }

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain([0]).collect()
    }

    /// `<the account's profile folder>\AppData\Local\Temp`, the profile folder as Windows keeps it
    /// for this process's user (`GetUserProfileDirectoryW`).
    fn profile_temp() -> String {
        let mut token: HANDLE = null_mut();
        let opened = unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) };
        assert_ne!(opened, 0, "{}", std::io::Error::last_os_error());
        let token = unsafe { OwnedHandle::from_raw_handle(token as _) };
        let mut profile = vec![0u16; 32 * 1024];
        let mut len = profile.len() as u32;
        let handle = token.as_raw_handle() as HANDLE;
        let found = unsafe { GetUserProfileDirectoryW(handle, profile.as_mut_ptr(), &mut len) };
        assert_ne!(found, 0, "{}", std::io::Error::last_os_error());
        let end = profile.iter().position(|&unit| unit == 0).unwrap();
        format!(r"{}\AppData\Local\Temp", String::from_utf16(&profile[..end]).unwrap())
    }

    /// The account's `TEMP` and `TMP` in its own registry (`HKCU\Environment`) set to another
    /// folder while this lives, each put back as it was when it is dropped, a panic included.
    struct RegistryTemp {
        key: HKEY,
        /// Each name's value before, or `None` where it had none.
        was: Vec<(&'static str, Option<Value>)>,
    }

    /// A registry value: its type and its bytes.
    type Value = (u32, Vec<u8>);

    impl RegistryTemp {
        fn set(folder: &Path) -> RegistryTemp {
            let mut key: HKEY = null_mut();
            let rights = KEY_QUERY_VALUE | KEY_SET_VALUE;
            let opened = unsafe {
                RegOpenKeyExW(HKEY_CURRENT_USER, wide("Environment").as_ptr(), 0, rights, &mut key)
            };
            assert_eq!(opened, 0, "{}", std::io::Error::from_raw_os_error(opened as i32));
            let mut registry = RegistryTemp { key, was: Vec::new() };
            let value: Vec<u8> = wide(folder.to_str().unwrap())
                .iter()
                .flat_map(|unit| unit.to_le_bytes())
                .collect();
            for name in ["TEMP", "TMP"] {
                // Kept before it is changed, so a failed write is put back too.
                let was = registry.value(name);
                registry.was.push((name, was));
                registry.write(name, REG_SZ, &value).unwrap();
            }
            registry
        }

        fn value(&self, name: &str) -> Option<Value> {
            let name = wide(name);
            let (mut kind, mut size) = (0, 0);
            let asked = unsafe {
                RegQueryValueExW(self.key, name.as_ptr(), null(), &mut kind, null_mut(), &mut size)
            };
            // Not there.
            if asked == 2 {
                return None;
            }
            assert_eq!(asked, 0, "{}", std::io::Error::from_raw_os_error(asked as i32));
            let mut bytes = vec![0u8; size as usize];
            let read = unsafe {
                RegQueryValueExW(
                    self.key,
                    name.as_ptr(),
                    null(),
                    &mut kind,
                    bytes.as_mut_ptr(),
                    &mut size,
                )
            };
            assert_eq!(read, 0, "{}", std::io::Error::from_raw_os_error(read as i32));
            bytes.truncate(size as usize);
            Some((kind, bytes))
        }

        fn write(&self, name: &str, kind: u32, bytes: &[u8]) -> std::io::Result<()> {
            let name = wide(name);
            let written = unsafe {
                RegSetValueExW(self.key, name.as_ptr(), 0, kind, bytes.as_ptr(), bytes.len() as u32)
            };
            match written {
                0 => Ok(()),
                code => Err(std::io::Error::from_raw_os_error(code as i32)),
            }
        }
    }

    impl Drop for RegistryTemp {
        fn drop(&mut self) {
            for (name, was) in &self.was {
                let put_back = match was {
                    Some((kind, bytes)) => self.write(name, *kind, bytes),
                    None => match unsafe { RegDeleteValueW(self.key, wide(name).as_ptr()) } {
                        0 => Ok(()),
                        code => Err(std::io::Error::from_raw_os_error(code as i32)),
                    },
                };
                // No panic in a drop, which may run in one.
                if let Err(err) = put_back {
                    eprintln!("HKCU\\Environment {name} was not put back: {err}");
                }
            }
            unsafe { RegCloseKey(self.key) };
        }
    }

    /// A folder of the test's own in the account's temporary folder.
    fn inside_dir() -> tempfile::TempDir {
        tempfile::Builder::new()
            .prefix("read-file-")
            .tempdir_in(account_folder())
            .unwrap()
    }

    /// A folder outside the account's temporary folder.
    fn outside_dir() -> tempfile::TempDir {
        let dir = tempfile::tempdir_in(env!("CARGO_TARGET_TMPDIR")).unwrap();
        let named = resolved(dir.path()).to_ascii_lowercase();
        let folder = format!(r"{}\", account_folder().to_ascii_lowercase());
        assert!(!named.starts_with(&folder), "{named} is in {folder}");
        dir
    }

    /// A folder beside the account's temporary folder, so on its drive: a file's names are all on
    /// one drive.
    fn beside_dir() -> tempfile::TempDir {
        let (parent, _) = account_folder().rsplit_once('\\').unwrap();
        tempfile::Builder::new()
            .prefix("read-file-")
            .tempdir_in(parent)
            .unwrap()
    }

    /// [path] opened with no sharing: any other open of it fails until this is dropped.
    fn hold(path: &Path) -> File {
        fs::OpenOptions::new()
            .read(true)
            .share_mode(0)
            .open(path)
            .unwrap()
    }

    /// [link] made a junction to [target], as `mklink /J` makes one (no privilege needed).
    fn junction(link: &Path, target: &Path) {
        let cmd = PathBuf::from(std::env::var_os("SystemRoot").unwrap())
            .join("System32")
            .join("cmd.exe");
        // A relative ASCII name: cmd parses the folder's own name no further.
        let out = Command::new(cmd)
            .current_dir(link.parent().unwrap())
            .args(["/d", "/v:off", "/c", "mklink", "/J"])
            .arg(link.file_name().unwrap())
            .arg(target)
            .output()
            .unwrap();
        assert!(
            out.status.success(),
            "mklink: {} {}",
            String::from_utf8_lossy(&out.stdout),
            String::from_utf8_lossy(&out.stderr)
        );
    }

    /// [link] made a file link to [target] ([link_made]).
    fn file_link(target: &Path, link: &Path) -> bool {
        link_made(std::os::windows::fs::symlink_file(target, link))
    }

    /// [link] made a folder link to [target] ([link_made]).
    fn folder_link(target: &Path, link: &Path) -> bool {
        link_made(std::os::windows::fs::symlink_dir(target, link))
    }

    /// Whether the link [made] is there. False, with a line on stderr, when Windows refuses to
    /// make one (no Developer Mode or admin); under `CI` that fails instead.
    fn link_made(made: std::io::Result<()>) -> bool {
        match made {
            Ok(()) => true,
            Err(err) if std::env::var_os("CI").is_none() => {
                eprintln!("skipped: no link could be made: {err}");
                false
            }
            Err(err) => panic!("no link could be made: {err}"),
        }
    }

    /// `real\note.md` in [folder], holding [bytes].
    fn note_in(folder: &Path, bytes: &[u8]) -> PathBuf {
        let real = folder.join("real");
        fs::create_dir(&real).unwrap();
        let file = real.join("note.md");
        fs::write(&file, bytes).unwrap();
        file
    }

    /// [file] kept from every open while the guards live: no one may open it, nor list its
    /// folder, which would let its attributes be read. An open that reaches it fails, even one
    /// for its attributes alone, so a name that leads to it and is refused, not `missing`, was
    /// never followed to it.
    fn kept_from_every_open(file: &Path) -> [Denied; 2] {
        let kept = [Denied::on(file, "F"), Denied::on(file.parent().unwrap(), "RD")];
        // No backup semantics: the backup right another test turns on reaches no such open.
        let opened = fs::OpenOptions::new()
            .access_mode(FILE_READ_ATTRIBUTES)
            .open(file);
        let denied = opened.expect_err("the file is kept from every open");
        assert_eq!(denied.kind(), std::io::ErrorKind::PermissionDenied, "{denied}");
        kept
    }

    /// `icacls <path> <args>`: its output when it fails.
    fn icacls(path: &Path, args: &[&str]) -> Result<(), String> {
        let icacls = PathBuf::from(std::env::var_os("SystemRoot").unwrap())
            .join("System32")
            .join("icacls.exe");
        let out = Command::new(icacls).arg(path).args(args).output().unwrap();
        if out.status.success() {
            return Ok(());
        }
        Err(format!(
            "icacls: {} {}",
            String::from_utf8_lossy(&out.stdout),
            String::from_utf8_lossy(&out.stderr)
        ))
    }

    /// [path]'s bytes kept from everyone, as `icacls /deny` keeps them: its attributes are still
    /// read, and it can still be deleted.
    fn deny_reading(path: &Path) {
        icacls(path, &["/deny", "*S-1-1-0:(RD)"]).unwrap();
    }

    /// [rights] (as icacls names them) kept from everyone on a path while this lives; every such
    /// deny is taken away again when it is dropped, a panic included, so the path can be removed.
    struct Denied(PathBuf);

    impl Denied {
        fn on(path: &Path, rights: &str) -> Denied {
            let denied = Denied(path.to_owned());
            icacls(path, &["/deny", &format!("*S-1-1-0:({rights})")]).unwrap();
            denied
        }
    }

    impl Drop for Denied {
        fn drop(&mut self) {
            // No panic in a drop, which may run in one.
            if let Err(err) = icacls(&self.0, &["/remove:d", "*S-1-1-0"]) {
                eprintln!("{err}");
            }
        }
    }

    /// This process's right to back files up, on until it is dropped: a `read-file` it starts
    /// meanwhile holds it on too.
    struct BackupRight {
        token: OwnedHandle,
        luid: LUID,
    }

    impl BackupRight {
        /// The right turned on. `None`, with a line on stderr, when the account has no such
        /// right (no administrator); under `CI` that fails instead.
        fn on() -> Option<BackupRight> {
            let mut token: HANDLE = null_mut();
            let rights = TOKEN_ADJUST_PRIVILEGES | TOKEN_QUERY;
            let opened = unsafe { OpenProcessToken(GetCurrentProcess(), rights, &mut token) };
            assert_ne!(opened, 0, "{}", std::io::Error::last_os_error());
            let token = unsafe { OwnedHandle::from_raw_handle(token as _) };
            let mut luid = LUID {
                LowPart: 0,
                HighPart: 0,
            };
            let found = unsafe { LookupPrivilegeValueW(null(), SE_BACKUP_NAME, &mut luid) };
            assert_ne!(found, 0, "{}", std::io::Error::last_os_error());
            let right = BackupRight { token, luid };
            match right.set(SE_PRIVILEGE_ENABLED) {
                Ok(()) => Some(right),
                Err(err) if std::env::var_os("CI").is_none() => {
                    eprintln!("skipped: the backup right could not be turned on: {err}");
                    None
                }
                Err(err) => panic!("the backup right could not be turned on: {err}"),
            }
        }

        fn set(&self, attributes: u32) -> std::io::Result<()> {
            let privileges = TOKEN_PRIVILEGES {
                PrivilegeCount: 1,
                Privileges: [LUID_AND_ATTRIBUTES {
                    Luid: self.luid,
                    Attributes: attributes,
                }],
            };
            let token = self.token.as_raw_handle() as HANDLE;
            let done = unsafe {
                AdjustTokenPrivileges(token, 0, &privileges, 0, null_mut(), null_mut())
            };
            // It also succeeds for a right the token does not hold, and says so in its last error.
            let err = std::io::Error::last_os_error();
            if done == 0 || err.raw_os_error() != Some(0) {
                return Err(err);
            }
            Ok(())
        }
    }

    impl Drop for BackupRight {
        fn drop(&mut self) {
            let _ = self.set(0);
        }
    }

    /// The account's folder is its profile's `AppData\Local\Temp`, as Windows names it. Where
    /// Windows keeps a folder for each logon session (a runner's `…\Temp\2`), that one is inside it.
    #[test]
    fn the_account_folder_is_its_profiles_temp() {
        let expected = profile_temp();
        let folder = account_folder();
        assert!(folder.eq_ignore_ascii_case(&expected), "{folder} is not {expected}");
        assert_eq!(folder, resolved(Path::new(&expected)));
    }

    /// Whatever the account's own registry says its `TEMP` and `TMP` are, the folder is its
    /// profile's: a file in the folder the registry names is outside, and one in the profile's is
    /// read.
    #[test]
    fn the_registrys_temp_and_tmp_do_not_choose_the_folder() {
        let expected = profile_temp();
        let dir = inside_dir();
        let here = dir.path().join("note.md");
        fs::write(&here, b"inside bytes").unwrap();
        let other = outside_dir();
        let there = other.path().join("note.md");
        fs::write(&there, b"outside bytes").unwrap();
        let _registry = RegistryTemp::set(other.path());
        let read = read(&there);
        let line: serde_json::Value = serde_json::from_str(&read.line).unwrap();
        assert_eq!(read.code, 1, "{}", read.line);
        assert_eq!(line["refused"], "outside", "{}", read.line);
        let folder = line["folder"].as_str().expect("the folder is named");
        assert!(folder.eq_ignore_ascii_case(&expected), "{folder} is not {expected}");
        assert!(read.bytes.is_empty());
        assert_read(&here, b"inside bytes");
    }

    #[test]
    fn a_file_in_the_folder_is_read_whole_with_its_size() {
        let dir = inside_dir();
        let file = dir.path().join("note.md");
        // Bytes as they are: no line ending or encoding is changed.
        let bytes = b"build ok\r\n\0\xff\n";
        fs::write(&file, bytes).unwrap();
        assert_read(&file, bytes);
    }

    #[test]
    fn an_empty_file_is_read() {
        let dir = inside_dir();
        let file = dir.path().join("empty.md");
        fs::write(&file, b"").unwrap();
        let read = read(&file);
        assert_eq!((read.code, read.line.as_str()), (0, "{\"size\":0}\n"));
        assert!(read.bytes.is_empty());
    }

    #[test]
    fn max_stops_the_read_and_the_size_is_the_whole_file() {
        let dir = inside_dir();
        let file = dir.path().join("ten.md");
        fs::write(&file, b"0123456789").unwrap();
        let read = read_max(4, &file);
        assert_eq!((read.code, read.line.as_str()), (0, "{\"size\":10}\n"));
        assert_eq!(read.bytes, b"0123");
    }

    #[test]
    fn the_folder_typed_short_long_in_another_case_or_with_slashes_reads_the_same_file() {
        let dir = inside_dir();
        let own = dir.path().file_name().unwrap().to_str().unwrap();
        let file = dir.path().join("note.md");
        fs::write(&file, b"same").unwrap();
        // The folder in its 8.3 form, as a pane's `TEMP` may give it (a runner's names its user
        // folder so). Under `CI` it is seen to differ from the long form.
        let short = short_form(account_folder());
        if std::env::var_os("CI").is_some() {
            assert!(short.contains('~'), "{short} has no 8.3 name");
        }
        let long = format!(r"{}\{own}\note.md", account_folder());
        for path in [
            format!(r"{short}\{own}\note.md"),
            short_form(file.to_str().unwrap()),
            long.clone(),
            long.to_ascii_uppercase(),
            long.replace('\\', "/"),
        ] {
            assert_read(&path, b"same");
        }
        // The short form names the folder, so a file not there is missing, as in the long form.
        assert_missing(format!(r"{short}\{own}\none.md"), "ERROR_FILE_NOT_FOUND");
    }

    #[test]
    fn a_name_with_spaces_vietnamese_and_shell_characters_is_read() {
        let dir = inside_dir();
        let file = dir.path().join("Báo cáo & ảnh 100%.zip");
        fs::write(&file, b"zip").unwrap();
        assert_read(&file, b"zip");
    }

    #[test]
    fn a_path_longer_than_max_path_is_read() {
        let dir = inside_dir();
        let mut folder = dir.path().to_path_buf();
        for i in 0..4 {
            folder.push(format!("{i}-{}", "a".repeat(80)));
        }
        fs::create_dir_all(&folder).unwrap();
        let file = folder.join("note.md");
        fs::write(&file, b"far").unwrap();
        assert!(file.as_os_str().len() > 300);
        assert_read(&file, b"far");
    }

    #[test]
    fn a_junction_folder_on_the_path_that_leads_outside_is_refused() {
        let dir = inside_dir();
        let sub = dir.path().join("sub");
        fs::create_dir(&sub).unwrap();
        let file = sub.join("note.md");
        fs::write(&file, b"inside bytes").unwrap();
        assert_read(&file, b"inside bytes");
        let outside = outside_dir();
        fs::write(outside.path().join("note.md"), b"outside bytes").unwrap();
        fs::remove_dir_all(&sub).unwrap();
        junction(&sub, outside.path());
        // The same name now leads outside: refused, and none of its bytes are written.
        assert_eq!(fs::read(&file).unwrap(), b"outside bytes");
        assert_refused(&file, "outside");
    }

    /// A folder link on the path below the account's folder is not followed, even to a file in
    /// the folder, and what it leads to is never opened.
    #[test]
    fn a_folder_link_on_the_path_is_refused_and_not_followed() {
        let dir = inside_dir();
        let file = note_in(dir.path(), b"inside bytes");
        assert_read(&file, b"inside bytes");
        let link = dir.path().join("sub");
        if !folder_link(file.parent().unwrap(), &link) {
            return;
        }
        let through = link.join("note.md");
        // The test's own process follows it to the file.
        assert_eq!(fs::read(&through).unwrap(), b"inside bytes");
        let _kept = kept_from_every_open(&file);
        assert_refused(&through, "outside");
    }

    #[test]
    fn a_hard_link_a_folder_and_the_folder_itself_are_refused() {
        let dir = inside_dir();
        let first = dir.path().join("first.md");
        fs::write(&first, b"linked").unwrap();
        assert_read(&first, b"linked");
        let second = dir.path().join("second.md");
        fs::hard_link(&first, &second).unwrap();
        assert_refused(&first, "linked");
        assert_refused(&second, "linked");
        let folder = dir.path().join("folder");
        fs::create_dir(&folder).unwrap();
        assert_refused(&folder, "not_a_file");
        assert_refused(account_folder(), "outside");
        assert_refused(format!(r"{}\", account_folder()), "outside");
    }

    /// A file with one name in the folder and one outside it: `linked` by the one, outside by the
    /// other.
    #[test]
    fn a_file_with_one_name_inside_and_one_outside_is_refused() {
        let beside = beside_dir();
        let there = beside.path().join("note.md");
        fs::write(&there, b"outside bytes").unwrap();
        let dir = inside_dir();
        let here = dir.path().join("note.md");
        fs::hard_link(&there, &here).unwrap();
        assert_refused(&here, "linked");
        assert_refused(&there, "outside");
    }

    /// Opened, a name that is not there would answer `missing`.
    #[test]
    fn a_path_outside_is_refused_unopened() {
        let outside = outside_dir();
        let file = outside.path().join("note.md");
        fs::write(&file, b"outside bytes").unwrap();
        assert_refused(&file, "outside");
        assert_refused(outside.path().join("none.md"), "outside");
    }

    #[test]
    fn device_and_raw_paths_are_refused_unopened() {
        let dir = inside_dir();
        let file = dir.path().join("note.md");
        fs::write(&file, b"inside bytes").unwrap();
        let plain = file.to_str().unwrap();
        assert_read(plain, b"inside bytes");
        let _held = hold(&file);
        // An open of the file itself is seen.
        assert_missing(plain, "ERROR_SHARING_VIOLATION");
        for prefix in [r"\\.\", r"\\?\", r"\??\", "//./"] {
            assert_refused(format!("{prefix}{plain}"), "outside");
        }
    }

    /// The folder typed through a share that leads to it, its drive's administrative share by this
    /// computer's name and by its address (`\\localhost\C$\…`), is refused as `outside` before
    /// anything is opened: the test's own process reads the file through each, and once the file
    /// is kept from every open, read-file answers `missing` for its own path but `outside` for each
    /// share's. Under `CI`, whose account is an administrator, the share must be there.
    #[test]
    fn the_folder_typed_through_a_share_is_refused_unopened() {
        let dir = inside_dir();
        let file = note_in(dir.path(), b"inside bytes");
        let plain = file.to_str().unwrap();
        assert_read(plain, b"inside bytes");
        let (drive, rest) = plain.split_at(2);
        let letter = drive.strip_suffix(':').unwrap();
        let shared = ["localhost", "127.0.0.1"].map(|host| format!(r"\\{host}\{letter}${rest}"));
        for path in &shared {
            match fs::read(path) {
                Ok(bytes) => assert_eq!(bytes, b"inside bytes", "{path}"),
                Err(err) if std::env::var_os("CI").is_none() => {
                    eprintln!("skipped: {path} could not be read: {err}");
                    return;
                }
                Err(err) => panic!("{path} could not be read: {err}"),
            }
        }
        let _kept = kept_from_every_open(&file);
        assert_missing(plain, "ERROR_ACCESS_DENIED");
        for path in &shared {
            assert_refused(path, "outside");
        }
    }

    /// A device's name is no file in the folder. Windows versions differ on whether a full path
    /// still names the device, so either refusal is right; a read that waits on one is not.
    #[test]
    fn device_names_in_the_folder_are_refused_quickly() {
        for name in ["NUL", "CON"] {
            let path = format!(r"{}\{name}", account_folder());
            let child = command(MAX, &path)
                .stdin(Stdio::null())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .spawn()
                .unwrap();
            let pid = child.id();
            let (done, answered) = mpsc::channel();
            std::thread::spawn(move || {
                let _ = done.send(child.wait_with_output());
            });
            let Ok(out) = answered.recv_timeout(Duration::from_secs(5)) else {
                let _ = Command::new("taskkill")
                    .args(["/F", "/PID", &pid.to_string()])
                    .creation_flags(CREATE_NO_WINDOW)
                    .status();
                panic!("{name}: no answer within 5 s");
            };
            let read = answer(out.unwrap());
            let line: serde_json::Value = serde_json::from_str(&read.line).unwrap();
            assert_eq!(read.code, 1, "{name}: {}", read.line);
            assert!(
                line["refused"] == "outside" || line["refused"] == "missing",
                "{name}: {}",
                read.line
            );
            assert!(read.bytes.is_empty(), "{name}");
        }
    }

    #[test]
    fn its_own_environment_does_not_choose_the_folder() {
        let outside = outside_dir();
        let there = outside.path().join("note.md");
        fs::write(&there, b"outside bytes").unwrap();
        let dir = inside_dir();
        let here = dir.path().join("note.md");
        fs::write(&here, b"inside bytes").unwrap();
        let with_own_environment = |path: &Path| {
            // SystemDrive reaches the folder only through a profile path in the registry that holds
            // `%SystemDrive%`. Windows writes a user's out in full, and changing a runner's would
            // change it for every process there, so `drive`'s own test covers that case.
            let names = ["TEMP", "TMP", "USERPROFILE", "LOCALAPPDATA", "SystemDrive"];
            answer(
                command(MAX, path)
                    .envs(names.map(|name| (name, outside.path())))
                    .output()
                    .unwrap(),
            )
        };
        assert_refusal(with_own_environment(&there), "outside", there.as_os_str());
        let read = with_own_environment(&here);
        assert_eq!((read.code, read.line.as_str()), (0, "{\"size\":12}\n"));
        assert_eq!(read.bytes, b"inside bytes");
    }

    /// A link as the last name is not followed, wherever it leads, and nothing it leads to is
    /// opened: a file in the folder, a file outside it, a device. A Mac follows one and judges
    /// what it reaches.
    #[test]
    fn a_link_as_the_last_name_is_refused_and_not_followed() {
        let dir = inside_dir();
        let inside = note_in(dir.path(), b"inside bytes");
        assert_read(&inside, b"inside bytes");
        let link_in = dir.path().join("link-in.md");
        if !file_link(&inside, &link_in) {
            return;
        }
        let outside = outside_dir();
        let far = note_in(outside.path(), b"outside bytes");
        let link_out = dir.path().join("link-out.md");
        assert!(file_link(&far, &link_out));
        // The test's own process follows each.
        assert_eq!(fs::read(&link_in).unwrap(), b"inside bytes");
        assert_eq!(fs::read(&link_out).unwrap(), b"outside bytes");
        let _kept = [kept_from_every_open(&inside), kept_from_every_open(&far)];
        assert_refused(&link_in, "outside");
        assert_refused(&link_out, "outside");
        // A device is never a file in the folder: its link is refused before it is reached.
        let link_device = dir.path().join("link-device.md");
        assert!(file_link(Path::new(r"\\.\NUL"), &link_device));
        assert_refused(&link_device, "outside");
    }

    /// A junction as the last name is not followed either, to a folder in the folder or outside.
    #[test]
    fn a_junction_as_the_last_name_is_refused_and_not_followed() {
        let dir = inside_dir();
        let inner = dir.path().join("inner");
        fs::create_dir(&inner).unwrap();
        assert_refused(&inner, "not_a_file");
        let junction_in = dir.path().join("junction-in");
        junction(&junction_in, &inner);
        assert_refused(&junction_in, "outside");
        let outside = outside_dir();
        let junction_out = dir.path().join("junction-out");
        junction(&junction_out, outside.path());
        assert_refused(&junction_out, "outside");
    }

    /// A junction on the path below the account's folder is not followed, even to a file in the
    /// folder, and what it leads to is never opened, whoever made it.
    #[test]
    fn a_junction_on_the_path_is_refused_and_not_followed() {
        let dir = inside_dir();
        let file = note_in(dir.path(), b"inside bytes");
        assert_read(&file, b"inside bytes");
        let via = dir.path().join("via");
        junction(&via, file.parent().unwrap());
        let through = via.join("note.md");
        // The test's own process follows it to the file.
        assert_eq!(fs::read(&through).unwrap(), b"inside bytes");
        let _kept = kept_from_every_open(&file);
        assert_refused(&through, "outside");
    }

    #[test]
    fn a_missing_file_or_folder_answers_missing() {
        let dir = inside_dir();
        assert_missing(dir.path().join("none.md"), "ERROR_FILE_NOT_FOUND");
        assert_missing(
            dir.path().join("none").join("note.md"),
            "ERROR_PATH_NOT_FOUND",
        );
    }

    #[test]
    fn a_file_held_without_sharing_answers_missing_with_its_code() {
        let dir = inside_dir();
        let file = dir.path().join("note.md");
        fs::write(&file, b"held").unwrap();
        assert_read(&file, b"held");
        let _held = hold(&file);
        assert_missing(&file, "ERROR_SHARING_VIOLATION");
    }

    /// Each name is opened, and the bytes are read, with the account's own rights, whatever right
    /// its caller has on: with the backup right on, which a `read-file` the test starts holds on
    /// too, a folder no one may open is not opened, as the last name or on the way, and a file no
    /// one may read is not read. The test's own process opens that folder with the right, so the
    /// right is seen to be on.
    #[test]
    fn the_backup_right_opens_nothing_the_account_may_not() {
        let dir = inside_dir();
        let file = dir.path().join("note.md");
        fs::write(&file, b"kept").unwrap();
        assert_read(&file, b"kept");
        deny_reading(&file);
        let denied = fs::read(&file).unwrap_err();
        assert_eq!(denied.kind(), std::io::ErrorKind::PermissionDenied, "{denied}");
        let locked = dir.path().join("locked");
        fs::create_dir(&locked).unwrap();
        // A file the account may read, in a folder no one may open.
        let within = locked.join("note.md");
        fs::write(&within, b"within").unwrap();
        assert_read(&within, b"within");
        let _locked = Denied::on(&locked, "F");
        // Listing its parent would let its attributes be read.
        let _unlisted = Denied::on(dir.path(), "RD");
        assert_missing(&locked, "ERROR_ACCESS_DENIED");
        assert_missing(&within, "ERROR_ACCESS_DENIED");
        let Some(_right) = BackupRight::on() else {
            return;
        };
        fs::OpenOptions::new()
            .access_mode(FILE_READ_ATTRIBUTES)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
            .open(&locked)
            .expect("with the backup right on, the test's own process opens the folder");
        assert_missing(&locked, "ERROR_ACCESS_DENIED");
        assert_missing(&within, "ERROR_ACCESS_DENIED");
        assert_missing(&file, "ERROR_ACCESS_DENIED");
    }

    /// [folder]'s id on its drive.
    fn id_of(folder: &Path) -> i64 {
        let opened = fs::OpenOptions::new()
            .access_mode(FILE_READ_ATTRIBUTES)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS)
            .open(folder)
            .unwrap();
        let mut info: BY_HANDLE_FILE_INFORMATION = unsafe { std::mem::zeroed() };
        let handle = opened.as_raw_handle() as HANDLE;
        let told = unsafe { GetFileInformationByHandle(handle, &mut info) };
        assert_ne!(told, 0, "{}", std::io::Error::last_os_error());
        ((u64::from(info.nFileIndexHigh) << 32) | u64::from(info.nFileIndexLow)) as i64
    }

    /// The folder [id] names on [volume]'s drive, opened by that id for its attributes with backup
    /// semantics, as a folder opens by its id through `OpenFileById`.
    fn open_by_id(volume: &File, id: i64) -> std::io::Result<OwnedHandle> {
        let id = FILE_ID_DESCRIPTOR {
            dwSize: size_of::<FILE_ID_DESCRIPTOR>() as u32,
            Type: FileIdType,
            Anonymous: FILE_ID_DESCRIPTOR_0 { FileId: id },
        };
        let share = FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE;
        let volume = volume.as_raw_handle() as HANDLE;
        let rights = FILE_READ_ATTRIBUTES;
        let flags = FILE_FLAG_BACKUP_SEMANTICS;
        let opened = unsafe { OpenFileById(volume, &id, rights, share, null(), flags) };
        if opened == INVALID_HANDLE_VALUE {
            return Err(std::io::Error::last_os_error());
        }
        Ok(unsafe { OwnedHandle::from_raw_handle(opened as _) })
    }

    /// The folder holding a file's one name, which the read opens by its id to judge where the
    /// name is, opens with the account's own rights, as every name on the way does: with the
    /// backup right on, read-file answers as without it. The folder's own attributes are kept from
    /// everyone while its parent still lists it, so read-file opens it on the way: by its id, with
    /// no parent to list it, the folder opens only through the right, as the test's own process
    /// shows.
    #[test]
    fn the_backup_right_opens_no_folder_by_its_id() {
        let dir = inside_dir();
        let locked = dir.path().join("locked");
        fs::create_dir(&locked).unwrap();
        let file = locked.join("note.md");
        fs::write(&file, b"within").unwrap();
        assert_read(&file, b"within");
        let id = id_of(&locked);
        let _unread = Denied::on(&locked, "RA");
        // Opened by its name in its parent, and judged.
        assert_refused(&locked, "not_a_file");
        let volume = File::open(&file).unwrap();
        let denied = open_by_id(&volume, id).expect_err("without the right, by its id");
        assert_eq!(denied.kind(), std::io::ErrorKind::PermissionDenied, "{denied}");
        assert_missing(&file, "ERROR_ACCESS_DENIED");
        let Some(_right) = BackupRight::on() else {
            return;
        };
        open_by_id(&volume, id).expect("with the backup right on, the test's own process opens it");
        assert_missing(&file, "ERROR_ACCESS_DENIED");
    }
}
