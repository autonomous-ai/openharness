//! The move of an install made before the app was Tim (#5407): `<FOLDERID_UserProgramFiles>\Harness`, with
//! `Harness.exe`, `Harness.ico` and the Start Menu's `Harness.lnk`, becomes `<FOLDERID_UserProgramFiles>\Tim`.
//!
//! The app hands such an install to its own launcher once per version (desktop/lib/update/install_move.dart):
//! `Harness.exe --install --wait-pid <app>`, run from the legacy install as from a zip. install.rs copies it into the
//! Tim install, writes `Tim.exe`, `Tim.ico` and `Tim.lnk` (the same AUMID, so notification settings and the
//! taskbar's grouping carry over), points the `harness://` key and the uninstall entry there and starts `Tim.exe`.
//! Then [finish]:
//! 1. removes the Start Menu's `Harness.lnk`;
//! 2. repoints the person's own shortcuts that start exactly the legacy `Harness.exe`, and only in the places a
//!    person keeps them: the Desktop, the Start Menu's Programs folder (within it, [DEPTH_LIMIT] deep) and the
//!    taskbar's and Start's pinned folders ([repoint]);
//! 3. removes the legacy folder with uninstall's deferred step, once this launcher has exited and the Tim install's
//!    version has drawn its first window (`app\<ver>\.started`): the old copy goes only after Tim has started from
//!    its new place.
//!
//! A move that fails before Tim is installed leaves everything as it was and opens the legacy install again
//! ([stay]); the app recorded the attempt, so it does not hand over again for that version.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use super::install::linked;
use super::launch;
use super::shortcut::Link;
use super::system::System;
use super::uninstall::{self, ScriptPlace};
use super::{APP_DIR, LEGACY, NAMES, Paths, STARTED_MARKER, same_folder};

/// The most folder entries one move looks at, across every place, so a Desktop with a hundred thousand files costs a
/// bounded scan.
pub const SCAN_LIMIT: usize = 4096;
/// How many folders deep a move looks within the Start Menu's Programs folder.
pub const DEPTH_LIMIT: usize = 4;

/// The legacy install beside the Tim install: a folder, not a link, that holds the legacy launcher.
pub fn legacy_install(paths: &Paths) -> Option<PathBuf> {
    let legacy = paths.legacy()?;
    let folder = fs::symlink_metadata(&legacy).ok()?;
    if !folder.is_dir() || linked(&folder) || same_folder(&legacy, &paths.install) {
        return None;
    }
    let launcher = fs::symlink_metadata(legacy.join(LEGACY.launcher)).ok()?;
    (launcher.is_file() && !linked(&launcher)).then_some(legacy)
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

/// After `--install` started the Tim install's [version]: the legacy install beside it, if any, goes (the module
/// comment's steps). Each step that fails is logged in the Tim install's `launch.log` and leaves the rest to go on.
pub fn finish(paths: &Paths, version: &str, place: &ScriptPlace, system: &mut impl System) {
    let Some(legacy) = legacy_install(paths) else {
        return;
    };
    let mut problems = Vec::new();
    let old_link = paths.programs.join(LEGACY.link);
    match fs::remove_file(&old_link) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => {
            problems.push(format!("{} stayed ({error})", old_link.display()))
        }
        _ => {}
    }
    problems.extend(repoint(paths, &legacy, system));
    let started = paths
        .install
        .join(APP_DIR)
        .join(version)
        .join(STARTED_MARKER);
    let removal = uninstall::check_install(&legacy, &paths.profile).and_then(|()| {
        uninstall::schedule_final_removal(&legacy, place, system, Some(&started))
    });
    if let Err(error) = removal {
        problems.push(format!("{} stays: {error}", legacy.display()));
    }
    launch::log(
        &paths.install,
        &format!("moved from {}", legacy.display()),
    );
    for problem in problems {
        launch::log(&paths.install, &problem);
    }
}

