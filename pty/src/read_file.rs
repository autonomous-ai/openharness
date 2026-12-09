//! `harness-pty read-file --max <bytes> -- <path>` (Windows): the bytes of one file in the
//! account's temporary folder, for `harness send --file` and `--text-file`
//! (cli/src/messages/command.ts). Those read with no permission question, so they must never read
//! for an agent a file it could not read itself. Node can neither open a file without following
//! links nor name the file a handle holds, so the CLI asks this: it judges the file one handle
//! holds by that handle's own final path, and reads it through that handle opened again for
//! reading (docs/plans/2026-12-09-windows-send-read-design.md).
//!
//! Its answers and path rules are every OS's code, so every OS tests them; the read is Windows'
//! (`run`).

use serde::Serialize;

/// The most bytes one read asks for: the CLI's 20 MiB and one byte more, so a file past the limit
/// is seen past it.
pub const MAX_BYTES: u64 = 20 * 1024 * 1024 + 1;

/// Why a file is not read.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Why {
    /// Not inside the account's temporary folder, or the folder could not be named.
    Outside,
    /// No regular file on a disk: a folder, a pipe, a device.
    NotAFile,
    /// A file with more than one name.
    Linked,
}

/// What `read-file` answers, as its first line on stdout.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Answer {
    /// Read: the file's size when it was opened. At most `--max` bytes follow the line.
    Size(u64),
    /// Not read. `folder` is the account's temporary folder, so the CLI's copy can say where to
    /// copy the file; `None` when it could not be named.
    Refused { why: Why, folder: Option<String> },
    /// The OS failed, with its error code.
    Missing(u32),
}

impl Answer {
    /// The answer as one JSON line, its keys in the spec's order (`refused` first).
    pub fn line(&self) -> String {
        let line = match self {
            Answer::Size(size) => Line::Size { size: *size },
            Answer::Refused { why, folder } => {
                Line::Refused { refused: *why, folder: folder.as_deref() }
            }
            Answer::Missing(code) => Line::Missing { refused: "missing", code: error_name(*code) },
        };
        // Strings and numbers alone, which always serialize.
        serde_json::to_string(&line).expect("an answer serializes") + "\n"
    }
}

/// [Answer] as JSON: a struct keeps its fields' order, where `serde_json::json!` sorts the keys.
#[derive(Serialize)]
#[serde(untagged)]
enum Line<'a> {
    Size {
        size: u64,
    },
    Refused {
        refused: Why,
        #[serde(skip_serializing_if = "Option::is_none")]
        folder: Option<&'a str>,
    },
    Missing {
        refused: &'static str,
        code: String,
    },
}

/// The name of a Windows error code, as the CLI's copy shows it (`ERROR_SHARING_VIOLATION`); its
/// number for one not named here.
pub fn error_name(code: u32) -> String {
    let name = match code {
        2 => "ERROR_FILE_NOT_FOUND",
        3 => "ERROR_PATH_NOT_FOUND",
        5 => "ERROR_ACCESS_DENIED",
        32 => "ERROR_SHARING_VIOLATION",
        33 => "ERROR_LOCK_VIOLATION",
        123 => "ERROR_INVALID_NAME",
        1920 => "ERROR_CANT_ACCESS_FILE",
        1921 => "ERROR_CANT_RESOLVE_FILENAME",
        _ => return code.to_string(),
    };
    name.to_owned()
}

/// Whether `path` is absolute as Windows reads it: a drive and a separator (`C:\`, `C:/`), or two
/// separators. `C:x` and `\x` lean on the working folder or its drive, so they are not.
pub fn windows_absolute(path: &str) -> bool {
    let path = path.as_bytes();
    let separator = |at: usize| matches!(path.get(at), Some(b'\\' | b'/'));
    let drive = path.first().is_some_and(u8::is_ascii_alphabetic) && path.get(1) == Some(&b':');
    (drive && separator(2)) || (separator(0) && separator(1))
}

