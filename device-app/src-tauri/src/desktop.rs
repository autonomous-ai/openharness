//! The desktop app: whether it runs.

pub const DESKTOP_BUNDLE_ID: &str = "ai.autonomous.harness";

/// On macOS an AppKit lookup: the caller reads it on the main thread.
pub trait DesktopApp: Send + Sync {
    fn running(&self) -> bool;
}

pub struct SystemDesktopApp;

#[cfg(target_os = "macos")]
impl DesktopApp for SystemDesktopApp {
    fn running(&self) -> bool {
        let id = objc2_foundation::NSString::from_str(DESKTOP_BUNDLE_ID);
        !objc2_app_kit::NSRunningApplication::runningApplicationsWithBundleIdentifier(&id).is_empty()
    }
}

#[cfg(not(target_os = "macos"))]
impl DesktopApp for SystemDesktopApp {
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
        // A read-only lookup: either answer is right; the call must return.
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
}
