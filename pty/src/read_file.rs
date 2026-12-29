//! `harness-pty read-file --max <bytes> -- <path>` (Windows): the bytes of one file in the
//! account's temporary folder, for `harness send --file` and `--text-file`
//! (cli/src/messages/command.ts). Those read with no permission question, so they must never read
//! for an agent a file it could not read itself. Node can neither open a file without following
//! links nor name the file a handle holds, so the CLI asks this: it opens the file one name at a
//! time from the folder, following no link or junction, judges the file that handle holds by its
//! own final path, and reads it through that handle opened again for reading
//! (docs/plans/2026-12-09-windows-send-read-design.md).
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
    /// Not inside the account's temporary folder, or the folder could not be named. A pipe or a
    /// device is never in it.
    Outside,
    /// A folder in the account's temporary folder: no regular file.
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
        303 => "ERROR_DELETE_PENDING",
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

/// Whether [named], the final path of the folder opened at [expected], is that folder: the same
/// names, A-Z case aside, since the profile's path as Windows keeps it may differ in case from the
/// names on the disk. So no link on the way led anywhere else. It is also on a drive of this
/// computer (`C:\…`), never a share, and not a drive's root.
pub fn named_as_expected(expected: &str, named: &str) -> bool {
    drive(named).is_some() && named.eq_ignore_ascii_case(expected)
}

/// The drive [path] is on (`C:` of `C:\Windows`): a letter, a colon and a separator, then a name.
/// A share, a device or raw path, and a drive's root are on none.
pub fn drive(path: &str) -> Option<&str> {
    match path.as_bytes() {
        [letter, b':', b'\\', first, ..] if letter.is_ascii_alphabetic() && *first != b'\\' => {
            Some(&path[..2])
        }
        _ => None,
    }
}

/// The root of [path]'s drive in Windows' global names (`\GLOBAL??\C:\` for `C:\Users\ken`): the
/// one path `read-file` opens by name, where no drive letter a session or a process defines for
/// itself is seen. `None` for a path on no drive ([drive]).
pub fn global_root(path: &str) -> Option<String> {
    drive(path).map(|drive| format!(r"\GLOBAL??\{drive}\"))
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

/// [inside] for paths as typed, before anything is opened: the names of [path] below [folder],
/// `None` when it is not in it. Each of the folder's names begins the path as the folder gives it
/// or in its 8.3 form ([short], the same folder name for name), then a separator and a name. Only
/// the folder's own names are compared, so nothing on a typed path is looked up before it is
/// opened. Typed names may differ in case from the folder's for A-Z, so those are folded, and
/// nothing else: a wider folding (Unicode's takes the Kelvin sign for `k`, which NTFS keeps apart)
/// would take a folder beside the temporary one for it.
pub fn typed_inside<'a>(folder: &str, short: &str, path: &'a str) -> Option<&'a str> {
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
            _ => return None,
        }
    }
    // A folder with no name holds nothing.
    (long != [""] && !rest.is_empty()).then_some(rest)
}

#[cfg(windows)]
pub use windows::{run, system_variables};

#[cfg(windows)]
mod windows {
    use std::io::{Read, Write};
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use std::ptr::{null, null_mut};