/// Whether `path` starts in a device or raw namespace (`\\.\`, `\\?\`, `\??\`, with either
/// separator), where Windows takes the name as given: no file in the folder is named so.
pub fn namespaced(path: &str) -> bool {
    let path = path.replace('/', r"\");
    [r"\\.\", r"\\?\", r"\??\"].iter().any(|prefix| path.starts_with(prefix))
}

/// A whole path in the `\\?\` namespace, where Windows takes each name as given: a path past
/// 260 characters opens, and a device's name in the folder is a plain name. A path already in a
/// device or raw namespace is kept as it is given.
pub fn verbatim(full: &str) -> String {
    if namespaced(full) {
        return full.to_owned();
    }
    match full.strip_prefix(r"\\") {
        Some(share) => format!(r"\\?\UNC\{share}"),
        None => format!(r"\\?\{full}"),
    }
}

/// The temporary folder an environment's `NAME=value` entries name: `TEMP`, else `TMP`, each name
/// in any A-Z case. An entry for a drive's working folder (`=C:=…`) names neither.
pub fn temp_folder<'a>(entries: &[&'a str]) -> Option<&'a str> {
    let value = |name: &str| {
        entries.iter().find_map(|entry| {
            let (key, value) = entry.split_once('=')?;
            key.eq_ignore_ascii_case(name).then_some(value)
        })
    };
    value("TEMP").or_else(|| value("TMP"))
}

/// The `NAME=value` entries of an environment block as `CreateEnvironmentBlock` gives it: each
/// ended by a NUL, through the empty one that ends the block. `None` when any is no valid UTF-16:
/// a name or value read with a unit replaced would be another one, so no folder is named.
pub fn block_entries(block: &[u16]) -> Option<Vec<String>> {
    block
        .split(|&unit| unit == 0)
        .take_while(|entry| !entry.is_empty())
        .map(|entry| String::from_utf16(entry).ok())
        .collect()
}

/// Whether `path` is inside `folder`, both final paths as Windows names them: the folder (its
/// trailing separators dropped) and a separator begin the path, and a name follows. Final paths
/// name things as the disk keeps them, so they are compared as they are: in a folder whose names
/// have case, `temp` beside `Temp` is another folder. A folder with no name holds nothing.
pub fn inside(folder: &str, path: &str) -> bool {
    let folder = folder.trim_end_matches('\\');
    !folder.is_empty()
        && path.len() > folder.len() + 1
        && path.starts_with(folder)
        && path.as_bytes()[folder.len()] == b'\\'
}

/// [inside] for paths as typed, before anything is opened: each of the folder's names begins the
/// path as the folder gives it or in its 8.3 form ([short], the same folder name for name, as
/// `GetShortPathNameW` gives it), then a separator and a name. Only the folder's own names are
/// compared, so nothing on a typed path is looked up before it is opened. Typed names may differ
/// in case from the folder's for A-Z, so those are folded, and nothing else: a wider folding
/// (Unicode's takes the Kelvin sign for `k`, which NTFS keeps apart) would take a folder beside
/// the temporary one for it.
pub fn typed_inside(folder: &str, short: &str, path: &str) -> bool {
    fn names(folder: &str) -> Vec<&str> {
        folder.trim_end_matches('\\').split('\\').collect()
    }
    let long = names(folder);
    let mut short = names(short);
    // A form that is not the folder's name for name adds none.
    if short.len() != long.len() {
        short.clone_from(&long);
    }
    let mut rest = path;
    for (long, short) in long.iter().zip(&short) {
        match rest.split_once('\\') {
            Some((name, after))
                if name.eq_ignore_ascii_case(long) || name.eq_ignore_ascii_case(short) =>
            {
                rest = after
            }
            _ => return false,
        }
    }
    // A folder with no name holds nothing.
    long != [""] && !rest.is_empty()
}

#[cfg(windows)]
pub use windows::run;

#[cfg(windows)]
mod windows {
    use std::io::{Read, Write};
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use std::ptr::{null, null_mut};

