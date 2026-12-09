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

/// The temporary folder an environment's `NAME=value` entries name: `TEMP`, else `TMP`, each name
/// in any A-Z case. An entry for a drive's working folder (`=C:=…`) names neither.
pub fn temp_folder<'a>(entries: &[&'a str]) -> Option<&'a str> {
    let _ = entries;
    unimplemented!()
}

/// Whether `path` is inside `folder`, both named in full: the folder (its trailing separators
/// dropped) and a separator begin the path, and a name follows. Windows names have no case for
/// A-Z, so those are folded, and nothing else: a wider folding (Unicode's takes the Kelvin sign
/// for `k`, which NTFS keeps apart) would take a folder beside the temporary one for it. A folder
/// with no name holds nothing.
pub fn inside(folder: &str, path: &str) -> bool {
    let folder = folder.trim_end_matches('\\').as_bytes();
    let path = path.as_bytes();
    !folder.is_empty()
        && path.len() > folder.len() + 1
        && path[..folder.len()].eq_ignore_ascii_case(folder)
        && path[folder.len()] == b'\\'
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
    fn the_folder_is_temp_else_tmp() {
        assert_eq!(temp_folder(&[r"TMP=C:\b", r"Temp=C:\a"]), Some(r"C:\a"));
        assert_eq!(temp_folder(&[r"=C:=C:\w", r"tmp=C:\b", r"PATH=C:\p"]), Some(r"C:\b"));
        assert_eq!(temp_folder(&[r"=TEMP=C:\w", r"TEMPDIR=C:\c", r"XTMP=C:\d", "TEMP"]), None);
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
