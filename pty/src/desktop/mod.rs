//! `Tim.exe`, the launcher of the desktop app, Tim, on Windows (desktop spec section 3). It is the one program the
//! Start Menu shortcut, the `harness://` key and the uninstall entry name, so an update, which swaps the app's
//! version folder, never breaks any of them:
//!
//! ```text
//! %LOCALAPPDATA%\Programs\Tim\
//!   Tim.exe   Tim.ico   current   previous   app\<ver>\   launch.log   launch-state.json
//! ```
//!
//! An install from before the app was Tim is `Programs\Harness` with `Harness.exe` and `Harness.ico` ([LEGACY]); it
//! moves to `Programs\Tim` (legacy.rs).
//!
//! - no arguments, or a `harness://` link: start `app\<current>\harness-desktop.exe` with the same arguments, then
//!   exit (`launch`). `--wait-pid <pid>` first waits for that process to end: the updater and the self-install pass
//!   the app they are replacing, which still holds the single-instance mutex.
//! - `--install [--wait-pid <pid>]`, run from an extracted zip: install that zip's version (`install`).
//! - `--uninstall`, from Settings ▸ Apps (`uninstall`).
//! - `--version`.
//!
//! It is a GUI-subsystem program, so nothing it does opens a console window, and it says what went wrong in a message
//! box and in `launch.log`. It builds and runs on Unix too, where the launch path starts the app with `Command` and
//! the Windows-only steps (registry, Start Menu, windows) are absent, so `cargo test` covers the rest everywhere.

use std::ffi::OsString;
use std::path::{Path, PathBuf};

pub mod install;
pub mod launch;
pub mod legacy;
pub mod pointer;
pub mod registry;
pub mod rollback;
pub mod shortcut;
pub mod system;
pub mod uninstall;
#[cfg(windows)]
pub mod win;

/// The Flutter app in each version folder (`BINARY_NAME`, desktop/windows/CMakeLists.txt).
pub const APP_EXE: &str = "harness-desktop.exe";

/// What an install's files are called: the install folder under the user's programs, this program, the icon the
/// shortcut and the uninstall entry show beside it (the launcher has no icon resource), and the Start Menu
/// shortcut.
#[derive(Debug, PartialEq, Eq)]
pub struct Names {
    pub folder: &'static str,
    pub launcher: &'static str,
    pub icon: &'static str,
    pub link: &'static str,
}

/// An install's names: what `--install` writes.
pub const NAMES: Names = Names {
    folder: "Tim",
    launcher: "Tim.exe",
    icon: "Tim.ico",
    link: "Tim.lnk",
};

/// An install's names from before the app was Tim (#5407). An install with them moves to [NAMES] (legacy.rs), and
/// a zip or folder with them still installs.
pub const LEGACY: Names = Names {
    folder: "Harness",
    launcher: "Harness.exe",
    icon: "Harness.ico",
    link: "Harness.lnk",
};

/// The names of the launcher in [root]: Tim's when it has `Tim.exe`, the legacy ones when it has only
/// `Harness.exe`, and Tim's when it has neither.
pub fn names_in(root: &Path) -> &'static Names {
    let has = |name: &str| std::fs::symlink_metadata(root.join(name)).is_ok_and(|meta| meta.is_file());
    if !has(NAMES.launcher) && has(LEGACY.launcher) {
        &LEGACY
    } else {
        &NAMES
    }
}

/// The launcher in [root], as [names_in] names it.
pub fn launcher_in(root: &Path) -> PathBuf {
    root.join(names_in(root).launcher)
}

/// The version folders.
pub const APP_DIR: &str = "app";
/// What the app writes in its version folder once its first frame is drawn (desktop/lib/update/started_marker.dart).
pub const STARTED_MARKER: &str = ".started";
pub const AUMID: &str = "Autonomous.Harness";
/// The app's name where a person reads it: Settings ▸ Apps, the shortcut's description, the `harness://` key's
/// name and the launcher's messages.
pub const DISPLAY_NAME: &str = "Tim";
pub const PUBLISHER: &str = "Autonomous";

pub const INSTALL_ROOT_ENV: &str = "HARNESS_DESKTOP_INSTALL_ROOT";
pub const PROGRAMS_DIR_ENV: &str = "HARNESS_DESKTOP_PROGRAMS_DIR";
pub const REGISTRY_ROOT_ENV: &str = "HARNESS_DESKTOP_REGISTRY_ROOT";

pub const EXIT_OK: i32 = 0;
pub const EXIT_FAILED: i32 = 1;
pub const EXIT_USAGE: i32 = 2;
pub const EXIT_BROKEN: i32 = 3;
pub const EXIT_SPAWN: i32 = 4;

