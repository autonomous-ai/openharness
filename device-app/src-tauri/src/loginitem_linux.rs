//! Open at login on Linux: the autostart entry the CLI's installer and this app share.
//!
//! One file, which the CLI's installer writes too (install.sh write_login_entry) and its uninstaller removes while it is
//! the installer's own. What is whose is the first `Exec=` line: the installer leaves a file whose line is not its own
//! `<launcher> start`, and this app takes over any entry that is on, so the desktop session starts the app, and the app
//! the daemon. An entry the person turned off stays off, and one they deleted stays deleted: neither side writes a
//! second file. The entry the app writes or takes over reads `Name=Harness Device`, as Startup Applications lists it;
//! a name the person gave it stays.

use crate::app_list::write;
#[cfg(target_os = "linux")]
use crate::loginitem::{LoginItem, SystemLoginItem, TURNED_OFF, TURNED_ON};
use crate::types::APP_NAME;
use std::ffi::OsStr;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

/// The entry's file name: the installer's (install.sh login_entry_file), apart from Desktop's menu entry.
pub const ENTRY: &str = "harnessd.desktop";

const NOT_AN_APPIMAGE: &str = "Login item not set (not an AppImage).";
const PATH_NOT_SUPPORTED: &str = "Login item not set (path not supported).";

/// `<config>/autostart/harnessd.desktop`: `$XDG_CONFIG_HOME` only when it is absolute, as the XDG spec and the
/// installer say, else `<home>/.config`.
pub fn entry_path(config_home: Option<&OsStr>, home: &Path) -> PathBuf {
    let config = match config_home.map(Path::new) {
        Some(config) if config.is_absolute() => config.to_path_buf(),
        _ => home.join(".config"),
    };
    config.join("autostart").join(ENTRY)
}

/// This run's AppImage: its file, and the folder its runtime mounted it at.
#[derive(Debug, PartialEq, Eq)]
pub struct AppImage {
    pub file: PathBuf,
    pub mount: PathBuf,
}

/// The AppImage this run came from: its runtime sets APPIMAGE to its own file and APPDIR to the folder it mounted it
/// at, which holds `exe`, this program. A developer's `cargo run` has neither. A program started from a terminal that
/// an AppImage's program opened has both, inherited, but runs from elsewhere: it is no AppImage either.
pub fn appimage(file: Option<&OsStr>, mount: Option<&OsStr>, exe: &Path) -> Option<AppImage> {
    let file = file.map(PathBuf::from).filter(|path| path.is_absolute() && path.is_file())?;
    // As the kernel names it in /proc/self/exe, which `exe` is: the runtime mounts under TMPDIR, which may be a link.
    let mount = mount.map(Path::new).filter(|mount| mount.is_absolute())?.canonicalize().ok()?;
    exe.starts_with(&mount).then_some(AppImage { file, mount })
}

/// This run's AppImage, None outside one.
#[cfg(target_os = "linux")]
pub fn this_appimage() -> Option<AppImage> {
    let exe = std::env::current_exe().ok()?;
    appimage(std::env::var_os("APPIMAGE").as_deref(), std::env::var_os("APPDIR").as_deref(), &exe)
}

