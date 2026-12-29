//! The move of an install made before the app was Tim (#5407): `<FOLDERID_UserProgramFiles>\Harness`, with
//! `Harness.exe`, `Harness.ico` and the Start Menu's `Harness.lnk`, becomes `<FOLDERID_UserProgramFiles>\Tim`.
//!
//! 1. The app hands such an install to its own launcher once per version
//!    (desktop/lib/bootstrap/windows_self_install.dart): `Harness.exe --install --wait-pid <app>`, run from the
//!    legacy install as from a zip. install.rs copies it into the Tim install as `Tim.exe` and `Tim.ico` and starts
//!    `Tim.exe`, but leaves the entry points (the Start Menu shortcut, `harness://`, Settings ▸ Apps) on the legacy
//!    launcher, which works, until Tim has proved it starts from its new folder.
//! 2. Once the app has drawn a window from the Tim install (`app\<ver>\.started`), it runs `Tim.exe --finish-move`,
//!    and [finish] switches the entry points to Tim (`Tim.lnk` with the same AUMID, so notification settings and the
//!    taskbar's grouping carry over), removes the legacy `Harness.lnk`, repoints the person's own shortcuts to the
//!    legacy launcher ([repoint]), quits a legacy app still open, and removes the legacy folder with uninstall's
//!    deferred step once this launcher has exited.
//! 3. The app runs `--finish-move` at every start while the legacy folder is there, so a step that failed (a legacy
//!    app that would not quit, a file still open) is tried again.
//!
//! Only an install of ours counts ([legacy_install]): a `Programs\Harness` another program made is never touched.
//! A move that fails before Tim is installed leaves everything as it was and opens the legacy install again
//! ([stay]); the app recorded the attempt, so it does not hand over again for that version.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use super::install::{QUIT_WAIT, linked, register};
use super::launch;
use super::pointer::{self, CURRENT};
use super::shortcut::Link;
use super::system::System;
use super::uninstall::{self, ScriptPlace};
use super::{
    APP_DIR, APP_EXE, EXIT_FAILED, EXIT_OK, LEGACY, NAMES, Paths, STARTED_MARKER, same_folder,
};

/// The most folder entries one move looks at, across every place, so a Desktop with a hundred thousand files costs a
/// bounded scan.
pub const SCAN_LIMIT: usize = 4096;
/// How many folders deep a move looks within the Start Menu's Programs folder.
pub const DEPTH_LIMIT: usize = 4;

/// The legacy install beside the Tim install, when it is ours: a folder, not a link, with the legacy launcher and a
/// `current` that names a version folder holding the app. A `Programs\Harness` of another program has not.
pub fn legacy_install(paths: &Paths) -> Option<PathBuf> {
    let legacy = paths.legacy()?;
    let folder = fs::symlink_metadata(&legacy).ok()?;
    if !folder.is_dir() || linked(&folder) || same_folder(&legacy, &paths.install) {
        return None;
    }
    let file = |path: &Path| fs::symlink_metadata(path).is_ok_and(|meta| meta.is_file() && !linked(&meta));
    let ours = file(&legacy.join(LEGACY.launcher))
        && pointer::read(&legacy.join(CURRENT))
            .is_ok_and(|version| file(&legacy.join(APP_DIR).join(version).join(APP_EXE)));
    ours.then_some(legacy)
}

/// Written in the Tim install when the legacy folder's removal begins: a removal stopped by a file still open can
/// leave too little of the folder to show it was ours, and it is tried again all the same.
pub const REMOVING: &str = "legacy-removal";

pub fn removal_pending(paths: &Paths) -> bool {
    paths.install.join(REMOVING).is_file()
}

/// The legacy folder still to go: an install of ours ([legacy_install]), or what is left of one whose removal
/// began.
pub fn leftover(paths: &Paths) -> Option<PathBuf> {
    legacy_install(paths).or_else(|| {
        let legacy = paths.legacy()?;
        let folder = fs::symlink_metadata(&legacy).ok()?;
        (removal_pending(paths) && folder.is_dir() && !linked(&folder)).then_some(legacy)
    })
}

/// The install whose launcher may heal `harness://` (launch.rs): the Tim install with no legacy install beside it,
/// or a legacy install with no Tim install beside it (one that never moved). Mid-move, neither: [finish] switches.
pub fn entry_points(paths: &Paths) -> Option<PathBuf> {
    match legacy_install(paths) {
        None => Some(paths.install.clone()),
        Some(legacy) if !paths.launcher().is_file() => Some(legacy),
        Some(_) => None,
    }
}

/// Whether this `--install` is the legacy install handing itself over: it runs from there.
pub fn moving(paths: &Paths) -> bool {
    legacy_install(paths).is_some_and(|legacy| same_folder(&paths.own, &legacy))
}

