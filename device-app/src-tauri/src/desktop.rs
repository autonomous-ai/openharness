//! The desktop app: installed and running. `open.rs` opens it.

use std::ffi::OsStr;
use std::path::{Path, PathBuf};

pub const DESKTOP_BUNDLE_ID: &str = "ai.autonomous.harness";

/// On macOS both are AppKit lookups: the caller reads them on the main thread.
pub trait DesktopApp: Send + Sync {
    fn installed(&self) -> bool;
    fn running(&self) -> bool;
}

pub struct SystemDesktopApp;

#[cfg(target_os = "macos")]
impl DesktopApp for SystemDesktopApp {
    fn installed(&self) -> bool {
        let id = objc2_foundation::NSString::from_str(DESKTOP_BUNDLE_ID);
        objc2_app_kit::NSWorkspace::sharedWorkspace().URLForApplicationWithBundleIdentifier(&id).is_some()
    }

    fn running(&self) -> bool {
        let id = objc2_foundation::NSString::from_str(DESKTOP_BUNDLE_ID);
        !objc2_app_kit::NSRunningApplication::runningApplicationsWithBundleIdentifier(&id).is_empty()
    }
}

#[cfg(not(target_os = "macos"))]
impl DesktopApp for SystemDesktopApp {
    fn installed(&self) -> bool {
        desktop_app().is_some()
    }

    fn running(&self) -> bool {
        let Some(system) = process_table() else {
            return false;
        };
        let processes = system
            .processes()
            .values()
            .filter_map(|process| Some((process.exe()?.to_string_lossy().into_owned(), process.user_id())));
        running_among(std::env::consts::OS, own_user(&system), processes)
    }
}

/// Every user's processes, each with its file and user. Processes, never their threads: a thread has its process's
/// file and user, and on Linux reading a user costs one more file for each thread, every tick.
#[cfg(not(target_os = "macos"))]
fn process_table() -> Option<sysinfo::System> {
    use sysinfo::{ProcessRefreshKind, ProcessesToUpdate, System, UpdateKind};
    let mut system = System::new().ok()?;
    system.refresh_processes_specifics(
        ProcessesToUpdate::All,
        true,
        ProcessRefreshKind::nothing().with_exe(UpdateKind::Always).with_user(UpdateKind::Always).without_tasks(),
    );
    Some(system)
}

/// Our own process's user in that table: its uid on Linux, its SID on Windows.
#[cfg(not(target_os = "macos"))]
fn own_user(system: &sysinfo::System) -> Option<&sysinfo::Uid> {
    system.process(sysinfo::get_current_pid().ok()?)?.user_id()
}

/// The program an entry's `Exec=` line starts: a quoted first word unescaped, else the text up to the first space.
/// The desktop app writes the entry with a backslash before `"` (`_quoteExec`); its own `_execTarget` ends the word at
/// the first `"`, escaped or not, and this reading does not.
pub fn exec_target(entry: &str) -> Option<String> {
    let value = entry.lines().find_map(|line| line.strip_prefix("Exec="))?.trim();
    let Some(quoted) = value.strip_prefix('"') else {
        return Some(value.split(' ').next().unwrap_or_default().to_string());
    };
    let mut target = String::new();
    let mut chars = quoted.chars();
    while let Some(c) = chars.next() {
        match c {
            '"' => return Some(target),
            '\\' => target.push(chars.next()?),
            c => target.push(c),
        }
    }
    None
}

/// The AppImage the desktop app's launcher entry starts, while it is on disk. The entry is the one the desktop app
/// and its installer write: `<data>/applications/harness.desktop`.
pub fn linux_desktop_app(
    data_home: Option<&OsStr>,
    home: &Path,
    read: &dyn Fn(&Path) -> Option<String>,
    is_file: &dyn Fn(&Path) -> bool,
) -> Option<PathBuf> {
    // A relative XDG_DATA_HOME is invalid by the base directory spec, and ignored. The desktop app takes any non-empty
    // one, so with a relative one its entry is not found here.
    let data = match data_home.map(Path::new).filter(|data| data.is_absolute()) {
        Some(data) => data.to_path_buf(),
        None => home.join(".local").join("share"),
    };
    let target = PathBuf::from(exec_target(&read(&data.join("applications").join("harness.desktop"))?)?);
    (target.is_absolute() && is_file(&target)).then_some(target)
}