pub const USAGE: &str = "usage: Tim.exe [--wait-pid <pid>] [<harness:// link>...] | --install [--wait-pid <pid>] | --finish-move | --uninstall | --version";

#[derive(Debug, PartialEq, Eq)]
pub enum Command {
    Launch {
        wait_pid: Option<u32>,
        args: Vec<OsString>,
    },
    Install {
        wait_pid: Option<u32>,
    },
    /// The app, once it has drawn a window from the Tim install, has the legacy install beside it handed over
    /// (legacy.rs).
    FinishMove,
    Uninstall,
    Version,
}

fn pid_after(args: &[OsString], at: usize) -> Result<u32, String> {
    args.get(at)
        .and_then(|value| value.to_str())
        .and_then(|value| value.parse::<u32>().ok())
        .filter(|&pid| pid > 0)
        .ok_or_else(|| format!("--wait-pid needs a process id\n{USAGE}"))
}

/// Only the first word can be one of this program's own options. A `harness://` link is whatever the shell passes
/// as `%1` and always begins with the scheme, so no link reads as `--uninstall`.
pub fn parse(args: &[OsString]) -> Result<Command, String> {
    match args.first().and_then(|first| first.to_str()) {
        Some("--version") if args.len() == 1 => Ok(Command::Version),
        Some("--uninstall") if args.len() == 1 => Ok(Command::Uninstall),
        Some("--finish-move") if args.len() == 1 => Ok(Command::FinishMove),
        Some("--install") => match args.len() {
            1 => Ok(Command::Install { wait_pid: None }),
            3 if args[1] == "--wait-pid" => Ok(Command::Install {
                wait_pid: Some(pid_after(args, 2)?),
            }),
            _ => Err(format!("unexpected arguments after --install\n{USAGE}")),
        },
        Some("--version" | "--uninstall" | "--finish-move") => {
            Err(format!("unexpected arguments after {:?}\n{USAGE}", args[0]))
        }
        Some("--wait-pid") => Ok(Command::Launch {
            wait_pid: Some(pid_after(args, 1)?),
            args: args[2..].to_vec(),
        }),
        _ => Ok(Command::Launch {
            wait_pid: None,
            args: args.to_vec(),
        }),
    }
}

/// The message for the first of the folder overrides that is not a full path on this computer, on Windows
/// (`crate::local_path`); [windows] is `cfg!(windows)` but in the tests.
pub fn refused_override(env: impl Fn(&str) -> Option<OsString>, windows: bool) -> Option<String> {
    [INSTALL_ROOT_ENV, PROGRAMS_DIR_ENV].into_iter().find_map(|key| {
        let value = env(key).filter(|value| !value.is_empty())?;
        let refused = value.to_str().map_or(windows, |text| crate::local_path::refused_on(text, windows));
        refused.then(|| crate::local_path::refusal(key))
    })
}

/// The folder this program runs from: the root it launches from, unless [INSTALL_ROOT_ENV] names another (tests).
pub fn launch_root(own_exe: &Path, env: impl Fn(&str) -> Option<OsString>) -> Option<PathBuf> {
    if let Some(root) = env(INSTALL_ROOT_ENV).filter(|root| !root.is_empty()) {
        return std::path::absolute(root).ok();
    }
    own_exe
        .parent()
        .filter(|dir| !dir.as_os_str().is_empty())
        .map(Path::to_path_buf)
}

/// The folders and the registry root an install and an uninstall use. Each comes from a known folder, never from a
/// hard-coded path or `%LOCALAPPDATA%` text, so a redirected Start Menu or profile is followed (Review Focus 5), and
/// each has an override for the tests (they never write the real Start Menu, `harness://` key or uninstall entry).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Paths {
    /// The folder this launcher runs from: an extracted zip, the install, or a legacy install handing itself over.
    pub own: PathBuf,
    /// `<FOLDERID_UserProgramFiles>\Tim` (`%LOCALAPPDATA%\Programs\Tim`), or [INSTALL_ROOT_ENV].
    pub install: PathBuf,
    /// `FOLDERID_Programs`, the Start Menu's Programs folder, or [PROGRAMS_DIR_ENV].
    pub programs: PathBuf,
    /// The HKCU subkey that stands for `Software`, or [REGISTRY_ROOT_ENV].
    pub registry: String,
    /// The profile the app keeps `.harness\desktop-app*` in: `USERPROFILE`, as the app's `homeDir()` reads it, then
    /// `FOLDERID_Profile` (`HOME` off Windows).
    pub profile: PathBuf,
    /// Besides [programs](Paths::programs), where a person keeps shortcuts a move repoints (legacy.rs): the
    /// taskbar's and Start's pinned folders, and the Desktop. None with the tests' overrides.
    pub pinned: Vec<PathBuf>,
    pub desktop: Option<PathBuf>,
}