/// The person's shortcuts whose target is exactly the legacy launcher (as Windows compares a path: without case)
/// now start the Tim install's: an icon that was the legacy `Harness.ico` becomes `Tim.ico`, and a starting folder
/// that was the legacy install becomes the Tim install. Their names, arguments, icon index and anything else stay.
/// Looks only in the Desktop and the pinned folders ([Paths::places]) and in the Start Menu's Programs folder,
/// follows no link, and reads at most [SCAN_LIMIT] entries. What it could not rewrite, for the log.
pub fn repoint(paths: &Paths, legacy: &Path, system: &mut impl System) -> Vec<String> {
    let old_launcher = legacy.join(LEGACY.launcher);
    let old_icon = legacy.join(LEGACY.icon);
    let mut budget = SCAN_LIMIT;
    let mut links = Vec::new();
    for place in &paths.places {
        collect(place, 0, &mut budget, &mut links);
    }
    collect(&paths.programs, DEPTH_LIMIT, &mut budget, &mut links);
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
    use crate::desktop::install::main_at;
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
        // Review Focus 1: a profile with a space, an apostrophe, `&`, `%`, `!` and letters outside ASCII.
        // Physical and without Windows' `\\?\`, as the removal step writes it.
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
        let places = ["Desktop", "Pinned/TaskBar", "Pinned/StartMenu"]
            .map(|place| base.join(place))
            .to_vec();
        for place in &places {
            fs::create_dir_all(place).unwrap();
        }
        let paths = Paths {
            own: legacy.clone(),
            install: base.join("Programs").join("Tim"),
            programs,
            registry: r"Software\HarnessTest".to_owned(),
            profile: base.clone(),
            places,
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

    #[test]
    fn a_legacy_install_hands_over_and_goes_once_tim_has_started() {
        let World {
            _dir,
            paths,
            legacy,
            place,
        } = world();
        assert!(moving(&paths));
        let mut system = Fake::default();
        assert_eq!(main_at(&paths, Some(9), &place, &mut system), EXIT_OK);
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
        assert!(!paths.install.join("Harness.exe").exists());
        assert_eq!(
            system.shortcuts,
            vec![(
                paths.programs.join("Tim.lnk"),
                paths.install.join("Tim.exe"),
                paths.install.join("Tim.ico"),
                paths.install.clone()
            )]
        );
        let value = |key: &str, name: &str| {
            system
                .values
                .get(&(paths.registry.clone(), key.to_owned(), name.to_owned()))
                .cloned()
        };
        let mut command = OsString::from("\"");
        command.push(paths.install.join("Tim.exe"));
        command.push("\" \"%1\"");
        assert_eq!(
            value(r"Classes\harness\shell\open\command", ""),
            Some(command)
        );
        let mut uninstall = OsString::from("\"");
        uninstall.push(paths.install.join("Tim.exe"));
        uninstall.push("\" --uninstall");
        assert_eq!(
            value(registry::UNINSTALL_KEY, "UninstallString"),
            Some(uninstall)
        );
        assert_eq!(
            value(registry::UNINSTALL_KEY, "InstallLocation"),
            Some(paths.install.clone().into_os_string())
        );
        let mut icon = paths.install.join("Tim.ico").into_os_string();
        icon.push(",0");
        assert_eq!(value(registry::UNINSTALL_KEY, "DisplayIcon"), Some(icon));
        assert_eq!(
            system.started,
            vec![(paths.install.join("Tim.exe"), paths.install.clone(), vec![])]
        );
        assert!(!paths.programs.join("Harness.lnk").exists());
        // The legacy folder goes later, from the deferred step, once Tim has drawn its first window.
        assert!(legacy.join("Harness.exe").exists());
        assert_eq!(system.scripts.len(), 1);
        let script = &system.scripts[0].1;
        let percent = |path: &Path| path.display().to_string().replace('%', "%%");
        assert!(script.contains(&format!("rmdir /s /q \"{}\"", percent(&legacy))));
        assert!(script.contains(&format!(
            "if exist \"{}\" goto remove",
            percent(&app.join(STARTED_MARKER))
        )));
        assert!(
            fs::read_to_string(paths.install.join(launch::LOG))
                .unwrap()
                .contains(&format!("moved from {}", legacy.display()))
        );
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
        let mut system = Fake::default();
        let desktop = &paths.places[0];
        let (taskbar, start) = (&paths.places[1], &paths.places[2]);
        let elsewhere = Path::new("/elsewhere");
        let upper = PathBuf::from(old.to_string_lossy().to_uppercase());
        let cases = [
            // (where, as found, as rewritten: None when untouched)
            (
                desktop.join("Harness.lnk"),
                link(&old, &old_icon, 0, &legacy),
                Some(link(&tim, &paths.install.join("Tim.ico"), 0, &paths.install)),
            ),
            (
                desktop.join("My agents.lnk"),
                link(&old, &elsewhere.join("mine.ico"), 3, elsewhere),
                Some(link(&tim, &elsewhere.join("mine.ico"), 3, elsewhere)),
            ),
            (
                desktop.join("Case.LNK"),
                link(&upper, &old_icon, 0, &legacy),
                Some(link(&tim, &paths.install.join("Tim.ico"), 0, &paths.install)),
            ),
            (taskbar.join("Tim.lnk"), link(&old, &old_icon, 0, &legacy), Some(link(&tim, &paths.install.join("Tim.ico"), 0, &paths.install))),
            (start.join("Harness.lnk"), link(&old, &old_icon, 0, &legacy), Some(link(&tim, &paths.install.join("Tim.ico"), 0, &paths.install))),
            (
                paths.programs.join("Mine").join("Deep").join("Harness.lnk"),
                link(&old, &old_icon, 0, &legacy),
                Some(link(&tim, &paths.install.join("Tim.ico"), 0, &paths.install)),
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
        let mut system = Fake {
            fail_link_write: true,
            ..Fake::default()
        };
        let old = legacy.join("Harness.exe");
        person_link(
            &mut system,
            &paths.places[0].join("Harness.lnk"),
            link(&old, &old, 0, &legacy),
        );
        assert_eq!(main_at(&paths, None, &place, &mut system), EXIT_OK);
        assert_eq!(system.scripts.len(), 1, "the folder still goes");
        let log = fs::read_to_string(paths.install.join(launch::LOG)).unwrap();
        assert!(log.contains("still opens"), "{log}");
    }

    #[test]
    fn a_scan_reads_a_bounded_number_of_entries() {
        let World {
            _dir,
            paths,
            legacy,
            place: _,
        } = world();
        let mut system = Fake::default();
        let old = legacy.join("Harness.exe");
        for index in 0..SCAN_LIMIT + 10 {
            fs::write(paths.places[0].join(format!("{index}.txt")), b"").unwrap();
        }
        person_link(
            &mut system,
            &paths.programs.join("Harness copy.lnk"),
            link(&old, &old, 0, &legacy),
        );
        repoint(&paths, &legacy, &mut system);
        assert!(
            system.rewritten.is_empty(),
            "the Start Menu was past the budget the Desktop used"
        );
    }

    #[test]
    fn a_failed_move_opens_the_legacy_install_again_without_a_dialog() {
        let World {
            _dir,
            paths,
            legacy,
            place,
        } = world();
        // A file where the Tim install's folder would go.
        fs::write(&paths.install, b"in the way").unwrap();
        let mut system = Fake::default();
        assert_eq!(main_at(&paths, Some(9), &place, &mut system), EXIT_FAILED);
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
        main_at(&paths, None, &place, &mut broken);
        assert!(
            broken.said[0].contains("Open it from the Start Menu"),
            "{:?}",
            broken.said
        );
    }

    #[test]
    fn a_folder_without_the_legacy_launcher_is_not_moved() {
        let World {
            _dir,
            mut paths,
            legacy,
            place,
        } = world();
        // The zip installs as usual; a Harness folder beside the install is not a legacy install without its launcher.
        let zip = paths.profile.join("zip");
        fs::create_dir_all(zip.join(APP_DIR)).unwrap();
        crate::desktop::install::copy_tree(&legacy.join(APP_DIR).join("1.4.0"), &zip.join(APP_DIR).join("1.4.0"))
            .unwrap();
        fs::write(zip.join("Tim.exe"), b"zip launcher").unwrap();
        pointer::write(&zip.join(CURRENT), "1.4.0").unwrap();
        fs::remove_file(legacy.join("Harness.exe")).unwrap();
        paths.own = zip;
        let mut system = Fake::default();
        assert!(!moving(&paths));
        assert_eq!(main_at(&paths, None, &place, &mut system), EXIT_OK);
        assert!(system.scripts.is_empty());
        assert!(paths.programs.join("Harness.lnk").exists());
        assert_eq!(
            fs::read(paths.install.join("Tim.exe")).unwrap(),
            b"zip launcher"
        );
    }

    #[test]
    fn a_zip_installed_beside_a_legacy_install_moves_it_too() {
        let World {
            _dir,
            mut paths,
            legacy,
            place,
        } = world();
        let zip = paths.profile.join("zip");
        fs::create_dir_all(zip.join(APP_DIR)).unwrap();
        crate::desktop::install::copy_tree(&legacy.join(APP_DIR).join("1.4.0"), &zip.join(APP_DIR).join("1.5.0"))
            .unwrap();
        fs::write(zip.join("Tim.exe"), b"zip launcher").unwrap();
        fs::write(zip.join("Tim.ico"), b"tim ico").unwrap();
        pointer::write(&zip.join(CURRENT), "1.5.0").unwrap();
        paths.own = zip;
        let mut system = Fake::default();
        assert!(!moving(&paths));
        assert_eq!(main_at(&paths, None, &place, &mut system), EXIT_OK);
        assert!(!paths.programs.join("Harness.lnk").exists());
        assert_eq!(system.scripts.len(), 1);
        assert!(system.scripts[0].1.contains(&format!(
            "{}\" goto remove",
            paths.install.join(APP_DIR).join("1.5.0").join(STARTED_MARKER).display().to_string().replace('%', "%%")
        )));
    }

    #[test]
    fn paths_compare_without_case_but_otherwise_exactly() {
        assert!(same_path(Path::new(r"C:\P\Harness\Harness.exe"), Path::new(r"c:\p\harness\HARNESS.EXE")));
        assert!(same_path(Path::new(r"C:\P\Harness\"), Path::new(r"C:\P\Harness")));
        assert!(!same_path(Path::new(r"C:\P\Harness\Harness.exe "), Path::new(r"C:\P\Harness\Harness.exe")));
        assert!(!same_path(Path::new(""), Path::new("")));
    }
}