    use windows_sys::Win32::Foundation::{
        ERROR_FILENAME_EXCED_RANGE, ERROR_INVALID_NAME, GENERIC_READ, GetLastError, HANDLE,
        INVALID_HANDLE_VALUE,
    };
    use windows_sys::Win32::Security::{TOKEN_DUPLICATE, TOKEN_IMPERSONATE, TOKEN_QUERY};
    use windows_sys::Win32::Storage::FileSystem::{
        CreateFileW, FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_SEQUENTIAL_SCAN, FILE_READ_ATTRIBUTES,
        FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE, FILE_STANDARD_INFO, FILE_TYPE_DISK,
        FileStandardInfo, GetFileInformationByHandleEx, GetFileType, GetFinalPathNameByHandleW,
        GetFullPathNameW, GetShortPathNameW, OPEN_EXISTING, ReOpenFile, SECURITY_IDENTIFICATION,
        SECURITY_SQOS_PRESENT, VOLUME_NAME_DOS,
    };
    use windows_sys::Win32::System::Environment::{
        CreateEnvironmentBlock, DestroyEnvironmentBlock,
    };
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};

    use super::{
        Answer, Why, block_entries, inside, namespaced, temp_folder, typed_inside, verbatim,
        windows_absolute,
    };
    use crate::open_files::{MAX_PATH_UNITS, dos_path};

    /// The account's temporary folder: as its `TEMP` gives it, made whole, and as Windows names it,
    /// each also with its names in their 8.3 form ([short_path]).
    struct Folder {
        typed: String,
        named: String,
        typed_short: String,
        named_short: String,
    }

    impl Folder {
        /// Whether [full], a path made whole, may name a file in the folder: it is in no device or
        /// raw namespace, and it begins with the folder as `TEMP` gives it or as Windows names it,
        /// each name as given or in its 8.3 form ([typed_inside]). A check before the open only, of
        /// the folder's own names, so nothing on a path outside is looked up or opened; the opened
        /// file's own final path decides.
        fn may_hold(&self, full: &str) -> bool {
            !namespaced(full)
                && (typed_inside(&self.typed, &self.typed_short, full)
                    || typed_inside(&self.named, &self.named_short, full))
        }
    }

    /// [path] with each of its names in its 8.3 form where it has one (`GetShortPathNameW`, name
    /// for name), so a pane whose `TEMP` gives that form reads as on a Mac; [path] itself when it
    /// cannot be had. Asked of the account's folder alone, never of a path a command typed.
    fn short_path(path: &str) -> String {
        let long = wide(&verbatim(path));
        let mut short = vec![0u16; MAX_PATH_UNITS + 1];
        let len = unsafe {
            GetShortPathNameW(long.as_ptr(), short.as_mut_ptr(), short.len() as u32)
        } as usize;
        // 0 when it fails; the length it needs when `short` is too small.
        (len > 0 && len < short.len())
            .then(|| dos_path(&short[..len]))
            .flatten()
            .unwrap_or_else(|| path.to_owned())
    }

    /// Write [path]'s answer on stdout: its size and at most [max] of its bytes, or why it is not
    /// read. The exit code: 0 when it is read and written, else 1.
    pub fn run(max: u64, path: &str) -> i32 {
        let (answer, bytes) = match read(max, path) {
            Ok((size, bytes)) => (Answer::Size(size), bytes),
            Err(refused) => (refused, Vec::new()),
        };
        let mut out = std::io::stdout().lock();
        let written = out
            .write_all(answer.line().as_bytes())
            .and_then(|()| out.write_all(&bytes))
            .and_then(|()| out.flush());
        match (answer, written) {
            (Answer::Size(_), Ok(())) => 0,
            _ => 1,
        }
    }

    /// [path]'s size when it was opened and at most [max] of its bytes, read through the handle
    /// whose own final path was judged, opened again for reading; or the answer that refuses it.
    fn read(max: u64, path: &str) -> Result<(u64, Vec<u8>), Answer> {
        let Some(folder) = account_folder() else {
            return Err(Answer::Refused {
                why: Why::Outside,
                folder: None,
            });
        };
        let refused = |why| Answer::Refused {
            why,
            folder: Some(folder.named.clone()),
        };
        // Before anything is opened: a device or raw path, or one typed outside the folder, is
        // never a file in it.
        if namespaced(path) {
            return Err(refused(Why::Outside));
        }
        let full = full_path(path).map_err(Answer::Missing)?;
        if !folder.may_hold(&full) {
            return Err(refused(Why::Outside));
        }
        // A link as the last name is followed, as on a Mac: what was opened is judged next.
        let judged = open(&verbatim(&full)).map_err(Answer::Missing)?;
        let handle = judged.as_raw_handle() as HANDLE;
        // A disk file or folder alone is named: naming a pipe may wait on it.
        if unsafe { GetFileType(handle) } != FILE_TYPE_DISK {
            return Err(refused(Why::NotAFile));
        }
        // Outside first, so nothing more is told of what is outside the folder.
        match final_path(handle).map_err(Answer::Missing)? {
            Some(named) if inside(&folder.named, &named) => {}
            _ => return Err(refused(Why::Outside)),
        }
        let info = standard_info(handle).map_err(Answer::Missing)?;
        if info.Directory != 0 {
            return Err(refused(Why::NotAFile));
        }
        if info.NumberOfLinks != 1 {
            return Err(refused(Why::Linked));
        }
        let size = info.EndOfFile as u64;
        let file = reopen(handle).map_err(Answer::Missing)?;
        // Into memory before anything is written: a read that fails midway answers `missing`,
        // never a short file.
        let mut bytes = Vec::with_capacity(size.min(max) as usize);
        std::fs::File::from(file)
            .take(max)
            .read_to_end(&mut bytes)
            .map_err(|err| Answer::Missing(err.raw_os_error().unwrap_or_default() as u32))?;
        Ok((size, bytes))
    }

    /// The account's own temporary folder: `TEMP` (else `TMP`) as its environment holds it, which
    /// Windows builds from the registry for this process's user (`bInherit` FALSE). Never this
    /// process's environment, which whoever started it chose. `None` when any step fails.
    fn account_folder() -> Option<Folder> {
        let temp = account_temp()?;
        if !windows_absolute(&temp) {
            return None;
        }
        let typed = full_path(&temp).ok()?;
        // Through `\\?\`, so a folder named past 260 characters opens.
        let folder = open(&verbatim(&typed)).ok()?;
        let named = final_path(folder.as_raw_handle() as HANDLE).ok()??;
        let (typed_short, named_short) = (short_path(&typed), short_path(&named));
        Some(Folder {
            typed,
            named,
            typed_short,
            named_short,
        })
    }

    fn account_temp() -> Option<String> {
        let rights = TOKEN_QUERY | TOKEN_DUPLICATE | TOKEN_IMPERSONATE;
        let mut token: HANDLE = null_mut();
        if unsafe { OpenProcessToken(GetCurrentProcess(), rights, &mut token) } == 0 {
            return None;
        }
        let token = unsafe { OwnedHandle::from_raw_handle(token as _) };
        let mut block = null_mut();
        if unsafe { CreateEnvironmentBlock(&mut block, token.as_raw_handle() as HANDLE, 0) } == 0 {
            return None;
        }
        // `NAME=value` strings, each ended by a NUL, and an empty one last: its units through that.
        let units = block.cast::<u16>().cast_const();
        let mut len = 0;
        loop {
            let entry = (len..).take_while(|&i| unsafe { *units.add(i) } != 0).count();
            len += entry + 1;
            if entry == 0 {
                break;
            }
        }
        let entries = block_entries(unsafe { std::slice::from_raw_parts(units, len) });
        unsafe { DestroyEnvironmentBlock(block) };
        let entries = entries?;
        let entries: Vec<&str> = entries.iter().map(String::as_str).collect();
        temp_folder(&entries).map(str::to_owned)
    }

    /// [path] made whole by `GetFullPathNameW`, a string alone: nothing is opened. The error is
    /// Windows' code.
    fn full_path(path: &str) -> Result<String, u32> {
        let name = wide(path);
        let mut full = vec![0u16; MAX_PATH_UNITS + 1];
        let len = unsafe {
            GetFullPathNameW(
                name.as_ptr(),
                full.len() as u32,
                full.as_mut_ptr(),
                null_mut(),
            )
        } as usize;
        match len {
            0 => Err(unsafe { GetLastError() }),
            // Too small: the length it needs.
            len if len >= full.len() => Err(ERROR_FILENAME_EXCED_RANGE),
            len => String::from_utf16(&full[..len]).map_err(|_| ERROR_INVALID_NAME),
        }
    }

    /// Shared for reading, writing and deletion, so no other program waits on a read.
    const SHARE: u32 = FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE;

    /// [path] opened to be judged: for its attributes alone. A folder opens too
    /// (`FILE_FLAG_BACKUP_SEMANTICS`), so it is told apart from a file, and a pipe may identify
    /// this process, never act as it.
    fn open(path: &str) -> Result<OwnedHandle, u32> {
        let name = wide(path);
        let handle = unsafe {
            CreateFileW(
                name.as_ptr(),
                FILE_READ_ATTRIBUTES,
                SHARE,
                null(),
                OPEN_EXISTING,
                FILE_FLAG_BACKUP_SEMANTICS | SECURITY_SQOS_PRESENT | SECURITY_IDENTIFICATION,
                null_mut(),
            )
        };
        owned(handle)
    }

    /// The file [judged] holds, opened again from that handle to read its bytes: the same file,
    /// with no backup semantics, so the account's own right to read it decides.
    fn reopen(judged: HANDLE) -> Result<OwnedHandle, u32> {
        owned(unsafe { ReOpenFile(judged, GENERIC_READ, SHARE, FILE_FLAG_SEQUENTIAL_SCAN) })
    }

    fn owned(handle: HANDLE) -> Result<OwnedHandle, u32> {
        if handle == INVALID_HANDLE_VALUE {
            return Err(unsafe { GetLastError() });
        }
        Ok(unsafe { OwnedHandle::from_raw_handle(handle as _) })
    }

    fn standard_info(handle: HANDLE) -> Result<FILE_STANDARD_INFO, u32> {
        let mut info: FILE_STANDARD_INFO = unsafe { std::mem::zeroed() };
        let told = unsafe {
            GetFileInformationByHandleEx(
                handle,
                FileStandardInfo,
                (&mut info as *mut FILE_STANDARD_INFO).cast(),
                size_of::<FILE_STANDARD_INFO>() as u32,
            )
        };
        if told == 0 {
            return Err(unsafe { GetLastError() });
        }
        Ok(info)
    }

    /// The path Windows names [handle]'s file by, every link and junction on it resolved, as
    /// `dos_path` gives it; `None` when it is no valid UTF-16, so it cannot be judged.
    fn final_path(handle: HANDLE) -> Result<Option<String>, u32> {
        let mut path = vec![0u16; MAX_PATH_UNITS + 1];
        let len = unsafe {
            GetFinalPathNameByHandleW(
                handle,
                path.as_mut_ptr(),
                path.len() as u32,
                VOLUME_NAME_DOS,
            )
        } as usize;
        match len {
            0 => Err(unsafe { GetLastError() }),
            // Too small: the length it needs.
            len if len >= path.len() => Err(ERROR_FILENAME_EXCED_RANGE),
            len => Ok(dos_path(&path[..len])),
        }
    }

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain([0]).collect()
    }

    #[cfg(test)]
    mod tests {
        use super::*;

        /// An account whose `TEMP` is the long form, and a pane whose `TEMP` is the 8.3 form of
        /// the same folder (a runner's user folder has one): the pane's paths may be in it.
        #[test]
        fn a_path_through_the_folders_8_3_form_may_be_in_it() {
            let account = account_folder().expect("the account's folder");
            let short = short_path(&account.named);
            if std::env::var_os("CI").is_some() {
                assert!(short.contains('~'), "{short} has no 8.3 name");
            }
            assert_eq!(account.named_short, short);
            // `TEMP` in the long form: the folder's own 8.3 names alone let the pane's paths in.
            let named = account.named;
            let folder = Folder {
                typed: named.clone(),
                typed_short: named.clone(),
                named_short: short.clone(),
                named,
            };
            assert!(folder.may_hold(&format!(r"{short}\note.md")), "{short}");
            assert!(folder.may_hold(&format!(r"{short}\sub\note.md")), "{short}");
            // Its parent, a folder beside it and the folder itself are not in it.
            let (parent, _) = short.rsplit_once('\\').unwrap();
            assert!(!folder.may_hold(&format!(r"{parent}\note.md")), "{short}");
            assert!(!folder.may_hold(&format!(r"{short}-beside\note.md")), "{short}");
            assert!(!folder.may_hold(&format!(r"{short}\")), "{short}");
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn inside_needs_the_folder_and_a_separator() {
        let typed: fn(&str, &str) -> bool = |folder, path| typed_inside(folder, folder, path);
        for inside in [inside, typed] {
            assert!(inside(r"C:\Temp", r"C:\Temp\a"));
            // GetFullPathNameW keeps a trailing separator TEMP was given with.
            assert!(inside(r"C:\Temp\", r"C:\Temp\a"));
            assert!(inside(r"\\srv\share\T", r"\\srv\share\T\x"));
            assert!(!inside(r"C:\Temp", r"C:\Temp"));
            assert!(!inside(r"C:\Temp", r"C:\Temp\"));
            assert!(!inside(r"C:\Temp", r"C:\Te"));
            assert!(!inside(r"C:\Temp", r"C:\Temp2\note.md"));
            // A folder with no name holds nothing, a share's path included.
            assert!(!inside("", r"\\srv\share\x"));
            assert!(!inside(r"\", r"\\srv\share\x"));
        }
    }

    /// Final paths are the names as the disk keeps them, so they are compared as they are: in a
    /// folder whose names have case, `temp` beside `Temp` is another folder.
    #[test]
    fn inside_compares_final_paths_exactly() {
        assert!(inside(r"C:\Users\ken\Temp", r"C:\Users\ken\Temp\note.md"));
        assert!(!inside(r"C:\Users\ken\Temp", r"C:\Users\ken\temp\note.md"));
        assert!(!inside(r"C:\Users\ken\Temp", r"c:\Users\ken\Temp\note.md"));
        assert!(!inside(r"C:\Users\Đức\Temp", r"C:\Users\đức\Temp\x"));
    }

    #[test]
    fn typed_inside_folds_a_to_z_and_nothing_else() {
        let folder = r"C:\Users\RUNNERADMIN\AppData\Local\Temp";
        let path = r"c:\users\runneradmin\appdata\local\temp\note.md";
        assert!(typed_inside(folder, folder, path));
        // NTFS keeps the Kelvin sign apart from k: a folder named with it is another folder.
        let (folder, path) = (r"C:\Users\ken\Temp", "C:\\Users\\\u{212A}en\\Temp\\note.md");
        assert!(!typed_inside(folder, folder, path));
        let (folder, path) = (r"C:\Users\Đức\Temp", r"C:\Users\đức\Temp\x");
        assert!(!typed_inside(folder, folder, path));
    }

    /// Each of the folder's own names, as the disk keeps it or in its 8.3 form, in any mix: a pane
    /// whose `TEMP` gives the 8.3 form reads as on a Mac. No other name is taken for one of them.
    #[test]
    fn typed_inside_takes_each_of_the_folders_names_in_its_8_3_form() {
        let (long, short) = (r"C:\Program Files\Long Name\Temp", r"C:\PROGRA~1\LONGNA~1\Temp");
        for path in [
            r"C:\Program Files\Long Name\Temp\note.md",
            r"C:\PROGRA~1\LONGNA~1\Temp\note.md",
            r"c:\progra~1\Long Name\temp\sub\note.md",
            r"C:\Program Files\LONGNA~1\Temp\note.md",
        ] {
            assert!(typed_inside(long, short, path), "{path}");
        }
        for path in [
            // One name's 8.3 form in another's place, the parent, a folder beside it, the folder.
            r"C:\LONGNA~1\PROGRA~1\Temp\note.md",
            r"C:\PROGRA~1\LONGNA~1\note.md",
            r"C:\PROGRA~1\LONGNA~1\Temp2\note.md",
            r"C:\PROGRA~1\LONGNA~1\Temp",
            r"C:\PROGRA~1\LONGNA~1\Temp\",
        ] {
            assert!(!typed_inside(long, short, path), "{path}");
        }
        // A form that is not the folder's name for name adds none.
        let other = r"C:\PROGRA~1\Temp";
        assert!(!typed_inside(long, other, r"C:\PROGRA~1\Temp\note.md"));
        assert!(typed_inside(long, other, r"C:\Program Files\Long Name\Temp\note.md"));
    }

    /// The profile's path as Windows keeps it may differ in A-Z case from the names on the disk;
    /// any other difference is another folder.
    #[test]
    fn the_folder_is_named_as_expected_a_to_z_aside() {
        let expected = r"C:\Users\RUNNERADMIN\AppData\Local\Temp";
        for named in [
            expected,
            r"C:\Users\runneradmin\AppData\Local\Temp",
            r"c:\users\runneradmin\appdata\local\temp",
        ] {
            assert!(named_as_expected(expected, named), "{named}");
        }
        for named in [
            r"D:\Users\RUNNERADMIN\AppData\Local\Temp",
            r"C:\Users\RUNNERADMIN\AppData\Local\Temp\2",
            r"C:\Users\RUNNERADMIN\AppData\Local",
            r"C:\Users\RUNNERADMIN\AppData\Local\Temp\",
            r"C:\Users\RUNNER~1\AppData\Local\Temp",
            r"C:\Other\Temp",
        ] {
            assert!(!named_as_expected(expected, named), "{named}");
        }
        // NTFS keeps the Kelvin sign apart from k, and đ from Đ.
        let expected = r"C:\Users\ken\AppData\Local\Temp";
        assert!(!named_as_expected(expected, "C:\\Users\\\u{212A}en\\AppData\\Local\\Temp"));
        assert!(!named_as_expected(r"C:\Users\Đức\Temp", r"C:\Users\đức\Temp"));
    }

    /// A share's folder or a drive's root is never the account's, even named as expected.
    #[test]
    fn a_share_or_a_drives_root_is_no_folder() {
        for path in [
            r"\\srv\share\ken\AppData\Local\Temp",
            r"\\?\C:\Users\ken\AppData\Local\Temp",
        ] {
            assert!(!named_as_expected(path, path), "{path}");
        }
        let expected = r"C:\Users\ken\AppData\Local\Temp";
        assert!(!named_as_expected(expected, r"\\srv\share\ken\AppData\Local\Temp"));
        for root in [r"C:\", "C:", r"C:\\", r"\\srv\share", r"\\srv\share\"] {
            assert!(!named_as_expected(root, root), "{root}");
        }
    }

    #[test]
    fn namespaced_paths_are_device_or_raw() {
        for p in [
            r"\\.\C:\x",
            r"\\?\C:\x",
            r"\??\C:\x",
            "//./C:/x",
            "//?/C:/x",
            r"\/.\C:\x",
            r"\\.\pipe\x",
            r"\\?\UNC\srv\s\x",
        ] {
            assert!(namespaced(p), "{p}")
        }
        for p in [r"C:\x", "C:/x", r"\\srv\share\x"] {
            assert!(!namespaced(p), "{p}")
        }
    }

    #[test]
    fn a_verbatim_path() {
        assert_eq!(verbatim(r"C:\Users\Đức\Temp\x"), r"\\?\C:\Users\Đức\Temp\x");
        assert_eq!(verbatim(r"\\srv\share\T\x"), r"\\?\UNC\srv\share\T\x");
        // A TEMP already in a device or raw namespace is opened as it is given.
        for path in [r"\\?\C:\Temp", r"\\?\UNC\srv\share\T", r"\\.\C:\Temp", r"\??\C:\Temp"] {
            assert_eq!(verbatim(path), path);
        }
    }

    #[test]
    fn an_absolute_windows_path() {
        for p in [r"C:\x", "c:/x", r"\\srv\share\x", "//srv/share/x", r"\\?\C:\x"] {
            assert!(windows_absolute(p), "{p}")
        }
        for p in ["C:x", r"x\y", r"\x", "/x", ""] {
            assert!(!windows_absolute(p), "{p:?}")
        }
    }

    #[test]
    fn the_folder_is_temp_else_tmp() {
        assert_eq!(temp_folder(&[r"TMP=C:\b", r"Temp=C:\a"]), Some(r"C:\a"));
        assert_eq!(temp_folder(&[r"=C:=C:\w", r"tmp=C:\b", r"PATH=C:\p"]), Some(r"C:\b"));
        assert_eq!(temp_folder(&[r"=TEMP=C:\w", r"TEMPDIR=C:\c", r"XTMP=C:\d", "TEMP"]), None);
    }

    #[test]
    fn an_environment_block_is_read_whole_or_not_at_all() {
        let units = |s: &str| s.encode_utf16().collect::<Vec<u16>>();
        assert_eq!(
            block_entries(&units("TEMP=C:\\Users\\Đức\\Temp\0TMP=C:\\b\0\0")),
            Some(vec![r"TEMP=C:\Users\Đức\Temp".to_owned(), r"TMP=C:\b".to_owned()])
        );
        // The empty entry ends it: what follows is not the block's.
        assert_eq!(block_entries(&units("A=1\0\0B=2\0\0")), Some(vec!["A=1".to_owned()]));
        assert_eq!(block_entries(&units("\0\0")), Some(vec![]));
        // A unit that is no UTF-16, in TEMP or in any other entry: no entries at all.
        let temp: Vec<u16> = [units(r"TEMP=C:\"), vec![0xD800], units("\0\0")].concat();
        assert_eq!(block_entries(&temp), None);
        let other: Vec<u16> = [units("X="), vec![0xDC00], units("\0TEMP=C:\\a\0\0")].concat();
        assert_eq!(block_entries(&other), None);
    }

    #[test]
    fn answers_are_one_json_line() {
        assert_eq!(Answer::Size(9).line(), "{\"size\":9}\n");
        assert_eq!(
            Answer::Refused {
                why: Why::Outside,
                folder: Some(r"C:\Users\Đức\AppData\Local\Temp".into())
            }
            .line(),
            "{\"refused\":\"outside\",\"folder\":\"C:\\\\Users\\\\Đức\\\\AppData\\\\Local\\\\Temp\"}\n"
        );
        assert_eq!(
            Answer::Refused { why: Why::Linked, folder: None }.line(),
            "{\"refused\":\"linked\"}\n"
        );
        assert_eq!(
            Answer::Refused { why: Why::NotAFile, folder: None }.line(),
            "{\"refused\":\"not_a_file\"}\n"
        );
        assert_eq!(
            Answer::Missing(2).line(),
            "{\"refused\":\"missing\",\"code\":\"ERROR_FILE_NOT_FOUND\"}\n"
        );
        assert_eq!(Answer::Missing(4390).line(), "{\"refused\":\"missing\",\"code\":\"4390\"}\n");
    }

    #[test]
    fn windows_errors_are_named_and_others_numbered() {
        for (code, name) in [
            (2, "ERROR_FILE_NOT_FOUND"),
            (3, "ERROR_PATH_NOT_FOUND"),
            (5, "ERROR_ACCESS_DENIED"),
            (32, "ERROR_SHARING_VIOLATION"),
            (33, "ERROR_LOCK_VIOLATION"),
            (123, "ERROR_INVALID_NAME"),
            (1920, "ERROR_CANT_ACCESS_FILE"),
            (1921, "ERROR_CANT_RESOLVE_FILENAME"),
            (0, "0"),
            (4390, "4390"),
        ] {
            assert_eq!(error_name(code), name, "{code}");
        }
    }
}