/// The known folders [Paths] asks for.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum KnownFolder {
    UserProgramFiles,
    Programs,
    Profile,
    Desktop,
    RoamingAppData,
}

/// Under `FOLDERID_RoamingAppData`: where Windows keeps the shortcuts a person pinned to the taskbar (`TaskBar`)
/// and, on Windows 10, to Start (`StartMenu`).
pub const PINNED: &str = r"Microsoft\Internet Explorer\Quick Launch\User Pinned";

/// A registry override is a relative HKCU path: no leading, trailing or doubled backslash, and no `/`.
pub fn valid_registry_root(value: &str) -> bool {
    !value.is_empty()
        && !value.contains('/')
        && value
            .split('\\')
            .all(|part| !part.is_empty() && part != "..")
}

impl Paths {
    pub fn resolve(
        own_exe: &Path,
        env: impl Fn(&str) -> Option<OsString>,
        known: impl Fn(KnownFolder) -> Option<PathBuf>,
    ) -> Result<Paths, String> {
        if let Some(refusal) = refused_override(&env, cfg!(windows)) {
            return Err(refusal);
        }
        let set = |key: &str| env(key).filter(|value| !value.is_empty());
        // A test's install root never comes with the real Start Menu or registry.
        if set(INSTALL_ROOT_ENV).is_some()
            && (set(PROGRAMS_DIR_ENV).is_none() || set(REGISTRY_ROOT_ENV).is_none())
        {
            return Err(format!(
                "{INSTALL_ROOT_ENV} needs {PROGRAMS_DIR_ENV} and {REGISTRY_ROOT_ENV} as well"
            ));
        }
        let own = own_exe
            .parent()
            .map(Path::to_path_buf)
            .ok_or("the launcher does not know its own folder")?;
        let install = match set(INSTALL_ROOT_ENV) {
            Some(root) => PathBuf::from(root),
            None => known(KnownFolder::UserProgramFiles)
                .ok_or("Windows did not say where your programs go")?
                .join(NAMES.folder),
        };
        // A folder Windows does not name is one fewer place to look in, never a failure.
        let tests = set(INSTALL_ROOT_ENV).is_some();
        let pinned = known(KnownFolder::RoamingAppData)
            .filter(|roaming| !tests && roaming.is_absolute())
            .map(|roaming| {
                let pinned = PINNED.split('\\').fold(roaming, |path, part| path.join(part));
                vec![pinned.join("TaskBar"), pinned.join("StartMenu")]
            })
            .unwrap_or_default();
        let desktop = known(KnownFolder::Desktop).filter(|desktop| !tests && desktop.is_absolute());
        let programs = match set(PROGRAMS_DIR_ENV) {
            Some(dir) => PathBuf::from(dir),
            None => {
                known(KnownFolder::Programs).ok_or("Windows did not say where the Start Menu is")?
            }
        };
        let registry = match set(REGISTRY_ROOT_ENV) {
            Some(root) => {
                let root = root
                    .into_string()
                    .map_err(|_| format!("{REGISTRY_ROOT_ENV} is not text"))?;
                if !valid_registry_root(&root) {
                    return Err(format!(
                        "{REGISTRY_ROOT_ENV} {root:?} is not a registry path under HKEY_CURRENT_USER"
                    ));
                }
                root
            }
            None => "Software".to_owned(),
        };
        let profile = set("USERPROFILE")
            .map(PathBuf::from)
            .or_else(|| known(KnownFolder::Profile))
            .or_else(|| set("HOME").filter(|_| !cfg!(windows)).map(PathBuf::from))
            .ok_or("Windows did not say where your profile is")?;
        for (name, path) in [
            ("the install folder", &install),
            ("the Start Menu folder", &programs),
            ("the profile", &profile),
        ] {
            if !path.is_absolute() {
                return Err(format!("{name} {} is not a full path", path.display()));
            }
        }
        Ok(Paths {
            own,
            install,
            programs,
            registry,
            profile,
            pinned,
            desktop,
        })
    }

    /// This computer's, for the running program.
    pub fn current() -> Result<Paths, String> {
        let exe = std::env::current_exe()
            .map_err(|err| format!("the launcher does not know its own path: {err}"))?;
        #[cfg(windows)]
        let known = win::known_folder;
        #[cfg(not(windows))]
        let known = |_: KnownFolder| None;
        Paths::resolve(&exe, |key| std::env::var_os(key), known)
    }

    pub fn launcher(&self) -> PathBuf {
        self.install.join(NAMES.launcher)
    }

    pub fn shortcut(&self) -> PathBuf {
        self.programs.join(NAMES.link)
    }

    /// The install from before the app was Tim, beside a `Tim` install: `<FOLDERID_UserProgramFiles>\Harness`.
    pub fn legacy(&self) -> Option<PathBuf> {
        self.install
            .file_name()
            .is_some_and(|name| name.eq_ignore_ascii_case(NAMES.folder))
            .then(|| self.install.with_file_name(LEGACY.folder))
    }

