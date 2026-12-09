//! `harness-pty read-file --max <bytes> -- <path>` (Windows): the bytes of one file in the
//! account's temporary folder, for `harness send --file` and `--text-file`
//! (cli/src/messages/command.ts). Those read with no permission question, so they must never read
//! for an agent a file it could not read itself. Node can neither open a file without following
//! links nor name the file a handle holds, so the CLI asks this: it reads through the one handle
//! whose own final path it has judged (docs/plans/2026-12-09-windows-send-read-design.md).
//!
//! Here: its answers and its path rules, which every OS tests.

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
        unimplemented!()
    }
}

/// The name of a Windows error code, as the CLI's copy shows it (`ERROR_SHARING_VIOLATION`); its
/// number for one not named here.
pub fn error_name(code: u32) -> String {
    let _ = code;
    unimplemented!()
}

/// Whether `path` is absolute as Windows reads it: a drive and a separator (`C:\`, `C:/`), or two
/// separators. `C:x` and `\x` lean on the working folder or its drive, so they are not.
pub fn windows_absolute(path: &str) -> bool {
    let _ = path;
    unimplemented!()
}

/// Whether `path` starts in a device or raw namespace (`\\.\`, `\\?\`, `\??\`, with either
/// separator), where Windows takes the name as given: no file in the folder is named so.
pub fn namespaced(path: &str) -> bool {
    let _ = path;
    unimplemented!()
}

/// Whether `path` is inside `folder`, both named in full: the folder (its trailing separators
/// dropped) and a separator begin the path, and a name follows.
pub fn inside(folder: &str, path: &str) -> bool {
    let _ = (folder, path);
    unimplemented!()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn inside_needs_the_folder_and_a_separator() {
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

    #[test]
    fn inside_folds_a_to_z_and_nothing_else() {
        assert!(inside(
            r"C:\Users\RUNNERADMIN\AppData\Local\Temp",
            r"c:\users\runneradmin\appdata\local\temp\note.md"
        ));
        // NTFS keeps the Kelvin sign apart from k: a folder named with it is another folder.
        assert!(!inside(r"C:\Users\ken\Temp", "C:\\Users\\\u{212A}en\\Temp\\note.md"));
        assert!(!inside(r"C:\Users\Đức\Temp", r"C:\Users\đức\Temp\x"));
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
            (1920, "ERROR_CANT_ACCESS_FILE"),
            (1921, "ERROR_CANT_RESOLVE_FILENAME"),
            (0, "0"),
            (4390, "4390"),
        ] {
            assert_eq!(error_name(code), name, "{code}");
        }
    }
}