/// The entry's `Exec=` value: the AppImage while it is there; once it is gone, the launcher's `start`, as the
/// installer's own entry runs it. The value holds no `\`, `$`, backtick or `"` but the two around the `sh -c` text, so
/// it reads the same whichever way the session reads it: GLib's, or systemd's autostart generator (GNOME and KDE
/// under systemd), which writes `$` as `\$` in the unit and keeps that backslash. None for a path it cannot hold.
pub fn exec_line(appimage: &Path, launcher: &Path) -> Option<String> {
    let (appimage, launcher) = (quoted(appimage)?, quoted(launcher)?);
    Some(format!(r#"/bin/sh -c "[ -x {appimage} ] && exec {appimage}; exec {launcher} start""#))
}

/// A path in single quotes, which keep every other character from the shell; `%`, a field code in `Exec=`, doubled.
/// None for a path holding a character a quote cannot hold in both readings (`'`, `"`, `$`, a backtick, a backslash, a
/// control character), or not UTF-8.
fn quoted(path: &Path) -> Option<String> {
    let text = path.to_str()?;
    let refused = |c: char| c.is_control() || matches!(c, '\'' | '"' | '$' | '`' | '\\');
    (!text.chars().any(refused)).then(|| format!("'{}'", text.replace('%', "%%")))
}

/// A new entry, in the installer's format but for its `Exec=` line and its name.
pub fn fresh(exec: &str) -> String {
    format!("[Desktop Entry]\nType=Application\nName={APP_NAME}\nExec={exec}\nX-GNOME-Autostart-enabled=true\n")
}

#[derive(Debug, PartialEq, Eq)]
pub enum Change {
    Write(String),
    Leave,
}

/// What the entry becomes. None there: written on the app's first registration only, so one the person deleted (KDE's
/// way of turning it off) stays deleted. Turned off: left as it is. On, with another `Exec=` line (the installer's, or
/// an AppImage since moved): that line becomes the app's, the entry is named (`named`), and the rest is kept. On and
/// the app's: written only while it is still named Harness, so once.
pub fn change(existing: Option<&str>, exec: &str, first: bool) -> Change {
    let Some(existing) = existing else {
        return if first { Change::Write(fresh(exec)) } else { Change::Leave };
    };
    if existing.lines().any(is_off) {
        return Change::Leave;
    }
    let own = format!("Exec={exec}");
    let mut start = 0;
    // The first `Exec=` line, as the installer and the uninstaller read it.
    for line in existing.split_inclusive('\n') {
        let content = line.strip_suffix('\n').unwrap_or(line);
        if content.starts_with("Exec=") {
            if content == own {
                return named(existing, false).map_or(Change::Leave, Change::Write);
            }
            let taken = format!("{}{own}{}", &existing[..start], &existing[start + content.len()..]);
            return Change::Write(named(&taken, true).unwrap_or(taken));
        }
        start += line.len();
    }
    Change::Write(fresh(exec))
}

/// The entry with the app's name, None when that changes nothing. Its name line is the first `Name` key (not a
/// language's `Name[xx]`) in its `[Desktop Entry]` group, read as `is_off` reads a line. Harness, the name the
/// installer and older apps wrote, becomes the app's; any other name is the person's and stays. With `add`, an entry
/// with no name line gets one after the group's `Type=` line, else after its header. An entry with no header has no
/// group to name.
fn named(entry: &str, add: bool) -> Option<String> {
    let name = format!("Name={APP_NAME}");
    let (mut start, mut group, mut typed) = (0, None, None);
    for line in entry.split_inclusive('\n') {
        let content = line.strip_suffix('\n').unwrap_or(line);
        let end = start + line.len();
        if group.is_none() {
            group = (content == "[Desktop Entry]").then_some(end);
        } else if content.starts_with('[') {
            break;
        } else if let Some((key, value)) = content.split_once('=') {
            match (key.trim(), value.trim()) {
                ("Name", "Harness") => {
                    return Some(format!("{}{name}{}", &entry[..start], &entry[start + content.len()..]));
                }
                ("Name", _) => return None,
                ("Type", _) if typed.is_none() => typed = Some(end),
                _ => {}
            }
        }
        start = end;
    }
    let (before, after) = entry.split_at(typed.or(group).filter(|_| add)?);
    // A last line with no newline gets one, so the name is a line of its own.
    let newline = if before.ends_with('\n') { "" } else { "\n" };
    Some(format!("{before}{newline}{name}\n{after}"))
}

/// Turned off where the person turns off any login item, as the installer reads it (install.sh login_entry_off), with
/// the spaces the Desktop Entry spec allows around `=`.
fn is_off(line: &str) -> bool {
    let Some((key, value)) = line.split_once('=') else { return false };
    matches!(
        (key.trim(), value.trim()),
        ("Hidden", "true") | ("X-GNOME-Autostart-enabled", "false") | ("X-MATE-Autostart-enabled", "false")
    )
}

/// Whether the desktop session starts the app, or the daemon, from the entry.
pub fn is_on(existing: Option<&str>) -> bool {
    existing.is_some_and(|entry| !entry.lines().any(is_off))
}

/// The entry turned off: `Hidden=true`, which every desktop reads, in its `[Desktop Entry]` group and written as the
/// installer looks for it, in place of any `Hidden` line it has.
pub fn turned_off(existing: &str) -> String {
    let hidden = |line: &&str| line.split_once('=').is_some_and(|(key, _)| key.trim() == "Hidden");
    let mut entry = String::new();
    let mut said = false;
    for line in existing.split_inclusive('\n').filter(|line| !hidden(line)) {
        entry.push_str(line);
        if !line.ends_with('\n') {
            entry.push('\n');
        }
        if !said && line.trim_end() == "[Desktop Entry]" {
            entry.push_str("Hidden=true\n");
            said = true;
        }
    }
    if !said {
        entry.push_str("Hidden=true\n");
    }
    entry
}

/// The entry turned on: with no line that says off, and the app's own, as `change` makes one that is on.
pub fn turned_on(existing: Option<&str>, exec: &str) -> String {
    let on = existing.map(|entry| entry.split_inclusive('\n').filter(|line| !is_off(line)).collect::<String>());
    match change(on.as_deref(), exec, true) {
        Change::Write(entry) => entry,
        Change::Leave => on.unwrap_or_default(),
    }
}

/// The person's click on the menu's row. Off with no entry is off already.
pub fn set(entry: &Path, appimage: Option<&Path>, launcher: &Path, on: bool) -> Result<(), String> {
    let existing = read(entry).map_err(|error| failed("set", &error))?;
    let text = if on {
        let exec = exec_line(appimage.ok_or(NOT_AN_APPIMAGE)?, launcher).ok_or(PATH_NOT_SUPPORTED)?;
        turned_on(existing.as_deref(), &exec)
    } else {
        let Some(existing) = existing else { return Ok(()) };
        turned_off(&existing)
    };
    write(entry, text.as_bytes()).map_err(|error| failed("set", &error))
}

/// The entry's text, None when there is no entry.
fn read(entry: &Path) -> io::Result<Option<String>> {
    match fs::read_to_string(entry) {
        Ok(text) => Ok(Some(text)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error),
    }
}

/// What the menu's row shows.
pub fn on_at(entry: &Path) -> Result<bool, String> {
    read(entry).map(|existing| is_on(existing.as_deref())).map_err(|error| failed("read", &error))
}

/// Brings the entry at `entry` to what `change` says for this run's AppImage file, None outside one. Ok(true): it
/// wrote the entry.
pub fn apply(entry: &Path, appimage: Option<&Path>, launcher: &Path, first: bool) -> Result<bool, String> {
    let Some(appimage) = appimage else { return skipped(first, NOT_AN_APPIMAGE) };
    let Some(exec) = exec_line(appimage, launcher) else { return skipped(first, PATH_NOT_SUPPORTED) };
    let existing = read(entry).map_err(|error| failed("set", &error))?;
    match change(existing.as_deref(), &exec, first) {
        Change::Leave => Ok(false),
        Change::Write(text) => write(entry, text.as_bytes()).map(|()| true).map_err(|error| failed("set", &error)),
    }
}

/// No entry this run can write: the first registration says why, a refresh changes nothing.
fn skipped(first: bool, why: &str) -> Result<bool, String> {
    if first { Err(why.into()) } else { Ok(false) }
}

/// The error's code only, as on macOS and Windows.
fn failed(to: &str, error: &io::Error) -> String {
    match error.raw_os_error() {
        Some(code) => format!("Login item not {to} (error {code})."),
        None => format!("Login item not {to} ({:?}).", error.kind()),
    }
}

/// The first registration writes an entry that is missing; a refresh, at every launch, takes over one that is on.
#[cfg(target_os = "linux")]
impl LoginItem for SystemLoginItem {
    fn register(&self) -> Result<(), String> {
        system(true).map(|_| ())
    }

    fn refresh(&self) -> Result<bool, String> {
        system(false)
    }

    fn is_on(&self) -> Result<bool, String> {
        paths().map_or(Ok(false), |(entry, _)| on_at(&entry))
    }

    fn set(&self, on: bool) -> Result<&'static str, String> {
        let (entry, launcher) = paths().ok_or(PATH_NOT_SUPPORTED)?;
        set(&entry, this_appimage().as_ref().map(|run| run.file.as_path()), &launcher, on)?;
        Ok(if on { TURNED_ON } else { TURNED_OFF })
    }
}

/// The entry, and the launcher the installer puts in ~/.local/bin. None with a relative home, which would put the entry
/// under the app's working folder.
#[cfg(target_os = "linux")]
fn paths() -> Option<(PathBuf, PathBuf)> {
    let home = std::env::home_dir().filter(|home| home.is_absolute())?;
    let entry = entry_path(std::env::var_os("XDG_CONFIG_HOME").as_deref(), &home);
    Some((entry, home.join(".local").join("bin").join("harness")))
}

#[cfg(target_os = "linux")]
fn system(first: bool) -> Result<bool, String> {
    let Some((entry, launcher)) = paths() else { return skipped(first, PATH_NOT_SUPPORTED) };
    apply(&entry, this_appimage().as_ref().map(|run| run.file.as_path()), &launcher, first)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::ffi::OsStr;
    use std::fs;
    use std::os::unix::ffi::OsStrExt;
    use std::path::{Path, PathBuf};
    use std::process::{Command, Stdio};

    const APPIMAGE: &str = "/a/H.AppImage";
    const LAUNCHER: &str = "/h/.local/bin/harness";
    /// install.sh's own line for LAUNCHER (its login_entry_exec), which the uninstaller removes too.
    const INSTALLERS: &str = r#"Exec="/h/.local/bin/harness" start"#;

    fn exec() -> String {
        exec_line(Path::new(APPIMAGE), Path::new(LAUNCHER)).unwrap()
    }

    /// The entry with the installer's `Exec=` line made the app's, and nothing else changed.
    fn owned(entry: &str) -> String {
        entry.replace(INSTALLERS, &format!("Exec={}", exec()))
    }

    /// What a session that reads the entry itself (GLib's way) runs for an `Exec=` value: the string's escape (`\\`),
    /// the field codes (`%%` is the only one), then the arguments, quoted as the Desktop Entry spec quotes them.
    fn argv(value: &str) -> Vec<String> {
        let value = value.replace(r"\\", r"\").replace("%%", "%");
        let (mut args, mut arg, mut quoted, mut chars) = (Vec::new(), String::new(), false, value.chars());
        while let Some(c) = chars.next() {
            match c {
                '"' => quoted = !quoted,
                '\\' if quoted => arg.push(chars.next().unwrap()),
                ' ' if !quoted => args.push(std::mem::take(&mut arg)),
                c => arg.push(c),
            }
        }
        args.push(arg);
        args
    }

    /// What GNOME and KDE run under systemd: its xdg-autostart-generator (252 and later) turns the value into a unit's
    /// `ExecStart=`, which systemd then reads. The generator takes the string's escapes, unquotes the words (a
    /// backslash keeps the next character), C-unescapes each word, doubles `%` for systemd, and quotes each word that
    /// needs it with `"`, `\`, `` ` `` and `$` backslashed. `ExecStart=` reads `%%` as `%`, then unquotes the words
    /// with C escapes, and keeps the backslash of any other (its retry after "Ignoring unknown escape sequences").
    fn systemd_argv(value: &str) -> Vec<String> {
        let mut unescaped = String::new();
        let mut chars = value.chars();
        while let Some(c) = chars.next() {
            unescaped.push(match c {
                '\\' => match chars.next().unwrap() {
                    's' => ' ',
                    'n' => '\n',
                    't' => '\t',
                    'r' => '\r',
                    other => other,
                },
                c => c,
            });
        }
        let line: Vec<String> = systemd_words(&unescaped, false)
            .into_iter()
            .enumerate()
            .map(|(i, word)| {
                let word = c_unescaped(&word);
                let word = if i == 0 { word } else { word.replace("%%", "%").replace('%', "%%") };
                quoted_for_exec_start(&word)
            })
            .collect();
        systemd_words(&line.join(" ").replace("%%", "%"), true)
    }

    /// systemd's extract_first_word with EXTRACT_UNQUOTE: `'` and `"` quote, and a backslash takes the next character;
    /// with `cunescape`, its C escape, or the backslash and the character when it is none.
    fn systemd_words(text: &str, cunescape: bool) -> Vec<String> {
        let (mut words, mut word, mut quote, mut started) = (Vec::new(), String::new(), None, false);
        let mut chars = text.chars();
        while let Some(c) = chars.next() {
            match (c, quote) {
                ('\\', _) => {
                    let next = chars.next().unwrap();
                    match c_escape(next) {
                        Some(decoded) if cunescape => word.push(decoded),
                        _ if cunescape => word.extend(['\\', next]),
                        _ => word.push(next),
                    }
                    started = true;
                }
                (c, Some(open)) if c == open => quote = None,
                (c, Some(_)) => word.push(c),
                ('\'' | '"', None) => (quote, started) = (Some(c), true),
                (' ' | '\t' | '\n' | '\r', None) => {
                    if std::mem::take(&mut started) {
                        words.push(std::mem::take(&mut word));
                    }
                }
                (c, None) => {
                    word.push(c);
                    started = true;
                }
            }
        }
        if started {
            words.push(word);
        }
        words
    }

    /// A C escape systemd decodes.
    fn c_escape(c: char) -> Option<char> {
        let decoded = [('a', '\x07'), ('b', '\x08'), ('f', '\x0c'), ('n', '\n'), ('r', '\r'), ('t', '\t')]
            .into_iter()
            .chain([('v', '\x0b'), ('\\', '\\'), ('"', '"'), ('\'', '\''), ('s', ' ')])
            .find(|(escape, _)| *escape == c)?;
        Some(decoded.1)
    }

    /// The generator's cunescape on a word: it gives up on the entry at an escape it does not know.
    fn c_unescaped(word: &str) -> String {
        let (mut out, mut chars) = (String::new(), word.chars());
        while let Some(c) = chars.next() {
            out.push(if c == '\\' {
                c_escape(chars.next().unwrap()).expect("the generator drops the entry")
            } else {
                c
            });
        }
        out
    }

    /// systemd's shell_maybe_quote: a word with a space, a glob or a shell character goes in `"`, with `"`, `\`,
    /// `` ` `` and `$` backslashed from the first such character on.
    fn quoted_for_exec_start(word: &str) -> String {
        const NEEDS_QUOTES: &str = "\"\\`$*?[]'()<>|&;! \t\n\r";
        assert!(!word.chars().any(char::is_control), "{word:?}");
        let Some(at) = word.find(|c: char| NEEDS_QUOTES.contains(c)) else { return word.to_string() };
        let escaped: String =
            word[at..].chars().flat_map(|c| ["\"\\`$".contains(c).then_some('\\'), Some(c)]).flatten().collect();
        format!("\"{}{escaped}\"", &word[..at])
    }

    #[test]
    fn the_entry_is_under_xdg_config_home_only_when_it_is_absolute() {
        let home = Path::new("/home/p");
        let absolute = entry_path(Some(OsStr::new("/x/config")), home);
        assert_eq!(absolute, PathBuf::from("/x/config/autostart/harnessd.desktop"));
        for not_absolute in [None, Some(OsStr::new("")), Some(OsStr::new("config"))] {
            assert_eq!(entry_path(not_absolute, home), PathBuf::from("/home/p/.config/autostart/harnessd.desktop"));
        }
    }

    #[test]
    fn the_exec_line_is_one_fixed_text() {
        assert_eq!(
            exec(),
            r#"/bin/sh -c "[ -x '/a/H.AppImage' ] && exec '/a/H.AppImage'; exec '/h/.local/bin/harness' start""#
        );
    }

    #[test]
    fn a_path_with_a_space_a_percent_or_a_shell_character_is_quoted() {
        let appimage = Path::new("/My Apps/100% (x) & y; z*.AppImage");
        let line = exec_line(appimage, Path::new("/h/Nguyễn/harness")).unwrap();
        let quoted = r#"exec '/My Apps/100%% (x) & y; z*.AppImage'; exec '/h/Nguyễn/harness' start""#;
        assert!(line.ends_with(quoted), "{line}");
    }

    #[test]
    fn a_path_no_quoting_holds_in_both_readings_gets_no_line() {
        // A quote, `$`, a backtick or a backslash needs a backslash in the value, which systemd's generator keeps.
        for odd in ["'", "\"", "$", "`", "\\"] {
            assert_eq!(exec_line(Path::new(&format!("/a/{odd}.AppImage")), Path::new(LAUNCHER)), None, "{odd}");
            assert_eq!(exec_line(Path::new(APPIMAGE), Path::new(&format!("/h/{odd}/harness"))), None, "{odd}");
        }
        // A control character cannot be held in one line, nor a path that is not UTF-8 in a UTF-8 file.
        assert_eq!(exec_line(Path::new("/a/new\nline"), Path::new(LAUNCHER)), None);
        assert_eq!(exec_line(Path::new(APPIMAGE), Path::new("/h/a\ttab")), None);
        assert_eq!(exec_line(Path::new(OsStr::from_bytes(b"/a/\xff.AppImage")), Path::new(LAUNCHER)), None);
    }

    #[test]
    fn the_exec_line_starts_the_appimage_and_falls_back_to_the_launcher() {
        let dir = tempfile::tempdir().unwrap();
        let odd = dir.path().join("My Apps 100% (x) & y; z*");
        fs::create_dir(&odd).unwrap();
        // Linked, not written as scripts (testing::Fake on ETXTBSY). echo says which ran: the AppImage gets no
        // argument, the launcher `start`. Each link is named echo, in a folder of its own: Ubuntu 26.04's coreutils
        // (uutils) is one program that refuses to run under any other tool's name.
        let (appimage, launcher) = (odd.join("app").join("echo"), odd.join("bin").join("echo"));
        for link in [&appimage, &launcher] {
            fs::create_dir(link.parent().unwrap()).unwrap();
            std::os::unix::fs::symlink("/bin/echo", link).unwrap();
        }
        // Both ways a session reads the entry.
        let run = |reading: fn(&str) -> Vec<String>| {
            let argv = reading(&exec_line(&appimage, &launcher).unwrap());
            let child = {
                // As around every spawn (cli::spawn_lock); the wait runs without it.
                let _spawning = crate::cli::spawn_lock();
                let mut command = Command::new(&argv[0]);
                command.args(&argv[1..]).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::piped());
                command.spawn().unwrap()
            };
            let output = child.wait_with_output().unwrap();
            assert!(output.status.success(), "{argv:?}: {output:?}");
            String::from_utf8(output.stdout).unwrap()
        };
        for reading in [argv, systemd_argv] {
            assert_eq!(run(reading), "\n");
        }
        fs::remove_file(&appimage).unwrap();
        for reading in [argv, systemd_argv] {
            assert_eq!(run(reading), "start\n");
        }
    }

    #[test]
    fn a_fresh_entry_is_dial_linuxs_format() {
        assert_eq!(
            fresh("X"),
            "[Desktop Entry]\nType=Application\nName=Harness Device\nExec=X\nX-GNOME-Autostart-enabled=true\n"
        );
    }

    #[test]
    fn an_absent_entry_is_written_once_and_a_deleted_one_stays_deleted() {
        assert_eq!(change(None, &exec(), true), Change::Write(fresh(&exec())));
        assert_eq!(change(None, &exec(), false), Change::Leave);
    }

    #[test]
    fn an_entry_that_is_off_is_left_alone() {
        // install.sh's login_entry_off, and the Desktop Entry spec's spaces around `=`.
        for off in ["Hidden=true", "Hidden = true", "X-GNOME-Autostart-enabled=false", "X-MATE-Autostart-enabled=false"]
        {
            let entry = format!("[Desktop Entry]\nType=Application\nName=Harness\n{INSTALLERS}\n{off}\n");
            for first in [true, false] {
                assert_eq!(change(Some(&entry), &exec(), first), Change::Leave, "{off}");
            }
        }
    }

    /// The lines install.sh's login_entry_off looks for, whole (`grep -x`).
    const INSTALLERS_OFF: [&str; 3] =
        ["Hidden=true", "X-GNOME-Autostart-enabled=false", "X-MATE-Autostart-enabled=false"];

    #[test]
    fn the_row_is_on_while_an_entry_is_there_and_not_off() {
        assert!(!is_on(None));
        assert!(is_on(Some(&fresh(&exec()))));
        // The installer's own, which starts the daemon.
        assert!(is_on(Some(&format!("[Desktop Entry]\nType=Application\nName=Harness\n{INSTALLERS}\n"))));
        for off in INSTALLERS_OFF {
            assert!(!is_on(Some(&format!("{}{off}\n", fresh(&exec())))), "{off}");
        }
    }

    #[test]
    fn off_is_one_line_every_desktop_and_the_installer_read() {
        let off = "[Desktop Entry]\nHidden=true\nType=Application\n";
        assert_eq!(turned_off("[Desktop Entry]\nType=Application\n"), off);
        // Never a second Hidden key.
        for hidden in ["Hidden=false\n", "Hidden = false\n", "Hidden=true\n"] {
            assert_eq!(turned_off(&format!("[Desktop Entry]\nType=Application\n{hidden}")), off, "{hidden}");
        }
        // In the entry's own group, and the rest kept.
        let grouped = "# mine\n[Desktop Entry]\nType=Application\n\n[Desktop Action x]\nExec=x\n";
        let expected = "# mine\n[Desktop Entry]\nHidden=true\nType=Application\n\n[Desktop Action x]\nExec=x\n";
        assert_eq!(turned_off(grouped), expected);
        // No header, no last newline: a line of its own.
        assert_eq!(turned_off("Type=Application"), "Type=Application\nHidden=true\n");
        for entry in [fresh(&exec()), "Type=Application".into(), "[Desktop Entry]".into()] {
            let entry = turned_off(&entry);
            assert!(entry.lines().any(|line| INSTALLERS_OFF.contains(&line)), "{entry}");
            // The app's next start leaves it off, as an update's does.
            assert_eq!(change(Some(&entry), &exec(), false), Change::Leave);
        }
    }

    #[test]
    fn on_again_is_the_apps_entry_with_no_line_that_says_off() {
        assert_eq!(turned_on(None, &exec()), fresh(&exec()));
        assert_eq!(turned_on(Some(&turned_off(&fresh(&exec()))), &exec()), fresh(&exec()));
        for off in INSTALLERS_OFF.into_iter().chain(["Hidden = true"]) {
            let entry = format!("[Desktop Entry]\nType=Application\nName=Harness\n{INSTALLERS}\n{off}\nX-Mine=kept\n");
            let on = turned_on(Some(&entry), &exec());
            let expected =
                format!("[Desktop Entry]\nType=Application\nName=Harness Device\nExec={}\nX-Mine=kept\n", exec());
            assert_eq!(on, expected, "{off}");
            assert!(is_on(Some(&on)), "{off}");
        }
    }

    #[test]
    fn a_click_writes_the_entry_and_off_outlasts_a_new_launch() {
        let dir = tempfile::tempdir().unwrap();
        let (file, entry) = (dir.path().join("H.AppImage"), entry_path(None, dir.path()));
        let (launcher, moved) = (Path::new(LAUNCHER), dir.path().join("moved").join("H.AppImage"));
        let read = || fs::read_to_string(&entry).ok();
        // Off with no entry: it is off already, and nothing is written.
        assert_eq!(set(&entry, Some(&file), launcher, false), Ok(()));
        assert_eq!(read(), None);
        assert_eq!(set(&entry, Some(&file), launcher, true), Ok(()));
        assert!(is_on(read().as_deref()));
        assert_eq!(set(&entry, Some(&file), launcher, false), Ok(()));
        let off = read();
        assert!(off.is_some() && !is_on(off.as_deref()), "{off:?}");
        // A new launch, and an update's, from another file.
        for file in [&file, &moved] {
            assert_eq!(apply(&entry, Some(file), launcher, false), Ok(false));
            assert_eq!(read(), off);
        }
        // Off needs no AppImage. On does, and one that cannot be written leaves the entry off.
        assert_eq!(set(&entry, None, launcher, false), Ok(()));
        assert_eq!(set(&entry, None, launcher, true), Err("Login item not set (not an AppImage).".into()));
        assert_eq!(read(), off);
        assert_eq!(set(&entry, Some(&moved), launcher, true), Ok(()));
        assert_eq!(read(), Some(fresh(&exec_line(&moved, launcher).unwrap())));
        // One that cannot be read is an error with its code, never an entry written over it.
        fs::remove_file(&entry).unwrap();
        fs::create_dir(&entry).unwrap();
        assert_eq!(on_at(&entry), Err(format!("Login item not read (error {}).", libc::EISDIR)));
        for on in [true, false] {
            assert_eq!(
                set(&entry, Some(&file), launcher, on),
                Err(format!("Login item not set (error {}).", libc::EISDIR))
            );
        }
    }

    #[test]
    fn an_entry_that_is_on_is_taken_over_and_keeps_its_other_lines() {
        let installers = format!(
            "[Desktop Entry]\nType=Application\nName=Harness\n{INSTALLERS}\nX-GNOME-Autostart-enabled=true\nHidden=false\n"
        );
        let taken = owned(&installers).replace("Name=Harness\n", "Name=Harness Device\n");
        // An older AppImage's line too: another path is not this app's own.
        let moved = installers.replace(
            INSTALLERS,
            &format!("Exec={}", exec_line(Path::new("/b/H.AppImage"), Path::new(LAUNCHER)).unwrap()),
        );
        for (entry, first) in [(&installers, true), (&installers, false), (&moved, false)] {
            assert_eq!(change(Some(entry), &exec(), first), Change::Write(taken.clone()));
        }
        // One with no Exec= line is written fresh.
        assert_eq!(change(Some("[Desktop Entry]\nName=Harness\n"), &exec(), false), Change::Write(fresh(&exec())));
    }

    #[test]
    fn a_taken_over_entry_without_a_name_gets_one() {
        // After the group's Type= line.
        let typed = format!("[Desktop Entry]\nType=Application\n{INSTALLERS}\nHidden=false\n");
        let named = format!("[Desktop Entry]\nType=Application\nName=Harness Device\n{INSTALLERS}\nHidden=false\n");
        assert_eq!(change(Some(&typed), &exec(), false), Change::Write(owned(&named)));
        // With none, right after the header.
        let untyped = format!("[Desktop Entry]\n{INSTALLERS}\nHidden=false\n");
        let named = format!("[Desktop Entry]\nName=Harness Device\n{INSTALLERS}\nHidden=false\n");
        assert_eq!(change(Some(&untyped), &exec(), false), Change::Write(owned(&named)));
        // A Type= line last, with no newline: the name goes on a line of its own.
        let last = format!("[Desktop Entry]\n{INSTALLERS}\nType=Application");
        let named = format!("[Desktop Entry]\n{INSTALLERS}\nType=Application\nName=Harness Device\n");
        assert_eq!(change(Some(&last), &exec(), false), Change::Write(owned(&named)));
    }

    #[test]
    fn a_name_the_person_gave_is_kept() {
        let mine = format!("[Desktop Entry]\nType=Application\nName=My dial\n{INSTALLERS}\nHidden=false\n");
        assert_eq!(change(Some(&mine), &exec(), false), Change::Write(owned(&mine)));
        for first in [true, false] {
            assert_eq!(change(Some(&owned(&mine)), &exec(), first), Change::Leave);
        }
    }

    #[test]
    fn localized_names_and_other_groups_are_kept() {
        let localized = format!("[Desktop Entry]\nType=Application\nName[vi]=Harness\nName=Harness\n{INSTALLERS}\n");
        let renamed = localized.replace("\nName=Harness\n", "\nName=Harness Device\n");
        assert_eq!(change(Some(&localized), &exec(), false), Change::Write(owned(&renamed)));
        assert_eq!(change(Some(&owned(&localized)), &exec(), false), Change::Write(owned(&renamed)));
        // Another group's Name= is that group's: the entry's own goes in [Desktop Entry].
        let action = "\n[Desktop Action x]\nName=Harness\nExec=x\n";
        let grouped = format!("[Desktop Entry]\nType=Application\n{INSTALLERS}\n{action}");
        let named = format!("[Desktop Entry]\nType=Application\nName=Harness Device\n{INSTALLERS}\n{action}");
        assert_eq!(change(Some(&grouped), &exec(), false), Change::Write(owned(&named)));
        assert_eq!(change(Some(&owned(&grouped)), &exec(), false), Change::Leave);
    }

    #[test]
    fn a_name_with_spaces_around_the_equals_is_the_name_line() {
        // Read as is_off reads a line: the one name line, never a second Name key.
        let spaced = format!("[Desktop Entry]\nType=Application\nName = Harness\n{INSTALLERS}\n");
        let renamed = spaced.replace("Name = Harness", "Name=Harness Device");
        assert_eq!(change(Some(&spaced), &exec(), false), Change::Write(owned(&renamed)));
        assert_eq!(change(Some(&owned(&spaced)), &exec(), false), Change::Write(owned(&renamed)));
        let mine = format!("[Desktop Entry]\nType=Application\nName = My dial\n{INSTALLERS}\n");
        assert_eq!(change(Some(&mine), &exec(), false), Change::Write(owned(&mine)));
    }

    #[test]
    fn an_entry_without_the_header_gets_no_name() {
        let named = format!("Type=Application\nName=Harness\n{INSTALLERS}\n");
        for entry in [format!("Type=Application\n{INSTALLERS}\n"), named] {
            assert_eq!(change(Some(&entry), &exec(), false), Change::Write(owned(&entry)));
            assert_eq!(change(Some(&owned(&entry)), &exec(), false), Change::Leave);
        }
    }

    #[test]
    fn the_apps_own_entry_named_harness_is_renamed_once() {
        // As the app wrote it while it was named Harness.
        let old = format!(
            "[Desktop Entry]\nType=Application\nName=Harness\nExec={}\nX-GNOME-Autostart-enabled=true\n",
            exec()
        );
        let renamed = old.replace("Name=Harness\n", "Name=Harness Device\n");
        for first in [true, false] {
            assert_eq!(change(Some(&old), &exec(), first), Change::Write(renamed.clone()));
            assert_eq!(change(Some(&renamed), &exec(), first), Change::Leave);
        }
    }

    #[test]
    fn the_apps_own_entry_is_not_rewritten() {
        let unnamed = format!("[Desktop Entry]\nType=Application\nExec={}\n", exec());
        for own in [fresh(&exec()), unnamed] {
            for first in [true, false] {
                assert_eq!(change(Some(&own), &exec(), first), Change::Leave);
            }
        }
    }

    /// An AppImage file, and the folder its runtime mounted it at, holding the program at `usr/bin/harness-device`.
    fn an_appimage(dir: &Path) -> (PathBuf, PathBuf, PathBuf) {
        let file = dir.join("H.AppImage");
        fs::write(&file, "").unwrap();
        let mount = dir.join(".mount_HarnesAbC123");
        fs::create_dir(&mount).unwrap();
        // The program's path as /proc/self/exe gives it: with every link resolved.
        let exe = mount.canonicalize().unwrap().join("usr/bin/harness-device");
        (file, mount, exe)
    }

    #[test]
    fn an_appimage_this_program_does_not_run_from_registers_nothing() {
        // APPIMAGE and APPDIR as a program started from another AppImage's terminal inherits them: this test runs from
        // no such mount.
        let dir = tempfile::tempdir().unwrap();
        let (file, mount, _) = an_appimage(dir.path());
        let run = appimage(Some(file.as_os_str()), Some(mount.as_os_str()), &std::env::current_exe().unwrap());
        assert_eq!(run, None);
        let entry = entry_path(Some(dir.path().join("config").as_os_str()), dir.path());
        let not_one = Err("Login item not set (not an AppImage).".into());
        assert_eq!(apply(&entry, run.as_ref().map(|run| run.file.as_path()), Path::new(LAUNCHER), true), not_one);
        assert!(!entry.exists());
    }

    #[test]
    fn a_run_is_an_appimage_when_its_program_is_in_the_mount() {
        let dir = tempfile::tempdir().unwrap();
        let (file, mount, exe) = an_appimage(dir.path());
        let (path, folder) = (Some(file.as_os_str()), Some(mount.as_os_str()));
        let mounted = mount.canonicalize().unwrap();
        assert_eq!(appimage(path, folder, &exe), Some(AppImage { file: file.clone(), mount: mounted.clone() }));
        // The mount named through a link, as a TMPDIR that is one names it.
        let link = dir.path().join("link");
        std::os::unix::fs::symlink(&mount, &link).unwrap();
        assert_eq!(appimage(path, Some(link.as_os_str()), &exe), Some(AppImage { file: file.clone(), mount: mounted }));

        let gone = dir.path().join("gone.AppImage");
        for not_one in [
            None,
            Some(OsStr::new("")),
            Some(OsStr::new("H.AppImage")),
            Some(dir.path().as_os_str()),
            Some(gone.as_os_str()),
        ] {
            assert_eq!(appimage(not_one, folder, &exe), None, "{not_one:?}");
        }
        // No APPDIR, a relative one, one that is not there, or one that holds another program.
        let elsewhere = dir.path().join(".mount_HarnesAbC12");
        fs::create_dir(&elsewhere).unwrap();
        for mount in
            [None, Some(OsStr::new(".mount_HarnesAbC123")), Some(gone.as_os_str()), Some(elsewhere.as_os_str())]
        {
            assert_eq!(appimage(path, mount, &exe), None, "{mount:?}");
        }
    }

    #[test]
    fn only_an_appimage_run_registers() {
        let dir = tempfile::tempdir().unwrap();
        let file = dir.path().join("H.AppImage");
        let entry = entry_path(Some(dir.path().join("config").as_os_str()), dir.path());
        let launcher = Path::new(LAUNCHER);
        assert_eq!(apply(&entry, None, launcher, true), Err("Login item not set (not an AppImage).".into()));
        assert_eq!(apply(&entry, None, launcher, false), Ok(false));
        assert!(!entry.exists());
        assert_eq!(apply(&entry, Some(&file), launcher, true), Ok(true));
        assert_eq!(fs::read_to_string(&entry).unwrap(), fresh(&exec_line(&file, launcher).unwrap()));
        assert_eq!(apply(&entry, Some(&file), launcher, false), Ok(false));
        // Written through a temp file and a rename: nothing else is left beside it.
        assert_eq!(fs::read_dir(entry.parent().unwrap()).unwrap().count(), 1);
        // Deleted, it stays deleted.
        fs::remove_file(&entry).unwrap();
        assert_eq!(apply(&entry, Some(&file), launcher, false), Ok(false));
        assert!(!entry.exists());
    }
}