    /// Whether this launcher is the installed one.
    pub fn running_installed(&self) -> bool {
        same_folder(&self.own, &self.install)
    }
}

/// Two folders compared as Windows does: resolved when they exist (8.3 names, links), and without case.
pub fn same_folder(a: &Path, b: &Path) -> bool {
    let plain = |path: &Path| {
        let resolved = std::fs::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
        let text = resolved.to_string_lossy().into_owned();
        let text = text
            .strip_prefix(r"\\?\")
            .map(str::to_owned)
            .unwrap_or(text);
        text.trim_end_matches(['\\', '/']).to_lowercase()
    };
    plain(a) == plain(b)
}

/// Dispatch only after waiting, and only the launcher of the install that owns the entry points heals its protocol:
/// the Tim install's, or a legacy install's that never moved (legacy.rs).
fn launch_from(
    root: &Path,
    paths: Option<&Paths>,
    wait_pid: Option<u32>,
    args: &[OsString],
    system: &mut impl system::System,
) -> i32 {
    if !launch::wait_before_launch(root, wait_pid, system) {
        return EXIT_FAILED;
    }
    let heal = paths.filter(|p| {
        legacy::entry_points(p).is_some_and(|owner| same_folder(&p.own, &owner) && same_folder(root, &owner))
    });
    // Mid-move, the legacy app forwards its start to an open Tim and ends before drawing a window.
    let mid_move = paths.is_some_and(|p| {
        legacy::moving(p) && same_folder(root, &p.own) && p.launcher().is_file()
    });
    launch::run_after_wait(
        root,
        args,
        heal.map(|p| p.registry.as_str()),
        !mid_move,
        system,
    )
}

/// The message for a launcher that cannot tell where it is, by the name it runs as.
fn no_folder(exe: Option<&Path>) -> String {
    let name = exe
        .and_then(Path::file_name)
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| NAMES.launcher.to_owned());
    format!("{name} does not know its own folder.")
}