/// A move that failed: the legacy install opens again, and its log says why. Only when it cannot open is the person
/// told.
pub fn stay(paths: &Paths, reason: &str, system: &mut impl System) {
    let own = &paths.own;
    launch::log(
        own,
        &format!(
            "could not move to {}: {reason}. Tim stays here",
            paths.install.display()
        ),
    );
    if let Err(error) = system.start_app(&own.join(LEGACY.launcher), own, &[]) {
        launch::log(own, &format!("could not open Tim again: {error}"));
        system.say(&format!(
            "Tim could not move to its new folder: {reason}. Open it from the Start Menu."
        ));
    }
}

/// `Tim.exe --finish-move`: the module comment's step 2, run by the app from the Tim install. Every outcome goes to
/// the Tim install's `launch.log`; nothing is said, since the person did not ask for it.
pub fn finish(paths: &Paths, system: &mut impl System) -> i32 {
    finish_at(paths, &ScriptPlace::current(), system)
}

pub(super) fn finish_at(paths: &Paths, place: &ScriptPlace, system: &mut impl System) -> i32 {
    if !paths.running_installed() {
        return EXIT_FAILED;
    }
    let Some(legacy) = leftover(paths) else {
        // Gone: nothing is left to remove.
        let _ = fs::remove_file(paths.install.join(REMOVING));
        return EXIT_OK;
    };
    let log = |message: &str| launch::log(&paths.install, message);
    let started = pointer::read(&paths.install.join(CURRENT)).ok().filter(|version| {
        paths
            .install
            .join(APP_DIR)
            .join(version)
            .join(STARTED_MARKER)
            .is_file()
    });
    let Some(version) = started else {
        log("Tim has not started from its new folder yet; the move finishes on a later start");
        return EXIT_FAILED;
    };
    if let Err(error) = register(paths, &version, system) {
        log(&format!("could not finish the move: {error}"));
        return EXIT_FAILED;
    }
    let mut problems = Vec::new();
    // The legacy install's own Start Menu shortcut goes; a Harness.lnk that opens something else is not ours.
    let old_link = paths.programs.join(LEGACY.link);
    let old_launcher = legacy.join(LEGACY.launcher);
    if system
        .read_link(&old_link)
        .is_ok_and(|found| same_path(&found.target, &old_launcher))
    {
        match fs::remove_file(&old_link) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => {
                problems.push(format!("{} stayed ({error})", old_link.display()))
            }
            _ => {}
        }
    }
    problems.extend(repoint(paths, &legacy, system));
    let removal = system
        .quit_app(&legacy, QUIT_WAIT)
        .map_err(|error| format!("could not quit the Tim running from it: {error}"))
        .and_then(|_| uninstall::check_install(&legacy, &paths.profile))
        .and_then(|()| {
            fs::write(paths.install.join(REMOVING), b"")
                .map_err(|error| format!("could not note its removal: {error}"))
        })
        .and_then(|()| uninstall::schedule_final_removal(&legacy, place, system));
    if let Err(error) = removal {
        problems.push(format!(
            "{} stays until a later start: {error}",
            legacy.display()
        ));
    }
    log(&format!("moved from {}", legacy.display()));
    for problem in &problems {
        log(problem);
    }
    if problems.is_empty() {
        EXIT_OK
    } else {
        EXIT_FAILED
    }
}

/// The person's shortcuts whose target is exactly the legacy launcher (as Windows compares a path: without case)
/// now start the Tim install's: an icon that was the legacy `Harness.ico` becomes `Tim.ico`, and a starting folder
/// that was the legacy install becomes the Tim install. Their names, arguments, icon index and anything else stay.
/// Looks only in the taskbar's and Start's pinned folders, the Start Menu's Programs folder ([DEPTH_LIMIT] deep) and
/// the Desktop, in that order, so a crowded Desktop cannot use up the [SCAN_LIMIT] entries it reads. Follows no
/// link. What it could not rewrite, for the log.
pub fn repoint(paths: &Paths, legacy: &Path, system: &mut impl System) -> Vec<String> {
    let old_launcher = legacy.join(LEGACY.launcher);
    let old_icon = legacy.join(LEGACY.icon);
    let mut budget = SCAN_LIMIT;
    let mut links = Vec::new();
    for place in &paths.pinned {
        collect(place, 0, &mut budget, &mut links);
    }
    collect(&paths.programs, DEPTH_LIMIT, &mut budget, &mut links);
    if let Some(desktop) = &paths.desktop {
        collect(desktop, 0, &mut budget, &mut links);
    }
    let mut problems = Vec::new();
    for link in links {
        // A shortcut Windows cannot read is not one this move made or can judge.
        let Ok(found) = system.read_link(&link) else {
            continue;
        };
        if !same_path(&found.target, &old_launcher) {
            continue;
        }
        let value = Link {
            target: paths.launcher(),
            icon: if same_path(&found.icon, &old_icon) {
                paths.install.join(NAMES.icon)
            } else {
                found.icon.clone()
            },
            icon_index: found.icon_index,
            dir: if same_path(&found.dir, legacy) {
                paths.install.clone()
            } else {
                found.dir.clone()
            },
        };
        if let Err(error) = system.write_link(&link, &value) {
            problems.push(format!(
                "{} still opens {} ({error})",
                link.display(),
                old_launcher.display()
            ));
        }
    }
    problems
}