/// The launcher the desktop app's per-user install leaves in `<user programs>\Tim`, or `<user programs>\Harness` for
/// an install that has not moved to Tim yet (#5407): the shell's FOLDERID_UserProgramFiles, as Desktop's own installer
/// resolves it, else `%LOCALAPPDATA%\Programs`, each only when absolute.
pub fn windows_desktop_app(
    user_programs: Option<&Path>,
    local_app_data: Option<&OsStr>,
    is_file: &dyn Fn(&Path) -> bool,
) -> Option<PathBuf> {
    let programs = match user_programs {
        Some(programs) => programs.to_path_buf(),
        None => Path::new(local_app_data?).join("Programs"),
    };
    ["Tim", "Harness"]
        .into_iter()
        .map(|name| programs.join(name).join(format!("{name}.exe")))
        .find(|launcher| launcher.is_absolute() && is_file(launcher))
}

/// FOLDERID_UserProgramFiles, there or not yet, as Desktop's Harness.exe asks for it. Redirected on some managed PCs.
#[cfg(windows)]
fn user_programs() -> Option<PathBuf> {
    use std::os::windows::ffi::OsStringExt;
    use windows_sys::Win32::System::Com::CoTaskMemFree;
    use windows_sys::Win32::UI::Shell::{FOLDERID_UserProgramFiles, KF_FLAG_DONT_VERIFY, SHGetKnownFolderPath};
    let mut out = std::ptr::null_mut();
    // SAFETY: a known folder id and flags, no token, and `out` receives a string the shell allocates.
    let code = unsafe {
        SHGetKnownFolderPath(&FOLDERID_UserProgramFiles, KF_FLAG_DONT_VERIFY as u32, std::ptr::null_mut(), &mut out)
    };
    let path = (code >= 0 && !out.is_null()).then(|| {
        // SAFETY: on success `out` is a NUL-terminated string, read up to its NUL.
        let length = (0..).take_while(|&i| unsafe { *out.add(i) } != 0).count();
        PathBuf::from(std::ffi::OsString::from_wide(unsafe { std::slice::from_raw_parts(out, length) }))
    });
    // SAFETY: freed whatever the answer, once: the shell may allocate it on a failure too.
    unsafe { CoTaskMemFree(out.cast_const().cast()) };
    path
}

/// This OS's desktop app, installed; macOS finds it by its bundle instead.
pub fn desktop_app() -> Option<PathBuf> {
    let is_file = |path: &Path| path.is_file();
    match std::env::consts::OS {
        "linux" => {
            let read = |path: &Path| std::fs::read_to_string(path).ok();
            let data_home = std::env::var_os("XDG_DATA_HOME");
            linux_desktop_app(data_home.as_deref(), &std::env::home_dir()?, &read, &is_file)
        }
        #[cfg(windows)]
        "windows" => {
            windows_desktop_app(user_programs().as_deref(), std::env::var_os("LOCALAPPDATA").as_deref(), &is_file)
        }
        _ => None,
    }
}

/// The desktop app's executable, as its Linux and Windows packaging names it.
pub fn process_names(os: &str) -> &'static [&'static str] {
    match os {
        "linux" => &["harness"],
        "windows" => &["harness-desktop.exe"],
        _ => &[],
    }
}