/// The program: see the module comment.
pub fn run(args: Vec<OsString>) -> i32 {
    let command = match parse(&args) {
        Ok(command) => command,
        Err(err) => {
            system::say(&err);
            return EXIT_USAGE;
        }
    };
    match command {
        Command::Version => {
            println!("{}", env!("CARGO_PKG_VERSION"));
            EXIT_OK
        }
        Command::Launch { wait_pid, args } => {
            if let Some(refusal) = refused_override(|key| std::env::var_os(key), cfg!(windows)) {
                system::say(&refusal);
                return EXIT_BROKEN;
            }
            let exe = std::env::current_exe().ok();
            let Some(root) = exe
                .as_deref()
                .and_then(|exe| launch_root(exe, |key| std::env::var_os(key)))
            else {
                system::say(&no_folder(exe.as_deref()));
                return EXIT_BROKEN;
            };
            // Path discovery is optional for a portable/off-Windows launch, but an
            // explicit invalid override must never silently become a launch target.
            let explicit = [INSTALL_ROOT_ENV, PROGRAMS_DIR_ENV, REGISTRY_ROOT_ENV]
                .iter()
                .any(|key| std::env::var_os(key).is_some_and(|value| !value.is_empty()));
            let paths = match Paths::current() {
                Ok(paths) => Some(paths),
                Err(error) if explicit => {
                    system::say(&format!("Tim could not start: {error}."));
                    return EXIT_FAILED;
                }
                Err(_) => None,
            };
            launch_from(
                &root,
                paths.as_ref(),
                wait_pid,
                &args,
                &mut system::Real::default(),
            )
        }
        Command::Install { wait_pid } => match Paths::current() {
            Ok(paths) => install::main(&paths, wait_pid, &mut system::Real::default()),
            Err(error) => {
                system::say(&format!("Tim could not install itself: {error}."));
                EXIT_FAILED
            }
        },
        // In the background, from the app: what goes wrong goes to launch.log, and the next start tries again.
        Command::FinishMove => match Paths::current() {
            Ok(paths) => legacy::finish(&paths, &mut system::Real::default()),
            Err(_) => EXIT_FAILED,
        },
        Command::Uninstall => match Paths::current() {
            Ok(paths) => uninstall::main(&paths, &mut system::Real::default()),
            Err(err) => {
                system::say(&format!("Tim could not uninstall itself: {err}."));
                EXIT_FAILED
            }
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn os(args: &[&str]) -> Vec<OsString> {
        args.iter().map(OsString::from).collect()
    }

    #[test]
    fn parses_each_form_and_passes_a_link_through() {
        assert_eq!(
            parse(&os(&[])).unwrap(),
            Command::Launch {
                wait_pid: None,
                args: vec![]
            }
        );
        assert_eq!(
            parse(&os(&["harness://notification/m/a"])).unwrap(),
            Command::Launch {
                wait_pid: None,
                args: os(&["harness://notification/m/a"])
            }
        );
        assert_eq!(
            parse(&os(&["--wait-pid", "42", "harness://x"])).unwrap(),
            Command::Launch {
                wait_pid: Some(42),
                args: os(&["harness://x"])
            }
        );
        assert_eq!(
            parse(&os(&["--install"])).unwrap(),
            Command::Install { wait_pid: None }
        );
        assert_eq!(
            parse(&os(&["--install", "--wait-pid", "7"])).unwrap(),
            Command::Install { wait_pid: Some(7) }
        );
        assert_eq!(parse(&os(&["--uninstall"])).unwrap(), Command::Uninstall);
        assert_eq!(parse(&os(&["--version"])).unwrap(), Command::Version);
        assert_eq!(
            parse(&os(&["--finish-move"])).unwrap(),
            Command::FinishMove
        );
        assert!(parse(&os(&["--finish-move", "x"])).is_err());
    }

    #[test]
    fn an_option_counts_only_as_the_first_word() {
        // What a link to `harness:--uninstall` would hand over: one argument, the whole link.
        assert_eq!(
            parse(&os(&["harness:--uninstall"])).unwrap(),
            Command::Launch {
                wait_pid: None,
                args: os(&["harness:--uninstall"])
            }
        );
        assert_eq!(
            parse(&os(&["harness://x", "--uninstall"])).unwrap(),
            Command::Launch {
                wait_pid: None,
                args: os(&["harness://x", "--uninstall"])
            }
        );
    }

    #[test]
    fn refuses_a_malformed_option() {
        assert!(
            parse(&os(&["--wait-pid"]))
                .unwrap_err()
                .contains("needs a process id")
        );
        assert!(
            parse(&os(&["--wait-pid", "0"]))
                .unwrap_err()
                .contains("needs a process id")
        );
        assert!(
            parse(&os(&["--wait-pid", "x"]))
                .unwrap_err()
                .contains("needs a process id")
        );
        assert!(
            parse(&os(&["--install", "--wait-pid"]))
                .unwrap_err()
                .contains("unexpected arguments")
        );
        assert!(
            parse(&os(&["--install", "extra"]))
                .unwrap_err()
                .contains("unexpected arguments")
        );
        assert!(
            parse(&os(&["--uninstall", "now"]))
                .unwrap_err()
                .contains("unexpected arguments")
        );
    }

    #[test]
    fn the_launch_root_is_the_programs_folder_unless_the_tests_name_one() {
        // Use an actual absolute temp path: /T is drive-relative on Windows and
        // becomes <current-drive>:\T when the override is made absolute.
        let dir = tempfile::tempdir().unwrap();
        let exe = dir.path().join("Harness.exe");
        assert_eq!(launch_root(&exe, |_| None), Some(dir.path().to_path_buf()));
        let overridden = dir.path().join("override");
        let env =
            |key: &str| (key == INSTALL_ROOT_ENV).then(|| overridden.clone().into_os_string());
        assert_eq!(launch_root(&exe, env), Some(overridden.clone()));
        let empty = |key: &str| (key == INSTALL_ROOT_ENV).then(OsString::new);
        assert_eq!(launch_root(&exe, empty), Some(dir.path().to_path_buf()));
        assert_eq!(launch_root(Path::new("Harness.exe"), |_| None), None);
    }
    /// A full path on this OS: `C:\<path>` on Windows, `/<path>` elsewhere.
    fn at(path: &str) -> PathBuf {
        Path::new(if cfg!(windows) { "C:\\" } else { "/" }).join(path)
    }

    fn known(folder: KnownFolder) -> Option<PathBuf> {
        Some(at(match folder {
            KnownFolder::UserProgramFiles => "K/Programs",
            KnownFolder::Programs => "K/Start Menu/Programs",
            KnownFolder::Profile => "K/Profile",
            KnownFolder::Desktop => "K/Desktop",
            KnownFolder::RoamingAppData => "K/Roaming",
        }))
    }

    #[test]
    fn paths_come_from_the_known_folders() {
        let paths = Paths::resolve(&at("zip/Harness.exe"), |_| None, known).unwrap();
        let pinned = at("K/Roaming/Microsoft/Internet Explorer/Quick Launch/User Pinned");
        assert_eq!(
            paths,
            Paths {
                own: at("zip"),
                install: at("K/Programs").join("Tim"),
                programs: at("K/Start Menu/Programs"),
                registry: "Software".to_owned(),
                profile: at("K/Profile"),
                pinned: vec![pinned.join("TaskBar"), pinned.join("StartMenu")],
                desktop: Some(at("K/Desktop")),
            }
        );
        assert_eq!(
            paths.launcher(),
            at("K/Programs").join("Tim").join("Tim.exe")
        );
        assert_eq!(
            paths.shortcut(),
            at("K/Start Menu/Programs").join("Tim.lnk")
        );
        assert_eq!(paths.legacy(), Some(at("K/Programs").join("Harness")));
    }

    #[test]
    fn only_a_tim_install_has_a_legacy_harness_beside_it() {
        let env = |key: &str| {
            Some(
                at(match key {
                    INSTALL_ROOT_ENV => "T/Harness",
                    PROGRAMS_DIR_ENV => "T/Programs",
                    REGISTRY_ROOT_ENV => return Some(OsString::from(r"Software\HarnessTest\1")),
                    _ => return None,
                })
                .into_os_string(),
            )
        };
        let paths = Paths::resolve(&at("zip/Harness.exe"), env, known).unwrap();
        assert_eq!(paths.legacy(), None);
        assert!(
            paths.pinned.is_empty() && paths.desktop.is_none(),
            "a test's install never reaches the person's Desktop or taskbar"
        );
        let paths = Paths {
            install: at("T/Tim"),
            ..paths
        };
        assert_eq!(paths.legacy(), Some(at("T/Harness")));
    }

    #[test]
    fn the_launcher_in_a_folder_is_tims_then_the_legacy_one() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(names_in(dir.path()), &NAMES);
        assert_eq!(launcher_in(dir.path()), dir.path().join("Tim.exe"));
        std::fs::write(dir.path().join("Harness.exe"), b"").unwrap();
        assert_eq!(names_in(dir.path()), &LEGACY);
        assert_eq!(launcher_in(dir.path()), dir.path().join("Harness.exe"));
        std::fs::write(dir.path().join("Tim.exe"), b"").unwrap();
        assert_eq!(names_in(dir.path()), &NAMES);
        assert_eq!(
            (NAMES.folder, NAMES.launcher, NAMES.icon, NAMES.link),
            ("Tim", "Tim.exe", "Tim.ico", "Tim.lnk")
        );
        assert_eq!(
            (LEGACY.folder, LEGACY.launcher, LEGACY.icon, LEGACY.link),
            ("Harness", "Harness.exe", "Harness.ico", "Harness.lnk")
        );
    }

    #[test]
    fn the_tests_overrides_win_and_userprofile_comes_before_the_known_profile() {
        let env = |key: &str| {
            Some(
                at(match key {
                    INSTALL_ROOT_ENV => "T/Harness",
                    PROGRAMS_DIR_ENV => "T/Programs",
                    "USERPROFILE" => "T/Nguyễn Văn A'",
                    REGISTRY_ROOT_ENV => return Some(OsString::from(r"Software\HarnessTest\1")),
                    _ => return None,
                })
                .into_os_string(),
            )
        };
        let paths = Paths::resolve(&at("zip/Harness.exe"), env, known).unwrap();
        assert_eq!(paths.install, at("T/Harness"));
        assert_eq!(paths.programs, at("T/Programs"));
        assert_eq!(paths.registry, r"Software\HarnessTest\1");
        assert_eq!(paths.profile, at("T/Nguyễn Văn A'"));
    }

    #[test]
    fn refuses_a_folder_override_off_this_computer_on_windows() {
        let env = |share: &'static str| {
            move |key: &str| (key == share).then(|| OsString::from(r"\\host\share\Harness"))
        };
        assert_eq!(
            refused_override(env(INSTALL_ROOT_ENV), true),
            Some(format!("{INSTALL_ROOT_ENV} must be a full path on this computer."))
        );
        assert_eq!(
            refused_override(env(PROGRAMS_DIR_ENV), true),
            Some(format!("{PROGRAMS_DIR_ENV} must be a full path on this computer."))
        );
        assert_eq!(refused_override(env(INSTALL_ROOT_ENV), false), None);
        let local = |key: &str| (key == INSTALL_ROOT_ENV).then(|| OsString::from(r"C:\T\Harness"));
        assert_eq!(refused_override(local, true), None);
    }

    #[test]
    fn refuses_a_registry_override_that_is_not_a_relative_key_and_a_relative_folder() {
        for bad in [
            "",
            r"\Software",
            r"Software\",
            r"Software\\X",
            "Software/X",
            r"Software\..\X",
        ] {
            assert!(!valid_registry_root(bad), "{bad:?}");
        }
        let env = |key: &str| (key == REGISTRY_ROOT_ENV).then(|| OsString::from(r"\Software"));
        assert!(
            Paths::resolve(&at("zip/Harness.exe"), env, known)
                .unwrap_err()
                .contains("not a registry path")
        );
        let env = |key: &str| (key == PROGRAMS_DIR_ENV).then(|| OsString::from("relative"));
        assert!(
            Paths::resolve(&at("zip/Harness.exe"), env, known)
                .unwrap_err()
                .contains("not a full path")
        );
        // The tests' install root alone would reach the real Start Menu and registry.
        let env = |key: &str| (key == INSTALL_ROOT_ENV).then(|| at("T/Harness").into_os_string());
        assert!(
            Paths::resolve(&at("zip/Harness.exe"), env, known)
                .unwrap_err()
                .contains("needs")
        );
        assert!(Paths::resolve(&at("zip/Harness.exe"), |_| None, |_| None).is_err());
    }

    #[test]
    fn folders_compare_without_case_and_trailing_separators() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("Harness");
        std::fs::create_dir(&path).unwrap();
        let mut trailing = path.clone().into_os_string();
        trailing.push(std::path::MAIN_SEPARATOR_STR);
        assert!(same_folder(&path, Path::new(&trailing)));
        assert!(same_folder(
            Path::new("/X/Harness"),
            Path::new("/x/harness/")
        ));
        assert!(!same_folder(
            Path::new("/X/Harness"),
            Path::new("/X/Harness2")
        ));
    }
    #[test]
    fn only_the_actual_installed_launcher_heals_after_a_successful_wait() {
        let dir = tempfile::tempdir().unwrap();
        let install = dir.path().join("Harness");
        std::fs::create_dir_all(install.join("app/1.2.3")).unwrap();
        std::fs::write(install.join("app/1.2.3").join(APP_EXE), b"app").unwrap();
        pointer::write(&install.join("current"), "1.2.3").unwrap();
        let mut paths = Paths {
            own: dir.path().join("zip"),
            install: install.clone(),
            programs: dir.path().join("programs"),
            registry: r"Software\HarnessTest\dispatch".into(),
            profile: dir.path().to_owned(),
            pinned: Vec::new(),
            desktop: None,
        };
        let mut system = system::Fake::default();
        assert_eq!(
            launch_from(&install, Some(&paths), None, &[], &mut system),
            EXIT_OK
        );
        assert_eq!(
            system.writes, 0,
            "a zip with a root override cannot acquire the scheme"
        );
        paths.own = install.clone();
        let mut system = system::Fake {
            fail_wait: Some(std::io::ErrorKind::TimedOut),
            ..Default::default()
        };
        assert_eq!(
            launch_from(&install, Some(&paths), Some(77), &[], &mut system),
            EXIT_FAILED
        );
        assert_eq!(system.waited, vec![77]);
        assert_eq!(system.writes, 0);
        assert_eq!(system.reads, 0);
        assert!(system.started.is_empty());
        system.fail_wait = None;
        assert_eq!(
            launch_from(&install, Some(&paths), Some(78), &[], &mut system),
            EXIT_OK
        );
        assert_eq!(
            system.waited,
            vec![77, 78],
            "the successful wait is not repeated"
        );
        assert_eq!(system.writes, 1);
        let key = (
            paths.registry.clone(),
            r"Classes\harness\shell\open\command".into(),
            String::new(),
        );
        assert_eq!(
            system.values.get(&key),
            Some(&OsString::from(format!(
                "\"{}\" \"%1\"",
                paths.launcher().display()
            )))
        );
        let reads = system.reads;
        assert_eq!(
            launch_from(&install, Some(&paths), None, &[], &mut system),
            EXIT_OK
        );
        assert_eq!(system.writes, 1);
        assert_eq!(
            system.reads,
            reads + 2,
            "the protocol and installed version are checked"
        );
        let another_root = dir.path().join("another");
        launch_from(&another_root, Some(&paths), None, &[], &mut system);
        assert_eq!(
            system.reads,
            reads + 2,
            "an overridden launch elsewhere does not heal"
        );
    }

    #[test]
    fn an_updated_installed_launcher_refreshes_settings_display_version() {
        let dir = tempfile::tempdir().unwrap();
        let install = dir.path().join("Harness");
        std::fs::create_dir_all(install.join("app/1.0.1")).unwrap();
        std::fs::write(install.join("app/1.0.1").join(APP_EXE), b"app").unwrap();
        pointer::write(&install.join("current"), "1.0.1").unwrap();
        std::fs::write(install.join("app/1.0.1/.started"), b"").unwrap();
        let paths = Paths {
            own: install.clone(),
            install: install.clone(),
            programs: dir.path().join("programs"),
            registry: r"Software\HarnessTest\update".into(),
            profile: dir.path().to_owned(),
            pinned: Vec::new(),
            desktop: None,
        };
        let display_version = (
            paths.registry.clone(),
            registry::UNINSTALL_KEY.to_owned(),
            "DisplayVersion".to_owned(),
        );
        let uninstall_string = (
            paths.registry.clone(),
            registry::UNINSTALL_KEY.to_owned(),
            "UninstallString".to_owned(),
        );
        let mut system = system::Fake::default();
        system
            .values
            .insert(display_version.clone(), "1.0.0".into());
        system.values.insert(
            uninstall_string.clone(),
            "keep existing uninstall command".into(),
        );

        assert_eq!(
            launch_from(&install, Some(&paths), None, &[], &mut system),
            EXIT_OK
        );
        assert_eq!(
            system.values.get(&display_version),
            Some(&OsString::from("1.0.1"))
        );
        assert_eq!(
            system.values.get(&uninstall_string),
            Some(&OsString::from("keep existing uninstall command"))
        );
    }

    /// An install of ours at [root]: its launcher, `current` and the version's app.
    fn our_install(root: &Path, launcher: &str) {
        std::fs::create_dir_all(root.join("app/1.0.0")).unwrap();
        std::fs::write(root.join("app/1.0.0").join(APP_EXE), b"app").unwrap();
        std::fs::write(root.join(launcher), b"launcher").unwrap();
        pointer::write(&root.join("current"), "1.0.0").unwrap();
    }

    #[test]
    fn a_launcher_lost_says_the_name_it_runs_as() {
        assert_eq!(
            no_folder(Some(&at("P/Harness/Harness.exe"))),
            "Harness.exe does not know its own folder."
        );
        assert_eq!(
            no_folder(Some(&at("P/Tim/Tim.exe"))),
            "Tim.exe does not know its own folder."
        );
        assert_eq!(no_folder(None), "Tim.exe does not know its own folder.");
    }

    #[test]
    fn a_start_from_the_legacy_install_mid_move_is_not_counted_against_it() {
        let dir = tempfile::tempdir().unwrap();
        let legacy = dir.path().join("Programs").join("Harness");
        let tim = dir.path().join("Programs").join("Tim");
        our_install(&legacy, LEGACY.launcher);
        let paths = Paths {
            own: legacy.clone(),
            install: tim.clone(),
            programs: dir.path().join("programs"),
            registry: r"Software\HarnessTest\legacy".into(),
            profile: dir.path().to_owned(),
            pinned: Vec::new(),
            desktop: None,
        };
        // Before a Tim install is beside it, a start that ends early counts, as ever.
        let mut system = system::Fake::default();
        assert_eq!(launch_from(&legacy, Some(&paths), None, &[], &mut system), EXIT_OK);
        assert_eq!(launch::read_state(&legacy).starts.len(), 1);
        // Mid-move the legacy app hands its start to the open Tim and ends before drawing a window: a start that
        // proves nothing about it, so its version is never rolled back for it.
        launch::write_state(&legacy, &launch::State::default()).unwrap();
        our_install(&tim, NAMES.launcher);
        for _ in 0..3 {
            assert_eq!(launch_from(&legacy, Some(&paths), None, &[], &mut system), EXIT_OK);
        }
        assert!(launch::read_state(&legacy).starts.is_empty());
        assert_eq!(pointer::read(&legacy.join("current")).unwrap(), "1.0.0");
    }

    #[test]
    fn the_scheme_heals_to_whichever_install_owns_the_entry_points() {
        let dir = tempfile::tempdir().unwrap();
        let legacy = dir.path().join("Programs").join("Harness");
        let tim = dir.path().join("Programs").join("Tim");
        our_install(&legacy, LEGACY.launcher);
        let paths = Paths {
            own: legacy.clone(),
            install: tim.clone(),
            programs: dir.path().join("programs"),
            registry: r"Software\HarnessTest\legacy".into(),
            profile: dir.path().to_owned(),
            pinned: Vec::new(),
            desktop: None,
        };
        let command = |system: &system::Fake| {
            system
                .values
                .get(&(
                    paths.registry.clone(),
                    r"Classes\harness\shell\open\command".into(),
                    String::new(),
                ))
                .cloned()
        };
        // An install that never moved keeps its links working.
        let mut system = system::Fake::default();
        assert_eq!(launch_from(&legacy, Some(&paths), None, &[], &mut system), EXIT_OK);
        assert_eq!(
            command(&system),
            Some(registry::open_command(&legacy.join("Harness.exe")))
        );
        // Mid-move, until Tim has started from its new folder, neither takes them from the other.
        our_install(&tim, NAMES.launcher);
        for own in [&legacy, &tim] {
            let paths = Paths {
                own: own.clone(),
                ..paths.clone()
            };
            let mut system = system::Fake::default();
            assert_eq!(launch_from(own, Some(&paths), None, &[], &mut system), EXIT_OK);
            assert_eq!(system.writes, 0, "{}", own.display());
        }
    }
}