/// The `.lnk` files in [folder], and in its folders [depth] deep, while [budget] lasts. A link or junction is never
/// followed, and a folder that cannot be read is skipped.
fn collect(folder: &Path, depth: usize, budget: &mut usize, out: &mut Vec<PathBuf>) {
    let Ok(entries) = fs::read_dir(folder) else {
        return;
    };
    for entry in entries {
        if *budget == 0 {
            return;
        }
        *budget -= 1;
        let Ok(entry) = entry else {
            continue;
        };
        let path = entry.path();
        let Ok(meta) = fs::symlink_metadata(&path) else {
            continue;
        };
        if linked(&meta) {
            continue;
        }
        if meta.is_dir() {
            if depth > 0 {
                collect(&path, depth - 1, budget, out);
            }
        } else if meta.is_file()
            && path
                .extension()
                .is_some_and(|extension| extension.eq_ignore_ascii_case("lnk"))
        {
            out.push(path);
        }
    }
}

/// Two paths' text, without case and without the separators that end it, as Windows compares a path. Nothing is
/// resolved: only a shortcut naming exactly this path counts.
fn same_path(a: &Path, b: &Path) -> bool {
    let plain = |path: &Path| {
        path.to_string_lossy()
            .trim_end_matches(['\\', '/'])
            .to_lowercase()
    };
    !a.as_os_str().is_empty() && plain(a) == plain(b)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::desktop::install::main as install;
    use crate::desktop::pointer::{self, CURRENT};
    use crate::desktop::system::Fake;
    use crate::desktop::{APP_EXE, EXIT_FAILED, EXIT_OK, registry};
    use std::ffi::OsString;

    struct World {
        _dir: tempfile::TempDir,
        paths: Paths,
        legacy: PathBuf,
        place: ScriptPlace,
    }

    /// A legacy install of 1.4.0 at `<base>\Programs\Harness`, run from there, with its `Harness.lnk`; the Tim
    /// install would go beside it.
    fn world() -> World {
        let dir = tempfile::tempdir().unwrap();
        // Review Focus 1: a profile with a space, an apostrophe, `&`, `%`, `!` and letters outside ASCII. Physical
        // and without Windows' `\\?\`, as the removal step writes it.
        let base = uninstall::batch_path(&fs::canonicalize(dir.path()).unwrap())
            .unwrap()
            .join("Nguyễn Văn A' & 100% !x");
        let legacy = base.join("Programs").join("Harness");
        let app = legacy.join(APP_DIR).join("1.4.0");
        fs::create_dir_all(&app).unwrap();
        fs::write(app.join(APP_EXE), b"1.4.0").unwrap();
        fs::write(app.join(STARTED_MARKER), b"").unwrap();
        fs::write(legacy.join(LEGACY.launcher), b"launcher 1.4.0").unwrap();
        fs::write(legacy.join(LEGACY.icon), b"ico").unwrap();
        pointer::write(&legacy.join(CURRENT), "1.4.0").unwrap();
        let programs = base.join("Start Menu").join("Programs");
        fs::create_dir_all(&programs).unwrap();
        fs::write(programs.join(LEGACY.link), b"").unwrap();
        let temp = base.join("Temp");
        fs::create_dir_all(&temp).unwrap();
        let pinned = ["Pinned/TaskBar", "Pinned/StartMenu"]
            .map(|place| base.join(place))
            .to_vec();
        let desktop = base.join("Desktop");
        for place in pinned.iter().chain([&desktop]) {
            fs::create_dir_all(place).unwrap();
        }
        let paths = Paths {
            own: legacy.clone(),
            install: base.join("Programs").join("Tim"),
            programs,
            registry: r"Software\HarnessTest".to_owned(),
            profile: base.clone(),
            pinned,
            desktop: Some(desktop),
        };
        World {
            _dir: dir,
            paths,
            legacy,
            place: ScriptPlace {
                temp,
                system_root: PathBuf::from(r"C:\Windows"),
            },
        }
    }

    fn link(target: &Path, icon: &Path, icon_index: i32, dir: &Path) -> Link {
        Link {
            target: target.to_owned(),
            icon: icon.to_owned(),
            icon_index,
            dir: dir.to_owned(),
        }
    }

    /// A shortcut file at [path], as Fake reads it.
    fn person_link(system: &mut Fake, path: &Path, value: Link) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, b"").unwrap();
        system.links.insert(path.to_owned(), value);
    }

    /// The legacy install's own Start Menu shortcut, as its `--install` made it.
    fn start_menu_link(system: &mut Fake, paths: &Paths, legacy: &Path) {
        let launcher = legacy.join(LEGACY.launcher);
        person_link(
            system,
            &paths.programs.join(LEGACY.link),
            link(&launcher, &legacy.join(LEGACY.icon), 0, legacy),
        );
    }

    /// The hand-over done, and Tim's first window drawn from its new folder: the paths of the Tim install's
    /// launcher, which the app runs with `--finish-move`.
    fn moved(paths: &Paths) -> Paths {
        assert_eq!(install(paths, Some(9), &mut Fake::default()), EXIT_OK);
        fs::write(
            paths.install.join(APP_DIR).join("1.4.0").join(STARTED_MARKER),
            b"",
        )
        .unwrap();
        Paths {
            own: paths.install.clone(),
            ..paths.clone()
        }
    }

    fn value(system: &Fake, paths: &Paths, key: &str, name: &str) -> Option<OsString> {
        system
            .values
            .get(&(paths.registry.clone(), key.to_owned(), name.to_owned()))
            .cloned()
    }

    fn quoted(path: &Path, after: &str) -> OsString {
        let mut text = OsString::from("\"");
        text.push(path);
        text.push(after);
        text
    }

    fn percent(path: &Path) -> String {
        path.display().to_string().replace('%', "%%")
    }

    #[test]
    fn a_legacy_install_hands_over_and_keeps_its_entry_points_until_tim_has_started() {
        let World {
            _dir,
            paths,
            legacy,
            place: _,
        } = world();
        assert!(moving(&paths));
        let mut system = Fake::default();
        start_menu_link(&mut system, &paths, &legacy);
        assert_eq!(install(&paths, Some(9), &mut system), EXIT_OK);
        assert_eq!(system.waited, vec![9]);
        let app = paths.install.join(APP_DIR).join("1.4.0");
        assert_eq!(fs::read(app.join(APP_EXE)).unwrap(), b"1.4.0");
        assert!(
            !app.join(STARTED_MARKER).exists(),
            "the legacy copy's start is not the Tim install's"
        );
        assert_eq!(
            fs::read(paths.install.join("Tim.exe")).unwrap(),
            b"launcher 1.4.0"
        );
        assert_eq!(fs::read(paths.install.join("Tim.ico")).unwrap(), b"ico");
        assert_eq!(
            system.started,
            vec![(paths.install.join("Tim.exe"), paths.install.clone(), vec![])]
        );
        // Nothing points at Tim yet: the shortcut, `harness://` and Settings still open the legacy launcher, which
        // works, until Tim has drawn a window from its new folder.
        assert!(system.shortcuts.is_empty() && system.rewritten.is_empty());
        assert_eq!(system.writes, 0);
        assert!(paths.programs.join("Harness.lnk").exists());
        assert!(system.scripts.is_empty() && system.quit.iter().all(|root| root != &legacy));
        assert!(legacy.join("Harness.exe").exists());
    }

    #[test]
    fn finishing_waits_for_tims_first_window_from_its_new_folder() {
        let World {
            _dir,
            paths,
            legacy,
            place,
        } = world();
        let tim = moved(&paths);
        fs::remove_file(tim.install.join(APP_DIR).join("1.4.0").join(STARTED_MARKER)).unwrap();
        let mut system = Fake::default();
        start_menu_link(&mut system, &paths, &legacy);
        assert_eq!(finish_at(&tim, &place, &mut system), EXIT_FAILED);
        assert!(system.shortcuts.is_empty() && system.scripts.is_empty() && system.quit.is_empty());
        assert_eq!(system.writes, 0);
        assert!(paths.programs.join("Harness.lnk").exists());
        assert!(
            fs::read_to_string(tim.install.join(launch::LOG))
                .unwrap()
                .contains("has not started from")
        );
        // Run from anywhere but the Tim install, it does nothing either.
        let mut system = Fake::default();
        assert_eq!(finish_at(&paths, &place, &mut system), EXIT_FAILED);
        assert_eq!(system.writes, 0);
    }

    #[test]
    fn finishing_switches_the_entry_points_then_quits_and_removes_the_legacy_install() {
        let World {
            _dir,
            paths,
            legacy,
            place,
        } = world();
        let tim = moved(&paths);
        let mut system = Fake::default();
        start_menu_link(&mut system, &paths, &legacy);
        let pinned = paths.pinned[0].join("Harness.lnk");
        let old = legacy.join("Harness.exe");
        person_link(&mut system, &pinned, link(&old, &old, 0, &legacy));
        assert_eq!(finish_at(&tim, &place, &mut system), EXIT_OK);
        assert_eq!(
            system.shortcuts,
            vec![(
                paths.programs.join("Tim.lnk"),
                paths.install.join("Tim.exe"),
                paths.install.join("Tim.ico"),
                paths.install.clone()
            )]
        );
        let tim_exe = paths.install.join("Tim.exe");
        assert_eq!(
            value(&system, &paths, r"Classes\harness\shell\open\command", ""),
            Some(quoted(&tim_exe, "\" \"%1\""))
        );
        assert_eq!(
            value(&system, &paths, registry::UNINSTALL_KEY, "UninstallString"),
            Some(quoted(&tim_exe, "\" --uninstall"))
        );
        assert_eq!(
            value(&system, &paths, registry::UNINSTALL_KEY, "InstallLocation"),
            Some(paths.install.clone().into_os_string())
        );
        let mut icon = paths.install.join("Tim.ico").into_os_string();
        icon.push(",0");
        assert_eq!(
            value(&system, &paths, registry::UNINSTALL_KEY, "DisplayIcon"),
            Some(icon)
        );
        assert!(!paths.programs.join("Harness.lnk").exists());
        assert_eq!(system.links[&pinned].target, tim_exe);
        // A legacy app still open goes before its folder does.
        assert_eq!(system.quit, vec![legacy.clone()]);
        assert_eq!(system.scripts.len(), 1);
        let script = &system.scripts[0].1;
        assert!(script.contains(r#"/FI "PID eq 4242""#));
        assert!(script.contains(&format!("rmdir /s /q \"{}\"", percent(&legacy))));
        assert!(
            fs::read_to_string(paths.install.join(launch::LOG))
                .unwrap()
                .contains(&format!("moved from {}", legacy.display()))
        );
    }

    #[test]
    fn a_legacy_app_that_will_not_quit_keeps_its_folder_until_a_later_start() {
        let World {
            _dir,
            paths,
            legacy,
            place,
        } = world();
        let tim = moved(&paths);
        let mut system = Fake {
            fail_quit: true,
            ..Fake::default()
        };
        assert_eq!(finish_at(&tim, &place, &mut system), EXIT_FAILED);
        assert!(system.scripts.is_empty());
        assert!(
            fs::read_to_string(paths.install.join(launch::LOG))
                .unwrap()
                .contains("could not quit")
        );
        // Each later start of Tim tries again, while the folder is there.
        system.fail_quit = false;
        assert_eq!(finish_at(&tim, &place, &mut system), EXIT_OK);
        assert_eq!(finish_at(&tim, &place, &mut system), EXIT_OK);
        assert_eq!(system.scripts.len(), 2);
        fs::remove_dir_all(&legacy).unwrap();
        assert_eq!(finish_at(&tim, &place, &mut system), EXIT_OK);
        assert_eq!(system.scripts.len(), 2, "nothing left to remove");
    }

    /// A Tim zip of [version] beside the world, extracted as install.ps1 extracts one.
    fn tim_zip(paths: &Paths, legacy: &Path, version: &str) -> PathBuf {
        let zip = paths.profile.join("zip");
        fs::create_dir_all(zip.join(APP_DIR)).unwrap();
        crate::desktop::install::copy_tree(
            &legacy.join(APP_DIR).join("1.4.0"),
            &zip.join(APP_DIR).join(version),
        )
        .unwrap();
        fs::write(zip.join("Tim.exe"), b"zip launcher").unwrap();
        pointer::write(&zip.join(CURRENT), version).unwrap();
        zip
    }

    #[test]
    fn installing_tim_while_the_legacy_app_is_open_quits_it_and_registers_tim() {
        let World {
            _dir,
            mut paths,
            legacy,
            place: _,
        } = world();
        paths.own = tim_zip(&paths, &legacy, "1.5.0");
        assert!(!moving(&paths));
        // The legacy app is open: left open, it would take Tim's start (one app per person) and Tim would never
        // draw the window that finishes the move.
        let mut system = Fake {
            running: vec![7],
            ..Fake::default()
        };
        assert_eq!(install(&paths, None, &mut system), EXIT_OK);
        assert_eq!(system.quit.first(), Some(&legacy));
        assert_eq!(
            system.shortcuts,
            vec![(
                paths.programs.join("Tim.lnk"),
                paths.install.join("Tim.exe"),
                paths.install.join("Tim.exe"),
                paths.install.clone()
            )]
        );
        assert_eq!(
            value(&system, &paths, r"Classes\harness\shell\open\command", ""),
            Some(quoted(&paths.install.join("Tim.exe"), "\" \"%1\""))
        );
        assert_eq!(system.started.last().unwrap().0, paths.install.join("Tim.exe"));
        // The legacy folder goes once Tim has started (`--finish-move`).
        assert!(legacy.join("Harness.exe").exists() && system.scripts.is_empty());
        // A legacy app that will not quit stops the install before anything changes.
        let mut stuck = Fake {
            fail_quit: true,
            ..Fake::default()
        };
        fs::remove_dir_all(&paths.install).unwrap();
        assert_eq!(install(&paths, None, &mut stuck), EXIT_FAILED);
        assert!(!paths.install.exists() && stuck.shortcuts.is_empty());
        assert_eq!(stuck.writes, 0);
    }

    #[test]
    fn a_hand_over_to_a_newer_tim_says_nothing_and_logs_it() {
        let World {
            _dir,
            paths,
            legacy,
            place: _,
        } = world();
        // Tim 2.0.0 is already installed beside the legacy 1.4.0 that hands over.
        let newer = Paths {
            own: tim_zip(&paths, &legacy, "2.0.0"),
            ..paths.clone()
        };
        assert_eq!(install(&newer, None, &mut Fake::default()), EXIT_OK);
        let mut system = Fake::default();
        assert_eq!(install(&paths, Some(9), &mut system), EXIT_OK);
        assert!(system.said.is_empty(), "{:?}", system.said);
        assert!(
            fs::read_to_string(paths.install.join(launch::LOG))
                .unwrap()
                .contains("older than the Tim 2.0.0")
        );
        assert_eq!(system.started.last().unwrap().0, paths.install.join("Tim.exe"));
    }

    #[test]
    fn a_partly_removed_legacy_folder_is_tried_again() {
        let World {
            _dir,
            paths,
            legacy,
            place,
        } = world();
        let tim = moved(&paths);
        let mut system = Fake::default();
        assert_eq!(finish_at(&tim, &place, &mut system), EXIT_OK);
        // The removal stopped at a file still open: the launcher and `current` went, the folder stayed.
        fs::remove_file(legacy.join("Harness.exe")).unwrap();
        fs::remove_file(legacy.join(CURRENT)).unwrap();
        assert_eq!(finish_at(&tim, &place, &mut system), EXIT_OK);
        assert_eq!(system.scripts.len(), 2);
        assert_eq!(system.quit, vec![legacy.clone(), legacy.clone()]);
        // Gone at last: nothing more to do, and nothing left to remember.
        fs::remove_dir_all(&legacy).unwrap();
        assert_eq!(finish_at(&tim, &place, &mut system), EXIT_OK);
        assert_eq!(system.scripts.len(), 2);
        assert!(!removal_pending(&tim));
        // A Harness folder the move never claimed is not a leftover.
        fs::create_dir_all(&legacy).unwrap();
        assert_eq!(finish_at(&tim, &place, &mut system), EXIT_OK);
        assert_eq!(system.scripts.len(), 2);
    }

    #[test]
    fn another_vendors_harness_folder_is_never_touched() {
        let World {
            _dir,
            mut paths,
            legacy,
            place,
        } = world();
        // A Harness.exe beside Tim's install, but not our layout: no `current` naming an app of ours.
        fs::remove_file(legacy.join(CURRENT)).unwrap();
        let zip = paths.profile.join("zip");
        crate::desktop::install::copy_tree(
            &legacy.join(APP_DIR).join("1.4.0"),
            &{
                fs::create_dir_all(zip.join(APP_DIR)).unwrap();
                zip.join(APP_DIR).join("1.5.0")
            },
        )
        .unwrap();
        fs::write(zip.join("Tim.exe"), b"zip launcher").unwrap();
        pointer::write(&zip.join(CURRENT), "1.5.0").unwrap();
        paths.own = zip;
        let mut system = Fake::default();
        start_menu_link(&mut system, &paths, &legacy);
        let pinned = paths.pinned[0].join("Theirs.lnk");
        let theirs = legacy.join("Harness.exe");
        person_link(&mut system, &pinned, link(&theirs, &theirs, 0, &legacy));
        assert_eq!(install(&paths, None, &mut system), EXIT_OK);
        // Tim installs and registers as on any computer.
        assert_eq!(system.shortcuts.len(), 1);
        assert!(system.writes > 0);
        let tim = Paths {
            own: paths.install.clone(),
            ..paths.clone()
        };
        fs::write(tim.install.join(APP_DIR).join("1.5.0").join(STARTED_MARKER), b"").unwrap();
        assert_eq!(finish_at(&tim, &place, &mut system), EXIT_OK);
        assert!(paths.programs.join("Harness.lnk").exists());
        assert_eq!(system.links[&pinned].target, theirs);
        assert!(system.rewritten.is_empty() && system.scripts.is_empty());
        assert!(system.quit.iter().all(|root| !same_folder(root, &legacy)));
        let removed: Vec<_> = uninstall::targets(&tim).into_iter().map(|target| target.install).collect();
        assert_eq!(removed, vec![tim.install.clone()]);
    }

    #[test]
    fn someone_elses_harness_lnk_in_the_start_menu_stays() {
        let World {
            _dir,
            paths,
            legacy,
            place,
        } = world();
        let tim = moved(&paths);
        let mut system = Fake::default();
        let elsewhere = paths.profile.join("Other").join("Harness.exe");
        person_link(
            &mut system,
            &paths.programs.join("Harness.lnk"),
            link(&elsewhere, &elsewhere, 0, &paths.profile),
        );
        assert_eq!(finish_at(&tim, &place, &mut system), EXIT_OK);
        assert!(paths.programs.join("Harness.lnk").exists());
        assert!(system.rewritten.is_empty());
        assert_eq!(system.scripts.len(), 1, "the legacy folder still goes");
        let _ = legacy;
    }

    #[test]
    fn only_shortcuts_to_exactly_the_old_launcher_in_the_known_places_are_repointed() {
        let World {
            _dir,
            paths,
            legacy,
            place: _,
        } = world();
        let old = legacy.join("Harness.exe");
        let old_icon = legacy.join("Harness.ico");
        let tim = paths.install.join("Tim.exe");
        let tim_icon = paths.install.join("Tim.ico");
        let mut system = Fake::default();
        let desktop = paths.desktop.clone().unwrap();
        let (taskbar, start) = (&paths.pinned[0], &paths.pinned[1]);
        let elsewhere = Path::new("/elsewhere");
        let upper = PathBuf::from(old.to_string_lossy().to_uppercase());
        let moved = || Some(link(&tim, &tim_icon, 0, &paths.install));
        let cases = [
            // (where, as found, as rewritten: None when untouched)
            (desktop.join("Harness.lnk"), link(&old, &old_icon, 0, &legacy), moved()),
            (
                desktop.join("My agents.lnk"),
                link(&old, &elsewhere.join("mine.ico"), 3, elsewhere),
                Some(link(&tim, &elsewhere.join("mine.ico"), 3, elsewhere)),
            ),
            (desktop.join("Case.LNK"), link(&upper, &old_icon, 0, &legacy), moved()),
            (taskbar.join("Tim.lnk"), link(&old, &old_icon, 0, &legacy), moved()),
            (start.join("Harness.lnk"), link(&old, &old_icon, 0, &legacy), moved()),
            (
                paths.programs.join("Mine").join("Deep").join("Harness.lnk"),
                link(&old, &old_icon, 0, &legacy),
                moved(),
            ),
            // Not exactly the old launcher.
            (
                desktop.join("App.lnk"),
                link(&legacy.join("app/1.4.0").join(APP_EXE), &old_icon, 0, &legacy),
                None,
            ),
            (
                desktop.join("Backup.lnk"),
                link(&legacy.join("Harness.exe.bak"), &old_icon, 0, &legacy),
                None,
            ),
            (
                desktop.join("Other.lnk"),
                link(&elsewhere.join("Harness.exe"), &old_icon, 0, &legacy),
                None,
            ),
            // Not in a place a move looks: the Desktop's folders, or anywhere else.
            (
                desktop.join("Folder").join("Harness.lnk"),
                link(&old, &old_icon, 0, &legacy),
                None,
            ),
            (
                paths.profile.join("Documents").join("Harness.lnk"),
                link(&old, &old_icon, 0, &legacy),
                None,
            ),
        ];
        for (path, found, _) in &cases {
            person_link(&mut system, path, found.clone());
        }
        fs::write(desktop.join("notes.txt"), b"mine").unwrap();
        assert!(repoint(&paths, &legacy, &mut system).is_empty());
        let mut expected: Vec<_> = cases
            .iter()
            .filter(|(_, _, after)| after.is_some())
            .map(|(path, _, _)| path.clone())
            .collect();
        expected.sort();
        let mut rewritten = system.rewritten.clone();
        rewritten.sort();
        assert_eq!(rewritten, expected);
        for (path, found, after) in &cases {
            assert_eq!(
                system.links[path],
                after.clone().unwrap_or_else(|| found.clone()),
                "{}",
                path.display()
            );
        }
        assert_eq!(fs::read(desktop.join("notes.txt")).unwrap(), b"mine");
    }

    #[test]
    fn a_full_desktop_cannot_starve_the_pins_or_the_start_menu() {
        let World {
            _dir,
            paths,
            legacy,
            place: _,
        } = world();
        let mut system = Fake::default();
        let old = legacy.join("Harness.exe");
        let desktop = paths.desktop.clone().unwrap();
        for index in 0..SCAN_LIMIT + 10 {
            fs::write(desktop.join(format!("{index}.txt")), b"").unwrap();
        }
        let pinned = paths.pinned[0].join("Harness.lnk");
        let start_menu = paths.programs.join("Mine").join("Harness copy.lnk");
        for link_path in [&pinned, &start_menu] {
            person_link(&mut system, link_path, link(&old, &old, 0, &legacy));
        }
        repoint(&paths, &legacy, &mut system);
        let mut rewritten = system.rewritten.clone();
        rewritten.sort();
        let mut expected = vec![pinned, start_menu];
        expected.sort();
        assert_eq!(rewritten, expected);
    }

    #[cfg(unix)]
    #[test]
    fn a_linked_place_or_folder_is_never_followed() {
        let World {
            _dir,
            paths,
            legacy,
            place: _,
        } = world();
        let outside = tempfile::tempdir().unwrap();
        let mut system = Fake::default();
        let old = legacy.join("Harness.exe");
        person_link(
            &mut system,
            &outside.path().join("Harness.lnk"),
            link(&old, &old, 0, &legacy),
        );
        std::os::unix::fs::symlink(outside.path(), paths.programs.join("Linked")).unwrap();
        assert!(repoint(&paths, &legacy, &mut system).is_empty());
        assert!(system.rewritten.is_empty());
    }

    #[test]
    fn a_shortcut_that_cannot_be_rewritten_is_logged_and_the_move_goes_on() {
        let World {
            _dir,
            paths,
            legacy,
            place,
        } = world();
        let tim = moved(&paths);
        let mut system = Fake {
            fail_link_write: true,
            ..Fake::default()
        };
        let old = legacy.join("Harness.exe");
        let desktop = paths.desktop.clone().unwrap();
        person_link(
            &mut system,
            &desktop.join("Harness.lnk"),
            link(&old, &old, 0, &legacy),
        );
        assert_eq!(finish_at(&tim, &place, &mut system), EXIT_FAILED);
        assert_eq!(system.scripts.len(), 1, "the folder still goes");
        let log = fs::read_to_string(paths.install.join(launch::LOG)).unwrap();
        assert!(log.contains("still opens"), "{log}");
    }

    #[test]
    fn a_failed_move_opens_the_legacy_install_again_without_a_dialog() {
        let World {
            _dir,
            paths,
            legacy,
            place: _,
        } = world();
        // A file where the Tim install's folder would go.
        fs::write(&paths.install, b"in the way").unwrap();
        let mut system = Fake::default();
        assert_eq!(install(&paths, Some(9), &mut system), EXIT_FAILED);
        assert_eq!(
            system.started,
            vec![(legacy.join("Harness.exe"), legacy.clone(), vec![])]
        );
        assert!(system.said.is_empty(), "{:?}", system.said);
        assert!(system.shortcuts.is_empty() && system.scripts.is_empty());
        assert_eq!(system.writes, 0);
        assert!(paths.programs.join("Harness.lnk").exists());
        assert!(
            fs::read_to_string(legacy.join(launch::LOG))
                .unwrap()
                .contains("could not move to")
        );
        let mut broken = Fake {
            fail_start: true,
            ..Fake::default()
        };
        install(&paths, None, &mut broken);
        assert!(
            broken.said[0].contains("Open it from the Start Menu"),
            "{:?}",
            broken.said
        );
    }

    #[test]
    fn paths_compare_without_case_but_otherwise_exactly() {
        assert!(same_path(
            Path::new(r"C:\P\Harness\Harness.exe"),
            Path::new(r"c:\p\harness\HARNESS.EXE")
        ));
        assert!(same_path(Path::new(r"C:\P\Harness\"), Path::new(r"C:\P\Harness")));
        assert!(!same_path(
            Path::new(r"C:\P\Harness\Harness.exe "),
            Path::new(r"C:\P\Harness\Harness.exe")
        ));
        assert!(!same_path(Path::new(""), Path::new("")));
    }
}