    use windows_sys::Wdk::Foundation::OBJECT_ATTRIBUTES;
    use windows_sys::Wdk::Storage::FileSystem::{
        FILE_DIRECTORY_FILE, FILE_LINKS_INFORMATION, FILE_OPEN, FILE_OPEN_BY_FILE_ID,
        FILE_OPEN_REPARSE_POINT, FILE_SYNCHRONOUS_IO_NONALERT, FileAlternateNameInformation,
        FileHardLinkInformation, NtCreateFile, NtQueryInformationFile,
    };
    use windows_sys::Win32::Foundation::{
        ERROR_DELETE_PENDING, ERROR_FILE_NOT_FOUND, ERROR_FILENAME_EXCED_RANGE, ERROR_INVALID_NAME,
        ERROR_PATH_NOT_FOUND, GENERIC_READ, GetLastError, HANDLE, INVALID_HANDLE_VALUE,
        RtlNtStatusToDosError, STATUS_BUFFER_OVERFLOW, UNICODE_STRING,
    };
    use windows_sys::Win32::Security::TOKEN_QUERY;
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_ATTRIBUTE_DIRECTORY, FILE_ATTRIBUTE_REPARSE_POINT, FILE_ATTRIBUTE_TAG_INFO,
        FILE_FLAG_OPEN_REPARSE_POINT, FILE_FLAG_SEQUENTIAL_SCAN, FILE_READ_ATTRIBUTES,
        FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE, FILE_STANDARD_INFO,
        FileAttributeTagInfo, FileStandardInfo, GetFileInformationByHandleEx,
        GetFinalPathNameByHandleW, GetFullPathNameW, ReOpenFile, SYNCHRONIZE, VOLUME_NAME_DOS,
        VOLUME_NAME_NT,
    };
    use windows_sys::Win32::System::IO::IO_STATUS_BLOCK;
    use windows_sys::Win32::System::Kernel::OBJ_CASE_INSENSITIVE;
    use windows_sys::Win32::System::LibraryLoader::{
        LOAD_LIBRARY_SEARCH_SYSTEM32, SetDefaultDllDirectories,
    };
    use windows_sys::Win32::System::SystemInformation::GetSystemWindowsDirectoryW;
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};
    use windows_sys::Win32::UI::Shell::GetUserProfileDirectoryW;

    use super::{Answer, Why, drive, global_root, inside, named_as_expected, namespaced, typed_inside};
    use crate::open_files::{MAX_PATH_UNITS, dos_path};

    /// The account's temporary folder: held open, as Windows names it, with its names in their
    /// 8.3 form where they have one, and by the kernel's name ([kernel_path]), which the read
    /// judges by.
    struct Folder {
        handle: OwnedHandle,
        named: String,
        short: String,
        kernel: String,
    }

    impl Folder {
        /// The names of [full], a path made whole, below the folder: it is in no device or raw
        /// namespace, and it begins with the folder, each name as given or in its 8.3 form
        /// ([typed_inside]). A check of the folder's own names before anything is opened, so
        /// nothing on a path outside is looked up.
        fn below<'a>(&self, full: &'a str) -> Option<&'a str> {
            if namespaced(full) {
                return None;
            }
            typed_inside(&self.named, &self.short, full)
        }

        /// The file [below] names, each name opened in the folder the one before it opened
        /// ([open_in]), from this folder on, so every one is on its disk and none is a pipe or a
        /// device. A folder on the way that is a link or junction is refused as `outside`,
        /// wherever it leads, and one that is missing or no folder answers as Windows answers
        /// for it. The last name is judged next ([judge]).
        fn walk(&self, below: &str) -> Result<OwnedHandle, Answer> {
            let mut folders: Vec<&str> = below.split('\\').collect();
            // `split` gives one name at least.
            let name = folders.pop().unwrap_or_default();
            let mut at: Option<OwnedHandle> = None;
            for folder in folders {
                let opened = open_in(at.as_ref().unwrap_or(&self.handle), folder);
                // A folder on the way that is not there leaves no path.
                let opened = opened.map_err(|code| match code {
                    ERROR_FILE_NOT_FOUND => Answer::Missing(ERROR_PATH_NOT_FOUND),
                    code => Answer::Missing(code),
                })?;
                let attributes = attributes(opened.as_raw_handle() as HANDLE);
                let attributes = attributes.map_err(Answer::Missing)?;
                if attributes & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
                    return Err(self.refused(Why::Outside));
                }
                if attributes & FILE_ATTRIBUTE_DIRECTORY == 0 {
                    return Err(Answer::Missing(ERROR_PATH_NOT_FOUND));
                }
                at = Some(opened);
            }
            open_in(at.as_ref().unwrap_or(&self.handle), name).map_err(Answer::Missing)
        }

        /// The refusal for [why], naming the folder.
        fn refused(&self, why: Why) -> Answer {
            Answer::Refused {
                why,
                folder: Some(self.named.clone()),
            }
        }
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
    /// whose own final path was judged, opened again for reading and judged again; or the answer
    /// that refuses it.
    fn read(max: u64, path: &str) -> Result<(u64, Vec<u8>), Answer> {
        // read-file loads libraries from System32 only, before it does anything else.
        if unsafe { SetDefaultDllDirectories(LOAD_LIBRARY_SEARCH_SYSTEM32) } == 0 {
            return Err(Answer::Missing(unsafe { GetLastError() }));
        }
        let Some(folder) = account_folder() else {
            return Err(Answer::Refused {
                why: Why::Outside,
                folder: None,
            });
        };
        // Before anything is opened: a device or raw path, or one typed outside the folder, is
        // never a file in it.
        if namespaced(path) {
            return Err(folder.refused(Why::Outside));
        }
        let full = full_path(path).map_err(Answer::Missing)?;
        let Some(below) = folder.below(&full) else {
            return Err(folder.refused(Why::Outside));
        };
        // No link or junction below the account's folder is followed, as the last name or on the
        // way, wherever it leads: one is refused as `outside`. One at or above the profile folder
        // is an administrator's to make, and is followed ([account_folder]).
        let judged = folder.walk(below)?;
        let handle = judged.as_raw_handle() as HANDLE;
        judge(&folder, handle)?;
        let file = reopen(handle).map_err(Answer::Missing)?;
        // Again on the handle the bytes are read through, which keeps every name of the file in
        // place: a name the first judgement saw may have gone since.
        let size = judge(&folder, file.as_raw_handle() as HANDLE)?;
        // Into memory before anything is written: a read that fails midway answers `missing`,
        // never a short file.
        let mut bytes = Vec::with_capacity(size.min(max) as usize);
        std::fs::File::from(file)
            .take(max)
            .read_to_end(&mut bytes)
            .map_err(|err| Answer::Missing(err.raw_os_error().unwrap_or_default() as u32))?;
        Ok((size, bytes))
    }

    /// The account's own temporary folder: its profile folder as Windows keeps it for this
    /// process's user (`GetUserProfileDirectoryW`), and `AppData\Local\Temp`. Nothing the account
    /// can set chooses it: not this process's environment, which whoever started it chose
    /// ([own_system_variables]), nor the account's registry `TEMP`, nor a drive letter of its own
    /// ([global_root]). Opened one name at a time from the root of the profile's drive: a link or
    /// junction on the profile folder's own path is followed, as it is an administrator's to
    /// make, and none below it is. Taken only where Windows names the folder opened by the path
    /// expected ([named_as_expected]). `None` when any step fails.
    fn account_folder() -> Option<Folder> {
        if !own_system_variables() {
            return None;
        }
        let profile = profile_folder()?;
        let expected = format!(r"{profile}\AppData\Local\Temp");
        let mut at = nt_open(None, &global_root(&profile)?, 0).ok()?;
        let (_, names) = profile.split_once('\\')?;
        let mut short = Vec::new();
        for name in names.split('\\') {
            at = nt_open(Some(&at), name, 0).ok()?;
            short.push(short_name(&at));
        }
        for name in ["AppData", "Local", "Temp"] {
            at = open_in(&at, name).ok()?;
            let attributes = attributes(at.as_raw_handle() as HANDLE).ok()?;
            if attributes & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
                return None;
            }
            short.push(short_name(&at));
        }
        let named = final_path(at.as_raw_handle() as HANDLE).ok()??;
        if !named_as_expected(&expected, &named) {
            return None;
        }
        let kernel = kernel_path(at.as_raw_handle() as HANDLE).ok()??;
        // Named as expected: its drive, then one name for each opened.
        let mut long = named.split('\\');
        let drive = long.next()?.to_owned();
        let names = long.zip(short).map(|(long, short)| short.unwrap_or_else(|| long.to_owned()));
        let short = std::iter::once(drive).chain(names).collect::<Vec<_>>().join(r"\");
        Some(Folder {
            handle: at,
            named,
            short,
            kernel,
        })
    }

    /// `SystemRoot`, `windir` and `SystemDrive` as Windows keeps them for the computer
    /// (`GetSystemWindowsDirectoryW` and its [drive]), whatever this process was given.
    /// harness.exe and harness-launch.exe give node these in place of every copy of those names
    /// in their own environment, so node gets the computer's own Windows folder, never the
    /// command's. `None` when the Windows folder cannot be had or is on no drive.
    pub fn system_variables() -> Option<[(&'static str, String); 3]> {
        let mut windows = vec![0u16; MAX_PATH_UNITS + 1];
        let len = unsafe {
            GetSystemWindowsDirectoryW(windows.as_mut_ptr(), windows.len() as u32)
        } as usize;
        // 0 when it fails; the length it needs when `windows` is too small.
        if len == 0 || len >= windows.len() {
            return None;
        }
        let windows = String::from_utf16(&windows[..len]).ok()?;
        let drive = drive(&windows)?.to_owned();
        Some([
            ("SystemRoot", windows.clone()),
            ("windir", windows),
            ("SystemDrive", drive),
        ])
    }

    /// [system_variables] set for `read-file` itself, before the profile is named: the profile's
    /// path in the registry may hold `%SystemDrive%`, which `GetUserProfileDirectoryW` expands
    /// from this process's environment, and whoever started `read-file` chose that. False when
    /// they cannot be had.
    fn own_system_variables() -> bool {
        let Some(variables) = system_variables() else {
            return false;
        };
        for (name, value) in variables {
            // SAFETY: on Windows the environment may change while another thread reads it
            // (`std::env::set_var`); `read-file` starts none.
            unsafe { std::env::set_var(name, value) };
        }
        true
    }

    fn profile_folder() -> Option<String> {
        let mut token: HANDLE = null_mut();
        if unsafe { OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) } == 0 {
            return None;
        }
        let token = unsafe { OwnedHandle::from_raw_handle(token as _) };
        let mut profile = vec![0u16; MAX_PATH_UNITS + 1];
        let mut len = profile.len() as u32;
        let handle = token.as_raw_handle() as HANDLE;
        if unsafe { GetUserProfileDirectoryW(handle, profile.as_mut_ptr(), &mut len) } == 0 {
            return None;
        }
        // Ended by a NUL: what it sets `len` to on success is not documented.
        let end = profile.iter().position(|&unit| unit == 0)?;
        String::from_utf16(&profile[..end]).ok()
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

    /// [handle]'s file judged, the size it has when it passes. In this order, so nothing more is
    /// told of what is outside the folder: it is no link or junction, and its final path is
    /// inside the folder, else `outside`; it is no folder, else `not_a_file`; it has one name,
    /// else `linked`; the file's own list of its names, which no link on a path can change, holds
    /// exactly that one, in the folder; and it is not being deleted. Paths are the kernel's
    /// ([kernel_path]), the folder's taken from its own handle.
    fn judge(folder: &Folder, handle: HANDLE) -> Result<u64, Answer> {
        if attributes(handle).map_err(Answer::Missing)? & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err(folder.refused(Why::Outside));
        }
        match kernel_path(handle).map_err(Answer::Missing)? {
            Some(path) if inside(&folder.kernel, &path) => {}
            _ => return Err(folder.refused(Why::Outside)),
        }
        let info = standard_info(handle).map_err(Answer::Missing)?;
        if info.Directory != 0 {
            return Err(folder.refused(Why::NotAFile));
        }
        if info.NumberOfLinks != 1 {
            return Err(folder.refused(Why::Linked));
        }
        let Some(parent) = only_name_parent(handle).map_err(Answer::Missing)? else {
            return Err(folder.refused(Why::Linked));
        };
        // A name is in the folder when the folder holding it is the folder or inside it.
        match folder_by_id(handle, parent).map_err(Answer::Missing)? {
            Some(holder) if holder == folder.kernel || inside(&folder.kernel, &holder) => {}
            _ => return Err(folder.refused(Why::Outside)),
        }
        if info.DeletePending != 0 {
            return Err(Answer::Missing(ERROR_DELETE_PENDING));
        }
        Ok(info.EndOfFile as u64)
    }

    /// The id of the folder holding the one name [handle]'s file has, as the file lists its names
    /// (`FileHardLinkInformation`); `None` when it lists more or fewer.
    fn only_name_parent(handle: HANDLE) -> Result<Option<i64>, u32> {
        // 4 KiB, aligned for the list: room for an entry with the longest name a folder holds.
        let mut list = [0u64; 512];
        let mut status: IO_STATUS_BLOCK = unsafe { std::mem::zeroed() };
        let asked = unsafe {
            NtQueryInformationFile(
                handle,
                &mut status,
                list.as_mut_ptr().cast(),
                size_of_val(&list) as u32,
                FileHardLinkInformation,
            )
        };
        // More entries than the room holds: more names than one.
        if asked == STATUS_BUFFER_OVERFLOW {
            return Ok(None);
        }
        if asked < 0 {
            return Err(unsafe { RtlNtStatusToDosError(asked) });
        }
        let links = unsafe { &*list.as_ptr().cast::<FILE_LINKS_INFORMATION>() };
        Ok((links.EntriesReturned == 1).then_some(links.Entry.ParentFileId))
    }

    /// The kernel's path of the folder [id] names on [volume]'s drive, opened by that id alone and
    /// only if it is a folder ([nt_create]), relative to a handle on that drive as Windows opens
    /// by id.
    fn folder_by_id(volume: HANDLE, id: i64) -> Result<Option<String>, u32> {
        // The name is the id's eight bytes, as they are in memory.
        let name: Vec<u16> = id
            .to_ne_bytes()
            .chunks(2)
            .map(|pair| u16::from_ne_bytes([pair[0], pair[1]]))
            .collect();
        let opened = nt_create(volume, &name, FILE_OPEN_BY_FILE_ID | FILE_DIRECTORY_FILE)?;
        kernel_path(opened.as_raw_handle() as HANDLE)
    }

    /// Shared for reading, writing and deletion: a handle opened only to be judged keeps no other
    /// program from anything.
    const SHARE: u32 = FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE;

    /// [name], one name, opened in [folder] ([nt_open]) and not followed if it is a link or
    /// junction: what opens is the link itself, so what it leads to is never reached.
    fn open_in(folder: &OwnedHandle, name: &str) -> Result<OwnedHandle, u32> {
        nt_open(Some(folder), name, FILE_OPEN_REPARSE_POINT)
    }

    /// [name] opened to be judged ([nt_create]): one name in [folder], or with no folder the one
    /// path opened by name, the root of the profile's drive ([global_root]).
    fn nt_open(folder: Option<&OwnedHandle>, name: &str, options: u32) -> Result<OwnedHandle, u32> {
        // One name alone: with a separator in it, Windows would open the names before it too.
        if folder.is_some() && (name.contains('\\') || matches!(name, "" | "." | "..")) {
            return Err(ERROR_INVALID_NAME);
        }
        let root = folder.map_or(null_mut(), |folder| folder.as_raw_handle() as HANDLE);
        let units: Vec<u16> = name.encode_utf16().collect();
        nt_create(root, &units, options)
    }

    /// [name] opened relative to [root], for its attributes alone; [options] are
    /// `NtCreateFile`'s. A folder opens as a file does, and only with the account's own rights:
    /// with no backup intent, no right of the caller's opens what the account may not.
    fn nt_create(root: HANDLE, name: &[u16], options: u32) -> Result<OwnedHandle, u32> {
        let bytes = u16::try_from(size_of_val(name)).map_err(|_| ERROR_FILENAME_EXCED_RANGE)?;
        let name = UNICODE_STRING {
            Length: bytes,
            MaximumLength: bytes,
            Buffer: name.as_ptr().cast_mut(),
        };
        let object = OBJECT_ATTRIBUTES {
            Length: size_of::<OBJECT_ATTRIBUTES>() as u32,
            RootDirectory: root,
            ObjectName: &name,
            // As Windows' own opens by path compare names.
            Attributes: OBJ_CASE_INSENSITIVE as u32,
            SecurityDescriptor: null(),
            SecurityQualityOfService: null(),
        };
        let mut handle: HANDLE = null_mut();
        let mut status: IO_STATUS_BLOCK = unsafe { std::mem::zeroed() };
        let opened = unsafe {
            NtCreateFile(
                &mut handle,
                FILE_READ_ATTRIBUTES | SYNCHRONIZE,
                &object,
                &mut status,
                null(),
                0,
                SHARE,
                FILE_OPEN,
                FILE_SYNCHRONOUS_IO_NONALERT | options,
                null(),
                0,
            )
        };
        if opened < 0 {
            return Err(unsafe { RtlNtStatusToDosError(opened) });
        }
        Ok(unsafe { OwnedHandle::from_raw_handle(handle as _) })
    }

    /// The file [judged] holds, opened again from that handle to read its bytes: the same file,
    /// not followed if it has become a link since, and with no backup semantics, so the account's
    /// own right to read it decides. It shares no deletion, so while it is held no name of the
    /// file can be removed or renamed and the name it is judged by stays its own. So a file
    /// another program holds open with the right to delete it answers `missing`
    /// (`ERROR_SHARING_VIOLATION`) until that program lets it go.
    fn reopen(judged: HANDLE) -> Result<OwnedHandle, u32> {
        let share = FILE_SHARE_READ | FILE_SHARE_WRITE;
        let flags = FILE_FLAG_SEQUENTIAL_SCAN | FILE_FLAG_OPEN_REPARSE_POINT;
        owned(unsafe { ReOpenFile(judged, GENERIC_READ, share, flags) })
    }

    fn owned(handle: HANDLE) -> Result<OwnedHandle, u32> {
        if handle == INVALID_HANDLE_VALUE {
            return Err(unsafe { GetLastError() });
        }
        Ok(unsafe { OwnedHandle::from_raw_handle(handle as _) })
    }

    /// [handle]'s attributes (`FILE_ATTRIBUTE_*`).
    fn attributes(handle: HANDLE) -> Result<u32, u32> {
        let mut info: FILE_ATTRIBUTE_TAG_INFO = unsafe { std::mem::zeroed() };
        let told = unsafe {
            GetFileInformationByHandleEx(
                handle,
                FileAttributeTagInfo,
                (&mut info as *mut FILE_ATTRIBUTE_TAG_INFO).cast(),
                size_of::<FILE_ATTRIBUTE_TAG_INFO>() as u32,
            )
        };
        if told == 0 {
            return Err(unsafe { GetLastError() });
        }
        Ok(info.FileAttributes)
    }

    /// The 8.3 name [handle]'s file was opened by, asked of the handle
    /// (`FileAlternateNameInformation`), so no name is looked up; `None` when it has none.
    fn short_name(handle: &OwnedHandle) -> Option<String> {
        // Aligned for the length that begins it; an 8.3 name is 12 units at most.
        let mut info = [0u32; 16];
        let mut status: IO_STATUS_BLOCK = unsafe { std::mem::zeroed() };
        let asked = unsafe {
            NtQueryInformationFile(
                handle.as_raw_handle() as HANDLE,
                &mut status,
                info.as_mut_ptr().cast(),
                size_of_val(&info) as u32,
                FileAlternateNameInformation,
            )
        };
        if asked < 0 {
            return None;
        }
        // The name's length in bytes, then the name.
        let (len, name) = info.split_first()?;
        let units = *len as usize / 2;
        if units > size_of_val(name) / 2 {
            return None;
        }
        let name = unsafe { std::slice::from_raw_parts(name.as_ptr().cast::<u16>(), units) };
        String::from_utf16(name).ok().filter(|name| !name.is_empty())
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

    /// The path people know [handle]'s file by, on its drive, every link and junction on it
    /// resolved, as `dos_path` gives it; `None` when it is no valid UTF-16.
    fn final_path(handle: HANDLE) -> Result<Option<String>, u32> {
        Ok(dos_path(&final_units(handle, VOLUME_NAME_DOS)?))
    }

    /// The path the kernel names [handle]'s file by, on its volume's device
    /// (`\Device\HarddiskVolume3\Users\…`), every link and junction on it resolved: a name
    /// that does not depend on how this sign-in session names drives. `None` when it is no valid
    /// UTF-16, so it cannot be judged.
    fn kernel_path(handle: HANDLE) -> Result<Option<String>, u32> {
        Ok(String::from_utf16(&final_units(handle, VOLUME_NAME_NT)?).ok())
    }

    /// `GetFinalPathNameByHandleW` of [handle], its volume named as [volume] asks.
    fn final_units(handle: HANDLE, volume: u32) -> Result<Vec<u16>, u32> {
        let mut path = vec![0u16; MAX_PATH_UNITS + 1];
        let len = unsafe {
            GetFinalPathNameByHandleW(handle, path.as_mut_ptr(), path.len() as u32, volume)
        } as usize;
        match len {
            0 => Err(unsafe { GetLastError() }),
            // Too small: the length it needs.
            len if len >= path.len() => Err(ERROR_FILENAME_EXCED_RANGE),
            len => {
                path.truncate(len);
                Ok(path)
            }
        }
    }

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain([0]).collect()
    }

    #[cfg(test)]
    mod tests {
        use windows_sys::Win32::Storage::FileSystem::GetShortPathNameW;
        use windows_sys::Win32::System::Environment::ExpandEnvironmentStringsW;

        use super::*;

        /// [path] with each of its names in its 8.3 form, as Windows looks them up by name
        /// (`GetShortPathNameW`).
        fn looked_up_short(path: &str) -> String {
            let long = wide(&format!(r"\\?\{path}"));
            let mut short = vec![0u16; MAX_PATH_UNITS + 1];
            let len = unsafe {
                GetShortPathNameW(long.as_ptr(), short.as_mut_ptr(), short.len() as u32)
            } as usize;
            assert!(len > 0 && len < short.len(), "{}", std::io::Error::last_os_error());
            dos_path(&short[..len]).expect("a path")
        }

        /// [text] with each `%NAME%` expanded from this process's environment, as
        /// `GetUserProfileDirectoryW` expands the profile's path (`ExpandEnvironmentStringsW`).
        fn expanded(text: &str) -> String {
            let text = wide(text);
            let mut out = vec![0u16; MAX_PATH_UNITS + 1];
            let len = unsafe {
                ExpandEnvironmentStringsW(text.as_ptr(), out.as_mut_ptr(), out.len() as u32)
            } as usize;
            assert!(len > 0 && len <= out.len(), "{}", std::io::Error::last_os_error());
            // The length counts the NUL that ends it.
            String::from_utf16(&out[..len - 1]).unwrap()
        }

        /// Whatever `SystemDrive` this process was given, once [own_system_variables] has run
        /// `%SystemDrive%` expands to the drive of the computer's Windows folder, and
        /// `%SystemRoot%` and `%windir%` to that folder. Checked in a process of its own, started
        /// with another `SystemDrive` to run this test alone: the other tests here set those
        /// variables in theirs.
        #[test]
        fn system_drive_expands_to_the_windows_folders_drive() {
            // The file the process of its own writes once every check has held, in a folder whose
            // path is the `SystemDrive` it is given.
            const DONE: &str = "HARNESS_PTY_TEST_EXPANDED";
            let Some(done) = std::env::var_os(DONE) else {
                let elsewhere = tempfile::tempdir().unwrap();
                let done = elsewhere.path().join("done");
                // The test's name as the test binary takes it: its path below the crate.
                let (_, module) = module_path!().split_once("::").unwrap();
                let name = format!("{module}::system_drive_expands_to_the_windows_folders_drive");
                let out = std::process::Command::new(std::env::current_exe().unwrap())
                    .args(["--exact", &name])
                    .env("SystemDrive", elsewhere.path())
                    .env(DONE, &done)
                    .output()
                    .unwrap();
                let said =
                    String::from_utf8_lossy(&out.stdout) + String::from_utf8_lossy(&out.stderr);
                assert!(out.status.success(), "{said}");
                assert!(done.exists(), "the test did not run in a process of its own: {said}");
                return;
            };
            let done = std::path::PathBuf::from(done);
            let elsewhere = done.parent().unwrap().to_str().unwrap();
            assert_eq!(expanded("%SystemDrive%"), elsewhere);
            assert!(own_system_variables());
            let mut windows = vec![0u16; MAX_PATH_UNITS + 1];
            let len = unsafe {
                GetSystemWindowsDirectoryW(windows.as_mut_ptr(), windows.len() as u32)
            } as usize;
            assert!(len > 0 && len < windows.len(), "{}", std::io::Error::last_os_error());
            let windows = String::from_utf16(&windows[..len]).unwrap();
            assert_eq!(expanded("%SystemDrive%"), windows[..2]);
            assert_eq!(expanded("%SystemRoot%"), windows);
            assert_eq!(expanded("%windir%"), windows);
            std::fs::write(&done, b"").unwrap();
        }

        /// The folder's 8.3 form, asked of the handles it was opened through, is the one Windows
        /// looks up by name. A runner's user folder has an 8.3 name, so under `CI` it is seen to
        /// differ from the long form. A pane whose `TEMP` gives it reads as on a Mac.
        #[test]
        fn a_path_through_the_folders_8_3_form_may_be_in_it() {
            let folder = account_folder().expect("the account's folder");
            let short = looked_up_short(&folder.named);
            if std::env::var_os("CI").is_some() {
                assert!(short.contains('~'), "{short} has no 8.3 name");
            }
            assert_eq!(folder.short, short);
            assert_eq!(folder.below(&format!(r"{short}\note.md")), Some("note.md"));
            assert_eq!(folder.below(&format!(r"{short}\sub\note.md")), Some(r"sub\note.md"));
            // Its parent, a folder beside it and the folder itself are not in it.
            let (parent, _) = short.rsplit_once('\\').unwrap();
            assert_eq!(folder.below(&format!(r"{parent}\note.md")), None);
            assert_eq!(folder.below(&format!(r"{short}-beside\note.md")), None);
            assert_eq!(folder.below(&format!(r"{short}\")), None);
        }

        /// The folder's kernel name is the one people know with its drive's volume in place of the
        /// drive: the read judges by it.
        #[test]
        fn the_folders_kernel_name_is_its_name_on_its_volume() {
            let folder = account_folder().expect("the account's folder");
            let (_, below) = folder.named.split_once('\\').unwrap();
            assert!(folder.kernel.starts_with(r"\Device\"), "{}", folder.kernel);
            let names = format!(r"\{below}");
            assert!(folder.kernel.ends_with(&names), "{} {names}", folder.kernel);
        }

        /// A file with one name in the folder and one beside it, opened by the one in the folder:
        /// with both names it is `linked`; once the one in the folder is gone, its only name is
        /// outside, and the handle opened by the name that went is refused too.
        #[test]
        fn a_file_whose_name_in_the_folder_went_is_refused() {
            let folder = account_folder().expect("the account's folder");
            let dir = tempfile::Builder::new()
                .prefix("read-file-")
                .tempdir_in(&folder.named)
                .unwrap();
            // Beside the folder, on its drive: a file's names are all on one drive.
            let (parent, _) = folder.named.rsplit_once('\\').unwrap();
            let beside = tempfile::Builder::new()
                .prefix("read-file-")
                .tempdir_in(parent)
                .unwrap();
            let there = beside.path().join("note.md");
            std::fs::write(&there, b"outside bytes").unwrap();
            let here = dir.path().join("note.md");
            std::fs::hard_link(&there, &here).unwrap();
            let below = folder.below(here.to_str().unwrap()).unwrap();
            let opened = folder.walk(below).unwrap();
            let handle = opened.as_raw_handle() as HANDLE;
            let linked = Answer::Refused {
                why: Why::Linked,
                folder: Some(folder.named.clone()),
            };
            assert_eq!(judge(&folder, handle), Err(linked));
            std::fs::remove_file(&here).unwrap();
            let judged = judge(&folder, handle);
            assert!(
                matches!(
                    judged,
                    Err(Answer::Refused { why: Why::Outside, .. } | Answer::Missing(_))
                ),
                "{judged:?}"
            );
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn inside_needs_the_folder_and_a_separator() {
        let typed: fn(&str, &str) -> bool =
            |folder, path| typed_inside(folder, folder, path).is_some();
        for inside in [inside, typed] {
            assert!(inside(r"C:\Temp", r"C:\Temp\a"));
            // A folder given with a trailing separator is the same folder.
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
        assert!(typed_inside(folder, folder, path).is_some());
        // NTFS keeps the Kelvin sign apart from k: a folder named with it is another folder.
        let (folder, path) = (r"C:\Users\ken\Temp", "C:\\Users\\\u{212A}en\\Temp\\note.md");
        assert!(typed_inside(folder, folder, path).is_none());
        let (folder, path) = (r"C:\Users\Đức\Temp", r"C:\Users\đức\Temp\x");
        assert!(typed_inside(folder, folder, path).is_none());
    }

    /// Each of the folder's own names, as the disk keeps it or in its 8.3 form, in any mix: a pane
    /// whose `TEMP` gives the 8.3 form reads as on a Mac. No other name is taken for one of them.
    /// The names below the folder are what is opened in it.
    #[test]
    fn typed_inside_takes_each_of_the_folders_names_in_its_8_3_form() {
        let (long, short) = (r"C:\Program Files\Long Name\Temp", r"C:\PROGRA~1\LONGNA~1\Temp");
        for (path, below) in [
            (r"C:\Program Files\Long Name\Temp\note.md", "note.md"),
            (r"C:\PROGRA~1\LONGNA~1\Temp\note.md", "note.md"),
            (r"c:\progra~1\Long Name\temp\sub\note.md", r"sub\note.md"),
            (r"C:\Program Files\LONGNA~1\Temp\note.md", "note.md"),
        ] {
            assert_eq!(typed_inside(long, short, path), Some(below), "{path}");
        }
        for path in [
            // One name's 8.3 form in another's place, the parent, a folder beside it, the folder.
            r"C:\LONGNA~1\PROGRA~1\Temp\note.md",
            r"C:\PROGRA~1\LONGNA~1\note.md",
            r"C:\PROGRA~1\LONGNA~1\Temp2\note.md",
            r"C:\PROGRA~1\LONGNA~1\Temp",
            r"C:\PROGRA~1\LONGNA~1\Temp\",
        ] {
            assert!(typed_inside(long, short, path).is_none(), "{path}");
        }
        // A form that is not the folder's name for name adds none.
        let other = r"C:\PROGRA~1\Temp";
        assert!(typed_inside(long, other, r"C:\PROGRA~1\Temp\note.md").is_none());
        let typed = r"C:\Program Files\Long Name\Temp\note.md";
        assert_eq!(typed_inside(long, other, typed), Some("note.md"));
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

    /// `read-file`'s `SystemDrive` is the drive of the computer's Windows folder, as Windows itself
    /// sets it. A folder on no drive has none, and then `read-file` names no folder.
    #[test]
    fn a_drive_is_a_letter_and_a_colon_before_a_name() {
        assert_eq!(drive(r"C:\Windows"), Some("C:"));
        assert_eq!(drive(r"d:\WINNT"), Some("d:"));
        for path in [
            r"\\srv\share\Windows",
            r"\\?\C:\Windows",
            r"\??\C:\Windows",
            r"C:\",
            r"C:\\Windows",
            "C:Windows",
            "C:",
            r"1:\Windows",
            "",
        ] {
            assert_eq!(drive(path), None, "{path:?}");
        }
    }

    /// The one path `read-file` opens by name is the root of the profile's drive in Windows' global
    /// names, which no drive letter of a session's or a process's own can change.
    #[test]
    fn the_one_path_opened_by_name_is_the_drives_root_in_global_names() {
        assert_eq!(global_root(r"C:\Users\ken").as_deref(), Some(r"\GLOBAL??\C:\"));
        assert_eq!(global_root(r"d:\Users\Đức").as_deref(), Some(r"\GLOBAL??\d:\"));
        for path in [
            r"\\srv\share\ken",
            r"\\?\C:\Users\ken",
            r"\??\C:\Users\ken",
            r"C:\",
            "C:",
        ] {
            assert_eq!(global_root(path), None, "{path:?}");
        }
    }

    /// The code of this file, without its tests or comments: each `#[cfg(test)] mod tests` is
    /// left out up to the brace that closes it, at its own indent.
    fn code() -> String {
        let mut code = String::new();
        let mut lines = include_str!("read_file.rs").lines().peekable();
        while let Some(line) = lines.next() {
            let test_module = line.trim() == "#[cfg(test)]"
                && lines.peek().is_some_and(|next| next.trim() == "mod tests {");
            if test_module {
                let indent = &line[..line.len() - line.trim_start().len()];
                let close = format!("{indent}}}");
                lines.by_ref().find(|line| *line == close).expect("a test module ends");
                continue;
            }
            code.push_str(line.split("//").next().unwrap());
            code.push('\n');
        }
        code
    }

    /// Each path [code] calls, as written before its `(`: `GetLastError`, `std::fs::File::from`.
    fn calls(code: &str) -> Vec<&str> {
        let word = |c: char| c.is_alphanumeric() || c == '_' || c == ':';
        code.match_indices('(')
            .map(|(at, _)| {
                let before = code[..at].trim_end();
                let start = before
                    .char_indices()
                    .rev()
                    .find(|&(_, c)| !word(c))
                    .map_or(0, |(at, c)| at + c.len_utf8());
                &before[start..]
            })
            .filter(|path| !path.is_empty())
            .collect()
    }

    /// Every Windows function the read calls, and every call it makes of std's file system, is
    /// on a list here with why it is there: anything else fails, and so does a name listed that
    /// is no longer called. No import is renamed. Of the environment it sets its own system
    /// variables alone and reads none; it starts no process, opens no connection, loads no library
    /// itself, and reaches the crate only by `crate::`. Of its opens by name, one is the drive's
    /// root in global names ([global_root]) and every other is one name in a folder it holds open;
    /// it opens again only from a handle or a folder's id it holds, and no open asks for backup
    /// intent. Its tests may call what they like, to check it.
    #[test]
    fn the_read_calls_only_what_its_lists_allow() {
        let windows = [
            ("SetDefaultDllDirectories", "first: libraries from System32 only"),
            ("GetSystemWindowsDirectoryW", "the computer's own Windows folder and its drive"),
            ("GetCurrentProcess", "this process, whose token names the profile"),
            ("OpenProcessToken", "that token"),
            ("GetUserProfileDirectoryW", "the profile folder Windows keeps for the token"),
            ("GetFullPathNameW", "the typed path made whole, a string alone: nothing is opened"),
            ("NtCreateFile", "the drive's root, one name in a folder held open, a folder by id"),
            ("NtQueryInformationFile", "a handle's 8.3 name, and its file's list of its names"),
            ("GetFileInformationByHandleEx", "a handle's attributes, size, names and deletion"),
            ("GetFinalPathNameByHandleW", "the path of a handle's file"),
            ("ReOpenFile", "the judged file opened again from its handle, to be read"),
            ("GetLastError", "a failed call's code, for the answer"),
            ("RtlNtStatusToDosError", "a failed open's or query's code, for the answer"),
        ];
        let file_system = [("fs::File::from", "the handle opened again, read as a file")];
        // Path's own calls of the file system, which none of the read's may be.
        let path_calls = [
            "exists",
            "try_exists",
            "is_file",
            "is_dir",
            "is_symlink",
            "metadata",
            "symlink_metadata",
            "canonicalize",
            "read_dir",
            "read_link",
        ];
        // The crate's: a path given as a string, and a length.
        let from_crate = ["crate", "open_files", "dos_path", "MAX_PATH_UNITS"];
        let code = code();
        let called = calls(&code);
        let name = |path: &str| path.rsplit("::").next().unwrap().to_owned();
        for path in &called {
            let name = name(path);
            // Rust's own, and the answers' (`Answer::Size`, `Answer::Missing`).
            let rust = matches!(name.as_str(), "Some" | "Ok" | "Err" | "Size" | "Missing");
            if name.starts_with(|c: char| c.is_ascii_uppercase()) && !rust {
                let listed = windows.iter().any(|(listed, _)| *listed == name);
                assert!(listed, "{path} is no Windows function on the list");
            }
            if path.split("::").any(|part| part == "fs") || path_calls.contains(&name.as_str()) {
                let listed = file_system.iter().any(|(listed, _)| path.ends_with(listed));
                assert!(listed, "{path} is no file system call on the list");
            }
        }
        for (listed, _) in windows {
            assert!(called.iter().any(|path| name(path) == listed), "{listed} is not called");
        }
        let words: Vec<&str> =
            code.split(|c: char| !(c.is_alphanumeric() || c == '_')).collect();
        // `fs` names nothing else, under no other name; no path is made to be looked up.
        let fs = called.iter().filter(|path| path.ends_with(file_system[0].0)).count();
        assert_eq!(words.iter().filter(|word| **word == "fs").count(), fs);
        for word in ["Path", "PathBuf", "OpenOptions"] {
            assert!(!words.contains(&word), "{word}");
        }
        for word in ["FILE_FLAG_BACKUP_SEMANTICS", "FILE_OPEN_FOR_BACKUP_INTENT"] {
            assert!(!words.contains(&word), "{word}");
        }
        // Each name above is the one it calls.
        for statement in code.split(';') {
            let words: Vec<&str> =
                statement.split(|c: char| !(c.is_alphanumeric() || c == '_')).collect();
            if let Some(at) = words.iter().position(|word| *word == "use") {
                assert!(!words[at..].contains(&"as"), "an import renamed: {statement}");
            }
        }
        let env: Vec<&str> = called
            .iter()
            .copied()
            .filter(|path| path.split("::").any(|part| part == "env"))
            .collect();
        assert_eq!(env, ["std::env::set_var"], "the environment: its own system variables alone");
        assert_eq!(words.iter().filter(|word| **word == "env").count(), env.len());
        // No process, connection or library of its own, by any of these names in any case.
        for word in &words {
            let word = word.to_ascii_lowercase();
            let names = ["process", "command", "net", "tcpstream", "udpsocket"];
            assert!(!names.contains(&word.as_str()) && !word.contains("loadlibrary"), "{word}");
        }
        for (at, _) in code.match_indices("crate::") {
            let used = &code[at..];
            let used = &used[..used.find([';', '(']).unwrap_or(used.len())];
            for word in used.split(|c: char| !(c.is_alphanumeric() || c == '_')) {
                assert!(word.is_empty() || from_crate.contains(&word), "crate's {word}");
            }
        }
        let code: String = code.split_whitespace().collect();
        assert!(!code.contains("super::super"), "the crate by another way than `crate::`");
        assert_eq!(code.matches("NtCreateFile(").count(), 1, "one call opens a name");
        // `nt_create`, which makes that call: its own line, `nt_open`'s, and a folder by its id.
        assert_eq!(code.matches("nt_create(").count(), 3);
        assert!(code.contains("nt_create(root,&units,options)"));
        assert!(code.contains("nt_create(volume,&name,FILE_OPEN_BY_FILE_ID|FILE_DIRECTORY_FILE)"));
        // `nt_open`: its own line, the drive's root, and names in a folder it holds open.
        let root = code.matches("nt_open(None,&global_root(").count();
        let in_folder = code.matches("nt_open(Some(").count();
        assert_eq!(root, 1);
        assert_eq!(code.matches("nt_open(").count(), 2 + in_folder);
    }

    /// read-file loads libraries from System32 only, before it does anything else: `run` reads
    /// first, and the read begins there.
    #[test]
    fn read_file_loads_libraries_from_system32_only_before_anything_else() {
        let code: String = code().split_whitespace().collect();
        let body = |signature: &str| code.split_once(signature).expect(signature).1;
        let run = body("pubfnrun(max:u64,path:&str)->i32{");
        assert!(run.starts_with("let(answer,bytes)=matchread(max,path){"), "{run:.80}");
        let read = body("fnread(max:u64,path:&str)->Result<(u64,Vec<u8>),Answer>{");
        let first = "ifunsafe{SetDefaultDllDirectories(LOAD_LIBRARY_SEARCH_SYSTEM32)}==0{";
        assert!(read.starts_with(first), "{read:.80}");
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
    fn an_absolute_windows_path() {
        for p in [r"C:\x", "c:/x", r"\\srv\share\x", "//srv/share/x", r"\\?\C:\x"] {
            assert!(windows_absolute(p), "{p}")
        }
        for p in ["C:x", r"x\y", r"\x", "/x", ""] {
            assert!(!windows_absolute(p), "{p:?}")
        }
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
            (303, "ERROR_DELETE_PENDING"),
            (1920, "ERROR_CANT_ACCESS_FILE"),
            (1921, "ERROR_CANT_RESOLVE_FILENAME"),
            (0, "0"),
            (4390, "4390"),
        ] {
            assert_eq!(error_name(code), name, "{code}");
        }
    }
}