/// Whether one of these executables, each with its user, is the desktop app of our own user: its file name, whole.
/// Another person's desktop app on the same machine is not ours. A user that cannot be read (Windows hides another
/// person's) is never taken for ours, and when ours cannot be read nothing counts, so the daemon starts.
pub fn running_among<T: PartialEq>(
    os: &str,
    own: Option<T>,
    mut processes: impl Iterator<Item = (String, Option<T>)>,
) -> bool {
    let Some(own) = own else {
        return false;
    };
    let names = process_names(os);
    // Windows paths may use either separator, and its file names ignore case.
    let windows = os == "windows";
    processes.any(|(exe, user)| {
        if user.as_ref() != Some(&own) {
            return false;
        }
        let file = if windows { exe.rsplit(['/', '\\']).next() } else { exe.rsplit('/').next() }.unwrap_or_default();
        names.iter().any(|name| if windows { name.eq_ignore_ascii_case(file) } else { *name == file })
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_names_come_from_the_desktop_packaging() {
        assert_eq!(process_names("linux"), &["harness"]);
        assert_eq!(process_names("windows"), &["harness-desktop.exe"]);
        assert!(process_names("macos").is_empty());
    }

    fn among(os: &str, exe: &str) -> bool {
        running_among(os, Some(1), std::iter::once((exe.to_string(), Some(1))))
    }

    #[test]
    fn only_our_own_users_desktop_app_counts() {
        // On a machine several people use, another person's desktop app must not keep this person's daemon from
        // starting; a user that cannot be read, theirs or ours, is never taken for ours.
        let with = |own: Option<u32>, user: Option<u32>| {
            [("windows", r"C:\x\harness-desktop.exe"), ("linux", "/opt/harness/harness")]
                .map(|(os, exe)| running_among(os, own, std::iter::once((exe.to_string(), user))))
        };
        assert_eq!(with(Some(1), Some(1)), [true; 2]);
        assert_eq!(with(Some(1), Some(2)), [false; 2]);
        assert_eq!(with(Some(1), None), [false; 2]);
        assert_eq!(with(None, Some(1)), [false; 2]);
        assert_eq!(with(None, None), [false; 2]);
    }

    #[test]
    fn a_name_matches_the_file_whole() {
        assert!(among("linux", "/opt/harness/harness"));
        for other in ["/usr/bin/node", "/x/harness-pty", "/x/harnessd", "/x/Harness"] {
            assert!(!among("linux", other), "{other}");
        }
        assert!(among("windows", r"C:\x\Harness-Desktop.exe"));
        assert!(!among("macos", "/Applications/Harness.app/Contents/MacOS/harness"));
        assert!(!among("macos", "harness"));
    }

    #[test]
    fn the_system_answers() {
        // Read-only lookups: either answer is right; the calls must return.
        let _ = SystemDesktopApp.installed();
        let _ = SystemDesktopApp.running();
    }

    // Unread, our own user or a process's file would let no desktop app count, and the daemon would start beside the
    // desktop app's own.
    #[cfg(not(target_os = "macos"))]
    #[test]
    fn our_own_process_is_read() {
        let system = process_table().expect("the process table");
        assert!(own_user(&system).is_some());
        let own = system.process(sysinfo::get_current_pid().expect("our own pid")).expect("our own process");
        assert!(own.exe().is_some());
    }

    fn entry(exec: &str) -> String {
        format!("[Desktop Entry]\nType=Application\nName=Tim\n{exec}\nTerminal=false\n")
    }

    #[test]
    fn an_entrys_exec_names_its_program() {
        assert_eq!(exec_target(&entry(r#"Exec="/a b/H.AppImage" %u"#)).as_deref(), Some("/a b/H.AppImage"));
        assert_eq!(exec_target(&entry("Exec=/a/H.AppImage %u")).as_deref(), Some("/a/H.AppImage"));
        assert_eq!(exec_target(&entry("Exec=/a/H.AppImage")).as_deref(), Some("/a/H.AppImage"));
        // Desktop puts a backslash before `"`, `` ` ``, `$` and `\` inside the quotes.
        let escaped = entry(r#"Exec="/a \"b\" \$c\\d/H.AppImage" %u"#);
        assert_eq!(exec_target(&escaped).as_deref(), Some(r#"/a "b" $c\d/H.AppImage"#));
        assert_eq!(exec_target(&entry(r#"Exec="/a b/H.AppImage %u"#)), None);
        assert_eq!(exec_target(&entry("TryExec=/a/H.AppImage")), None);
    }

    // Unix only: `/home/n` is not an absolute path on Windows.
    #[cfg(unix)]
    #[test]
    fn the_linux_desktop_app_is_its_entrys_appimage_while_it_is_on_disk() {
        let home = Path::new("/home/n");
        let image = "/home/n/My Apps/Harness.AppImage";
        let text = entry(r#"Exec="/home/n/My Apps/Harness.AppImage" %u"#);
        let at = |entry_path: &'static str, text: String| {
            move |path: &Path| (path == Path::new(entry_path)).then(|| text.clone())
        };
        let on_disk = |path: &Path| path == Path::new(image);
        let gone = |_: &Path| false;
        let found = Some(PathBuf::from(image));

        let local = at("/home/n/.local/share/applications/harness.desktop", text.clone());
        assert_eq!(linux_desktop_app(None, home, &local, &on_disk), found);
        assert_eq!(linux_desktop_app(None, home, &|_: &Path| None, &on_disk), None);
        assert_eq!(linux_desktop_app(None, home, &local, &gone), None);

        let xdg = at("/x/data/applications/harness.desktop", text.clone());
        assert_eq!(linux_desktop_app(Some(OsStr::new("/x/data")), home, &xdg, &on_disk), found);
        // A relative XDG_DATA_HOME is invalid by the base directory spec: the default stands.
        assert_eq!(linux_desktop_app(Some(OsStr::new("x/data")), home, &local, &on_disk), found);
        assert_eq!(linux_desktop_app(Some(OsStr::new("")), home, &local, &on_disk), found);

        let relative = at("/home/n/.local/share/applications/harness.desktop", entry("Exec=Harness.AppImage %u"));
        assert_eq!(linux_desktop_app(None, home, &relative, &|_: &Path| true), None);
    }

    #[test]
    fn the_windows_desktop_app_is_its_launcher_in_the_shells_user_programs_folder() {
        // Absolute on each OS the test runs on.
        let (programs, local) = (std::env::temp_dir().join("Redirected"), std::env::temp_dir().join("Local"));
        let launcher = |folder: &Path| folder.join("Tim").join("Tim.exe");
        let there = |path: &Path| path == launcher(&programs) || path == launcher(&local.join("Programs"));
        let found = |programs: Option<&Path>, local: Option<&OsStr>| windows_desktop_app(programs, local, &there);
        // FOLDERID_UserProgramFiles, which a managed PC may redirect away from LOCALAPPDATA.
        assert_eq!(found(Some(&programs), Some(local.as_os_str())), Some(launcher(&programs)));
        // `%LOCALAPPDATA%\Programs` only when the shell names no folder.
        assert_eq!(found(None, Some(local.as_os_str())), Some(launcher(&local.join("Programs"))));
        assert_eq!(windows_desktop_app(Some(&programs), Some(local.as_os_str()), &|_: &Path| false), None);
        // A relative folder would be under the app's working folder.
        for relative in [None, Some(OsStr::new("")), Some(OsStr::new(r"AppData\Local"))] {
            assert_eq!(windows_desktop_app(Some(Path::new("Programs")), relative, &|_: &Path| true), None);
        }
    }

    #[test]
    fn the_windows_desktop_app_is_tims_launcher_first_then_the_harness_one_of_an_install_not_moved_yet() {
        let programs = std::env::temp_dir().join("Programs");
        let (tim, harness) = (programs.join("Tim").join("Tim.exe"), programs.join("Harness").join("Harness.exe"));
        let found = |there: &dyn Fn(&Path) -> bool| windows_desktop_app(Some(&programs), None, there);
        assert_eq!(found(&|path: &Path| path == harness), Some(harness.clone()));
        assert_eq!(found(&|path: &Path| path == tim || path == harness), Some(tim.clone()));
    }
}
