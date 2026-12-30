//! Command line: `serve`, `version`, `ps --json`, `files --json`, and the Windows helpers
//! `peer-account`, `raise`, `open-link` and `read-file`.
//!
//! The protocol is fixed at build time (`protocol::PROTOCOL`); `version` prints it.

use std::path::{Path, PathBuf};

use crate::protocol::{FEATURES, PROTOCOL};
use crate::read_file::{MAX_BYTES, namespaced, windows_absolute};

/// How many random pipe names a Windows host tries before it gives up.
#[cfg(windows)]
const PIPE_NAME_TRIES: usize = 3;

/// tmux's default `history-limit`.
const DEFAULT_HISTORY_LIMIT: usize = 2000;

const USAGE: &str = "usage: harness-pty serve --home <dir> [--history-limit N] | version | ps --json [--ancestors <pid>] | files --json <pid>… | read-file --max <bytes> -- <path> | type --pid <n> --start <marker> --exe <name.exe> --id <id> (--record <session.jsonl> --length <bytes> --written w:<FILETIME> | --fresh) --within <ms>";

/// The version this host reports. A release stamps it with the CLI's version (`HARNESS_PTY_VERSION`, set by
/// windows.yml's release mode) instead of editing Cargo.toml, which would put the lockfile out of date for
/// `--locked`.
pub const VERSION: &str = release_version(option_env!("HARNESS_PTY_VERSION"));

pub const fn release_version(given: Option<&'static str>) -> &'static str {
    match given {
        Some(version) if !version.is_empty() => version,
        _ => env!("CARGO_PKG_VERSION"),
    }
}

pub fn version_line() -> String {
    serde_json::json!({"version": VERSION, "protocol": PROTOCOL, "features": FEATURES}).to_string()
}

#[derive(Debug, PartialEq, Eq)]
pub enum Command {
    Serve {
        home: PathBuf,
        history_limit: usize,
        /// Whether a Windows host started in a job may start a copy of itself outside it.
        /// `--no-reexec` (that copy's own flag) turns it off.
        reexec: bool,
    },
    Version,
    PeerAccount {
        peer_port: u16,
        own_port: u16,
        daemon_pid: u32,
    },
    Ps {
        /// `--ancestors <pid>`: that process's row and its parents' alone (`ps::ancestors`), not every process.
        ancestors: Option<u32>,
    },
    Files {
        /// Each process once, in the order first named, at most `open_files::MAX_PIDS`.
        pids: Vec<u32>,
    },
    Raise {
        target: RaiseTarget,
    },
    OpenLink {
        url: String,
    },
    ReadFile {
        /// The most bytes read, from 1 to `read_file::MAX_BYTES`.
        max: u64,
        path: String,
    },
    /// Types the words on stdin into the agent's console (typing.rs), with Enter, once per `id`.
    Type {
        pid: u32,
        /// The process's start as `ps --json` gave it, so a pid taken by another process is never typed into.
        start: String,
        /// The program's file name as `ps --json` gave it.
        exe: String,
        id: String,
        /// How the caller knows it rests: Muse's session.jsonl as it judged the turn over, or its welcome alone.
        rest: crate::typing::Rest,
        /// The caller's whole time for the call, in ms: the answer comes before it.
        within: u64,
    },
}

/// Whose window `raise` brings forward: a process, or every process of one program.
#[derive(Debug, PartialEq, Eq)]
pub enum RaiseTarget {
    Pid(u32),
    /// A program's file name, compared without case.
    Exe(String),
}

/// The apps whose links `open-link` opens (windowsRaise.ts holds the same four): no web, file or
/// other link reaches the shell.
const LINK_SCHEMES: [&str; 4] = ["claude://", "codex://", "vscode://", "cursor://"];

/// A program's file name alone, so a raise never names a path: no folder or drive, `.exe` in any
/// case, and no longer than Windows allows a file name.
fn program_file_name(exe: &str) -> bool {
    !exe.contains(['\\', '/', ':'])
        && exe.to_ascii_lowercase().ends_with(".exe")
        && exe.chars().count() <= 255
}

/// `read-file`'s `--max`: ASCII digits alone, no sign, from 1 to `MAX_BYTES`.
fn read_file_max(max: &str) -> Option<u64> {
    if max.is_empty() || !max.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    max.parse().ok().filter(|max| (1..=MAX_BYTES).contains(max))
}

/// One of the four apps' links, within a URL's usual limit, with nothing that could split it.
fn app_link(url: &str) -> bool {
    LINK_SCHEMES.iter().any(|scheme| url.starts_with(scheme))
        && url.chars().count() <= 2_048
        && !url.chars().any(|c| c.is_control() || c.is_whitespace())
}

pub fn parse(args: &[String]) -> Result<Command, String> {
    let mut args = args.iter().map(String::as_str);
    match args.next() {
        Some("version") => Ok(Command::Version),
        Some("ps") => match (args.next(), args.next(), args.next(), args.next()) {
            (Some("--json"), None, ..) => Ok(Command::Ps { ancestors: None }),
            (Some("--json"), Some("--ancestors"), pid, None) => match pid.map(str::parse) {
                Some(Ok(pid @ 1..)) => Ok(Command::Ps {
                    ancestors: Some(pid),
                }),
                _ => Err("ps: --ancestors takes a process id".into()),
            },
            _ => Err("ps takes --json [--ancestors <pid>]".into()),
        },
        Some("files") => {
            if args.next() != Some("--json") {
                return Err("files takes --json <pid>…".into());
            }
            let mut pids = Vec::new();
            for pid in args {
                let Ok(pid @ 1..) = pid.parse::<u32>() else {
                    return Err("files: --json takes process ids".into());
                };
                if !pids.contains(&pid) {
                    pids.push(pid);
                }
                if pids.len() > crate::open_files::MAX_PIDS {
                    return Err("files: too many processes".into());
                }
            }
            if pids.is_empty() {
                return Err("files takes --json <pid>…".into());
            }
            Ok(Command::Files { pids })
        }
        Some("raise") => {
            let target = match (args.next(), args.next(), args.next()) {
                (Some("--pid"), Some(pid), None) => match pid.parse() {
                    Ok(pid @ 1..) => RaiseTarget::Pid(pid),
                    _ => return Err("raise: --pid takes a process id".into()),
                },
                (Some("--exe"), Some(exe), None) if program_file_name(exe) => {
                    RaiseTarget::Exe(exe.into())
                }
                _ => return Err("raise needs --pid <n> or --exe <name.exe>".into()),
            };
            Ok(Command::Raise { target })
        }
        Some("open-link") => match (args.next(), args.next()) {
            (Some(url), None) if app_link(url) => Ok(Command::OpenLink { url: url.into() }),
            _ => Err("open-link takes one claude://, codex://, vscode:// or cursor:// link".into()),
        },
        // Its errors never echo an argument: it may be a path.
        Some("read-file") => match (
            args.next(),
            args.next(),
            args.next(),
            args.next(),
            args.next(),
        ) {
            (Some("--max"), Some(max), Some("--"), Some(path), None) => {
                let max = read_file_max(max).ok_or("read-file: --max takes 1 to 20971521 bytes")?;
                // A device or raw path is let through, for read-file to refuse as outside the
                // folder rather than as usage, which reads as an older host.
                if !(windows_absolute(path) || namespaced(path)) {
                    return Err("read-file takes one absolute path".into());
                }
                Ok(Command::ReadFile {
                    max,
                    path: path.into(),
                })
            }
            _ => Err("read-file takes --max <bytes> -- <path>".into()),
        },
        // Its errors never echo an argument.
        Some("type") => {
            const USE: &str = "type takes --pid <n> --start <marker> --exe <name.exe> --id <id> (--record <session.jsonl> --length <bytes> --written w:<FILETIME> | --fresh) --within <ms>, the words on stdin";
            let flags = [
                "--pid",
                "--start",
                "--exe",
                "--id",
                "--record",
                "--length",
                "--written",
                "--within",
            ];
            let mut given: Vec<&str> = args.collect();
            // A Muse never prompted has no record: `--fresh` stands for its three flags, read as one empty record.
            let fresh = given.len() == 11 && given[8] == "--fresh";
            if fresh {
                given.splice(8..9, ["--record", "", "--length", "", "--written", ""]);
            }
            if given.len() != flags.len() * 2
                || flags
                    .iter()
                    .enumerate()
                    .any(|(at, flag)| given[at * 2] != *flag)
            {
                return Err(USE.into());
            }
            let value = |flag: usize| given[flag * 2 + 1];
            let Ok(pid @ 1..) = value(0).parse::<u32>() else {
                return Err(USE.into());
            };
            let marker = |text: &str, most: usize| {
                !text.is_empty() && text.len() <= most && text.bytes().all(|b| b.is_ascii_graphic())
            };
            let record = value(4);
            // Muse's own record on a disk of this computer: no share, no device, nothing else.
            let muses = record.len() <= 1_024
                && windows_absolute(record)
                && record.as_bytes().get(1) == Some(&b':')
                && !namespaced(record)
                && record.rsplit(['\\', '/']).next() == Some("session.jsonl");
            let number = |flag: usize| {
                Some(value(flag))
                    .filter(|digits| {
                        !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit())
                    })
                    .and_then(|digits| digits.parse::<u64>().ok())
                    .filter(|number| *number > 0)
            };
            // As `ps --json` gives a start: "w:" and a FILETIME.
            let written = value(6).strip_prefix("w:").and_then(|ticks| {
                (!ticks.is_empty() && ticks.bytes().all(|b| b.is_ascii_digit()))
                    .then(|| ticks.parse::<u64>().ok())
                    .flatten()
                    .filter(|ticks| *ticks > 0)
            });
            // The caller's whole time for the call, start to answer: it ends the helper a moment after.
            let within = number(7).filter(|ms| (2_000..=60_000).contains(ms));
            let rest = if fresh {
                Some(crate::typing::Rest::Welcome)
            } else {
                match (number(5), written) {
                    (Some(length), Some(written)) if muses => Some(crate::typing::Rest::Record {
                        record: record.into(),
                        length,
                        written,
                    }),
                    _ => None,
                }
            };
            match (rest, within) {
                (Some(rest), Some(within))
                    if marker(value(1), 64)
                        && marker(value(3), 128)
                        && program_file_name(value(2)) =>
                {
                    Ok(Command::Type {
                        pid,
                        start: value(1).into(),
                        exe: value(2).into(),
                        id: value(3).into(),
                        rest,
                        within,
                    })
                }
                _ => Err(USE.into()),
            }
        }
        Some("peer-account") => {
            let (mut peer_port, mut own_port, mut daemon_pid) = (None, None, None);
            while let Some(arg) = args.next() {
                let value = args.next().ok_or("peer-account flags need values")?;
                let bad = || format!("peer-account: {arg} takes a number");
                match arg {
                    "--peer-port" => peer_port = Some(value.parse().map_err(|_| bad())?),
                    "--own-port" => own_port = Some(value.parse().map_err(|_| bad())?),
                    "--daemon-pid" => daemon_pid = Some(value.parse().map_err(|_| bad())?),
                    _ => return Err(USAGE.into()),
                }
            }
            match (peer_port, own_port, daemon_pid) {
                (Some(peer_port @ 1..), Some(own_port @ 1..), Some(daemon_pid)) => {
                    Ok(Command::PeerAccount {
                        peer_port,
                        own_port,
                        daemon_pid,
                    })
                }
                _ => Err("peer-account needs --peer-port, --own-port and --daemon-pid".into()),
            }
        }
        Some("serve") => {
            let mut home = None;
            let mut history_limit = DEFAULT_HISTORY_LIMIT;
            let mut reexec = true;
            while let Some(arg) = args.next() {
                match arg {
                    "--no-reexec" => reexec = false,
                    "--home" => {
                        let dir = args.next().ok_or("--home needs a directory")?;
                        // Never a folder off this computer (#5070): the host keeps its runtime files there.
                        if crate::local_path::refused_on(dir, cfg!(windows)) {
                            return Err(crate::local_path::refusal("--home"));
                        }
                        home = Some(PathBuf::from(dir))
                    }
                    "--history-limit" => {
                        history_limit = args
                            .next()
                            .and_then(|n| n.parse().ok())
                            .ok_or("--history-limit needs a number")?
                    }
                    other => return Err(format!("unknown argument {other}")),
                }
            }
            Ok(Command::Serve {
                home: home.ok_or("serve needs --home")?,
                history_limit,
                reexec,
            })
        }
        _ => Err(USAGE.into()),
    }
}

pub fn main() {
    // An argument that is no Unicode is usage, and never echoed: it may be a path.
    let args: Option<Vec<String>> = std::env::args_os()
        .skip(1)
        .map(|arg| arg.into_string().ok())
        .collect();
    let parsed = args.ok_or_else(|| "arguments must be Unicode".to_owned());
    match parsed.and_then(|args| parse(&args)) {
        Ok(Command::Version) => println!("{}", version_line()),
        Ok(Command::Ps { ancestors }) => ps(ancestors),
        Ok(Command::Files { pids }) => files(&pids),
        Ok(Command::Raise { target }) => raise(target),
        Ok(Command::OpenLink { url }) => open_link(&url),
        Ok(Command::ReadFile { max, path }) => read_file(max, &path),
        Ok(Command::Type {
            pid,
            start,
            exe,
            id,
            rest,
            within,
        }) => type_words(pid, &start, &exe, &id, &rest, within),
        Ok(Command::PeerAccount {
            peer_port,
            own_port,
            daemon_pid,
        }) => peer_account(peer_port, own_port, daemon_pid),
        Ok(Command::Serve {
            home,
            history_limit,
            reexec,
        }) => {
            // Before anything else the host does: the daemon starts it with no stdio, so the log
            // file is where its diagnostics go (stderr still has them for a host run by hand).
            crate::logfile::install(&home);
            log::info!(
                "harness-pty {} (protocol {PROTOCOL}) serving {} (pid {})",
                VERSION,
                home.display(),
                std::process::id()
            );
            if let Err(err) = serve(&home, history_limit, reexec) {
                log::error!("harness-pty: {err}");
                log::logger().flush();
                std::process::exit(1);
            }
        }
        Err(err) => {
            eprintln!("{err}\n{USAGE}");
            std::process::exit(2);
        }
    }
}

/// `type`: one JSON line, `{"typed":true}` or `{"typed":false,"why":…}` (typing.rs), on Windows; elsewhere exit 3,
/// where agents run in Harness's own terminals.
fn type_words(pid: u32, start: &str, exe: &str, id: &str, rest: &crate::typing::Rest, within: u64) {
    #[cfg(windows)]
    {
        use std::io::Read;
        use std::sync::Arc;
        use std::sync::atomic::{AtomicBool, Ordering};
        use windows_sys::Win32::Storage::FileSystem::{FILE_TYPE_PIPE, GetFileType, WriteFile};
        use windows_sys::Win32::System::Console::{GetStdHandle, STD_OUTPUT_HANDLE};

        use crate::typing::{MARGIN, MOST_BYTES, Typed, answer, type_message, words_of};

        // The answer goes only to a pipe: a console handle is closed as the helper leaves its console, and its
        // number may be used again for the agent's screen.
        let out = unsafe { GetStdHandle(STD_OUTPUT_HANDLE) } as usize;
        if unsafe { GetFileType(out as _) } != FILE_TYPE_PIPE {
            eprintln!("type: answers to a pipe alone");
            std::process::exit(2);
        }
        let began = std::time::Instant::now();
        let within = std::time::Duration::from_millis(within);
        let until = began + within - MARGIN;
        let Some(home) = crate::harness_home::home(|name| std::env::var_os(name)) else {
            eprintln!("type: this account has no home");
            std::process::exit(1);
        };
        let typed = Typed::new(
            &crate::harness_home::harness_root(&home, crate::harness_home::Root::State)
                .join("typing"),
        );
        let progress = typed.progress();
        let answered = Arc::new(AtomicBool::new(false));
        let say = move |line: String| {
            let line = format!("{line}\n");
            let mut written = 0u32;
            unsafe {
                WriteFile(
                    out as _,
                    line.as_ptr(),
                    line.len() as u32,
                    &mut written,
                    std::ptr::null_mut(),
                )
            };
        };
        // A console call that hangs (text selected in a console window), or words that never end, end the helper:
        // an Enter never goes late, after the person has gone on.
        let watch = Arc::clone(&answered);
        std::thread::spawn(move || {
            std::thread::sleep(within.saturating_sub(began.elapsed()));
            if !watch.swap(true, Ordering::SeqCst) {
                say(answer(Err(progress.cut_short())));
                std::process::exit(0);
            }
        });
        let mut bytes = Vec::with_capacity(MOST_BYTES + 1);
        if std::io::stdin()
            .take(MOST_BYTES as u64 + 1)
            .read_to_end(&mut bytes)
            .is_err()
        {
            eprintln!("type: the words could not be read");
            std::process::exit(2);
        }
        // Over the limit or not UTF-8 is wrong use; the words are never echoed, nor cut.
        let Some(words) = words_of(&bytes) else {
            eprintln!("type: the words must be UTF-8, at most {MOST_BYTES} bytes");
            std::process::exit(2);
        };
        let result =
            words.and_then(|words| type_message(pid, start, exe, id, rest, &words, &typed, until));
        if !answered.swap(true, Ordering::SeqCst) {
            say(answer(result));
        }
    }
    #[cfg(not(windows))]
    {
        let _ = (pid, start, exe, id, rest, within);
        println!("{{\"unsupported\":true}}");
        std::process::exit(3);
    }
}

/// `peer-account`: `yes` or `no: <why>` on Windows; elsewhere exit 3, where the daemon has its own
/// lookup (cli/src/lib/peerAccount.ts).
fn peer_account(peer_port: u16, own_port: u16, daemon_pid: u32) {
    #[cfg(windows)]
    match crate::peer::ask(peer_port, own_port, daemon_pid) {
        crate::peer::Verdict::Yes => println!("yes"),
        crate::peer::Verdict::No(why) => println!("no: {why}"),
    }
    #[cfg(not(windows))]
    {
        let _ = (peer_port, own_port, daemon_pid);
        println!("{{\"unsupported\":true}}");
        std::process::exit(3);
    }
}

/// `raise`: `raised`, `refused` or `none` on Windows (raise.rs); elsewhere exit 3, where the
/// devices raise an app by other means.
fn raise(target: RaiseTarget) {
    #[cfg(windows)]
    println!("{}", crate::raise::raise(&target));
    #[cfg(not(windows))]
    {
        let _ = target;
        println!("{{\"unsupported\":true}}");
        std::process::exit(3);
    }
}

/// `open-link`: `opened` or `refused` on Windows (raise.rs); elsewhere exit 3.
fn open_link(url: &str) {
    #[cfg(windows)]
    println!("{}", crate::raise::open_link(url));
    #[cfg(not(windows))]
    {
        let _ = url;
        println!("{{\"unsupported\":true}}");
        std::process::exit(3);
    }
}

/// `read-file`: one answer line and the file's bytes on Windows (read_file.rs); elsewhere exit 3,
/// where the CLI reads the file itself.
fn read_file(max: u64, path: &str) {
    #[cfg(windows)]
    std::process::exit(crate::read_file::run(max, path));
    #[cfg(not(windows))]
    {
        let _ = (max, path);
        println!("{{\"unsupported\":true}}");
        std::process::exit(3);
    }
}

/// `ps --json`: `{"rows":[…]}` on Windows, every process, or with `--ancestors` one process and its
/// parents; elsewhere `{"unsupported":true}`, exit 3 (the daemon reads `ps` there).
fn ps(ancestors: Option<u32>) {
    #[cfg(windows)]
    match ancestors.map_or_else(crate::ps::snapshot, crate::ps::ancestors) {
        Ok(rows) => println!("{}", serde_json::json!({ "rows": rows })),
        Err(err) => {
            eprintln!("harness-pty: process table: {err}");
            std::process::exit(1);
        }
    }
    #[cfg(not(windows))]
    {
        let _ = ancestors;
        println!("{{\"unsupported\":true}}");
        std::process::exit(3);
    }
}

/// `files --json`: `{"rows":[…]}` on Windows, each process's open disk files and folder
/// (open_files.rs); elsewhere `{"unsupported":true}`, exit 3 (the daemon reads `lsof` and `/proc`
/// there).
fn files(pids: &[u32]) {
    #[cfg(windows)]
    println!(
        "{}",
        serde_json::json!({ "rows": crate::open_files::read(pids) })
    );
    #[cfg(not(windows))]
    {
        let _ = pids;
        println!("{{\"unsupported\":true}}");
        std::process::exit(3);
    }
}

/// Create `<home>/run` if it is missing, the owner's alone: mode 0700 on Unix; on Windows a
/// protected DACL that lets only the user in (and that what is created inside inherits), set on
/// a run directory that already exists as well, before anything is written in it.
fn run_dir(home: &Path) -> std::io::Result<PathBuf> {
    let run = home.join("run");
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        std::fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(&run)?;
    }
    #[cfg(windows)]
    {
        std::fs::create_dir_all(home)?;
        crate::transport::windows::secure_dir(&run)?;
    }
    Ok(run)
}

/// Bind the endpoint, publish the discovery file, and serve until killed. Returns at once, with
/// success, when another host already serves this home (or, on Windows, when a copy of this host
/// started outside the job this one is in serves it: `breakaway`).
pub fn serve(home: &Path, history_limit: usize, reexec: bool) -> std::io::Result<()> {
    #[cfg(windows)]
    if reexec && leave_job(home, history_limit) {
        log::info!("a copy of this host started outside its job serves; exiting");
        return Ok(());
    }
    #[cfg(windows)]
    {
        use windows_sys::Win32::System::Console::SetConsoleCtrlHandler;

        // The daemon starts this host in a new process group. Windows then makes its
        // Ctrl+C-ignore setting inheritable, so ConPTY children keep running after ETX.
        // Clear it in the serving host before any pseudoconsole or pane is created.
        if unsafe { SetConsoleCtrlHandler(None, 0) } == 0 {
            return Err(std::io::Error::last_os_error());
        }
    }
    #[cfg(not(windows))]
    let _ = reexec;
    let run = run_dir(home)?;
    // Before the endpoint and the pane counter: one host per home.
    let Some(_lock) = crate::host_lock::take(&run)? else {
        log::info!("another host serves this home; exiting");
        return Ok(());
    };
    // This host is the home's: it alone rotates the log (logfile.rs).
    crate::logfile::own_rotation();
    #[cfg(unix)]
    let bound = {
        use crate::transport::unix;
        // Owner-only from its creation, so no other user can connect before the chmod. The umask
        // is the process's: set while this is the only thread, restored before panes are spawned.
        let old = unsafe { libc::umask(0o177) };
        let bound = unix::bind(&unix::socket_path(&run));
        unsafe { libc::umask(old) };
        bound
    };
    // A new random name each start (transport/windows.rs): a name another process holds is one it
    // happened on, so the next is tried; the home's lock, not the name, keeps one host per home.
    #[cfg(windows)]
    let bound = {
        use crate::transport::{Bound, windows};
        let mut bound = windows::bind(&windows::pipe_name_for(home)?);
        for _ in 1..PIPE_NAME_TRIES {
            if !matches!(bound, Ok(Bound::Taken)) {
                break;
            }
            log::warn!("the pipe name drawn is taken; drawing another");
            bound = windows::bind(&windows::pipe_name_for(home)?);
        }
        bound
    };
    match bound? {
        crate::transport::Bound::Listening(listener) => {
            publish_and_serve(listener, &run, history_limit)
        }
        // This host holds the home's lock, so no other host of this home has the endpoint:
        // another process squats on the name (on Windows, on every random name drawn). The
        // discovery file (a dead host's) may point at it; set it aside so no client follows it.
        crate::transport::Bound::Taken => {
            set_discovery_aside(&run);
            Err(std::io::Error::new(
                std::io::ErrorKind::AddrInUse,
                "pipe name held by another process",
            ))
        }
    }
}

/// Move this build's `pty-host-<instance>.json` to `.json.stale`, when there is one.
fn set_discovery_aside(run: &Path) {
    let file = crate::discovery::file_path(run);
    let mut aside = file.clone().into_os_string();
    aside.push(".stale");
    match crate::files::rename(&file, Path::new(&aside)) {
        Err(err) if err.kind() != std::io::ErrorKind::NotFound => {
            log::error!("cannot set the old discovery file aside: {err}")
        }
        _ => {}
    }
}

/// Windows: start a copy of this host outside the job it is in, if it is in one. True when the
/// copy serves and this process should exit.
#[cfg(windows)]
fn leave_job(home: &Path, history_limit: usize) -> bool {
    use crate::breakaway::{Left, in_job, spawn_copy};
    let in_job = in_job().unwrap_or_else(|err| {
        log::warn!("cannot tell whether the host is in a job: {err}");
        false
    });
    let args: Vec<std::ffi::OsString> = vec![
        "serve".into(),
        "--home".into(),
        home.as_os_str().to_owned(),
        "--history-limit".into(),
        history_limit.to_string().into(),
        "--no-reexec".into(),
    ];
    let left = crate::breakaway::leave_job(
        in_job,
        |flags| spawn_copy(&args, flags),
        |warning| log::warn!("{warning}"),
    );
    matches!(left, Left::BrokeAway | Left::Detached)
}

fn publish_and_serve<L: crate::transport::Listener>(
    listener: L,
    run: &Path,
    history_limit: usize,
) -> std::io::Result<()> {
    let info = crate::server::HostInfo {
        token: uuid::Uuid::new_v4().to_string(),
        instance: crate::instance::current(),
        version: VERSION.to_owned(),
        pid: std::process::id(),
    };
    // Before the host is published: a host that cannot keep its pane counter must not serve.
    let (panes, events) =
        crate::panes::Panes::persistent(history_limit, info.instance.clone(), run)?;
    crate::discovery::write(
        run,
        &crate::discovery::Discovery {
            protocol: PROTOCOL,
            instance: info.instance.clone(),
            endpoint: listener.endpoint(),
            pid: info.pid,
            version: info.version.clone(),
            token: info.token.clone(),
        },
    )?;
    log::info!("listening as {} on {}", info.instance, listener.endpoint());
    let published = (crate::discovery::file_path(run), listener.endpoint());
    // Once: the connection that was granted it and its reply's deadline (server.rs) may both call it;
    // the second waits in `call_once` while the first exits.
    let once = std::sync::Once::new();
    let on_shutdown = std::sync::Arc::new(move || {
        once.call_once(|| {
            let (discovery, endpoint) = &published;
            // The discovery file first: a client must not find a host that is about to be gone.
            // This host holds the home's lock, so the file is its own. The pane counter and the
            // lock stay: pane ids never repeat for the home and protocol.
            let _ = std::fs::remove_file(discovery);
            #[cfg(unix)]
            let _ = std::fs::remove_file(endpoint);
            #[cfg(not(unix))]
            let _ = endpoint;
            std::process::exit(0);
        })
    });
    crate::server::run(listener, panes, events, info, on_shutdown)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::typing::Rest;

    fn args(a: &[&str]) -> Vec<String> {
        a.iter().map(|s| s.to_string()).collect()
    }

    #[test]
    fn version_line_is_json_with_protocol() {
        let v: serde_json::Value = serde_json::from_str(&version_line()).unwrap();
        assert_eq!(v["version"], VERSION);
        assert_eq!(v["protocol"], PROTOCOL);
        assert_eq!(v["features"], serde_json::json!(["seed", "type"]));
    }

    #[test]
    fn a_release_build_reports_the_cli_release_version() {
        // The release builds the host with the CLI's version, so its folder runtime\pty\<version>\ and the
        // `version` in its discovery file are the version current-pty names. A plain build keeps the crate's.
        assert_eq!(release_version(Some("0.3.120")), "0.3.120");
        assert_eq!(release_version(None), env!("CARGO_PKG_VERSION"));
        // An unset workflow input arrives as an empty string, never as a version.
        assert_eq!(release_version(Some("")), env!("CARGO_PKG_VERSION"));
    }

    #[test]
    fn parses_type_with_the_process_it_was_read_as_the_message_and_its_record() {
        let given = [
            "type",
            "--pid",
            "42",
            "--start",
            "w:133500000000000000",
            "--exe",
            "muse-bin-1.5.5-R11585.1.exe",
            "--id",
            "m-01",
            "--record",
            r"C:\Users\a\.local\share\muse\sessions\2026\12\30\s1\session.jsonl",
            "--length",
            "4096",
            "--written",
            "w:134116000000000000",
            "--within",
            "20000",
        ];
        assert_eq!(
            parse(&args(&given)),
            Ok(Command::Type {
                pid: 42,
                start: "w:133500000000000000".into(),
                exe: "muse-bin-1.5.5-R11585.1.exe".into(),
                id: "m-01".into(),
                rest: Rest::Record {
                    record: r"C:\Users\a\.local\share\muse\sessions\2026\12\30\s1\session.jsonl"
                        .into(),
                    length: 4096,
                    written: 134_116_000_000_000_000,
                },
                within: 20_000,
            })
        );
        let long = "m".repeat(129);
        for (at, bad) in [
            (2, "0"),
            (4, ""),
            (6, r"C:\a.exe"),
            (8, ""),
            (8, "m\nx"),
            // The words never come as an argument: arguments can be read in the process list.
            (8, long.as_str()),
            (10, r"\\server\share\session.jsonl"),
            (10, r"\\?\C:\x\session.jsonl"),
            (10, r"s1\session.jsonl"),
            (10, r"C:\x\notes.txt"),
            (12, "-1"),
            (12, "x"),
            (12, "0"),
            (14, ""),
            (14, "x"),
            (14, "134116000000000000"),
            (14, "w:0"),
            (14, "w:"),
            (16, "1999"),
            (16, "60001"),
            (16, "x"),
            (16, ""),
            (11, "--size"),
        ] {
            let mut wrong = given.to_vec();
            wrong[at] = bad;
            assert!(parse(&args(&wrong)).is_err(), "{at} {bad:?}");
        }
        assert!(parse(&args(&given[..14])).is_err());
        assert!(parse(&args(&given[..16])).is_err());
        let mut more = given.to_vec();
        more.push("hello");
        assert!(parse(&args(&more)).is_err());
    }

    #[test]
    fn parses_type_into_a_muse_never_prompted() {
        // No record yet: `--fresh` in its place, and the welcome alone tells it rests.
        let given = [
            "type",
            "--pid",
            "42",
            "--start",
            "w:133500000000000000",
            "--exe",
            "muse-bin-1.5.5-R11585.1.exe",
            "--id",
            "m-01",
            "--fresh",
            "--within",
            "20000",
        ];
        assert_eq!(
            parse(&args(&given)),
            Ok(Command::Type {
                pid: 42,
                start: "w:133500000000000000".into(),
                exe: "muse-bin-1.5.5-R11585.1.exe".into(),
                id: "m-01".into(),
                rest: Rest::Welcome,
                within: 20_000,
            })
        );
        for (at, bad) in [
            (9, "--record"),
            (9, "--fresher"),
            (10, "--length"),
            (11, "1999"),
            (2, "0"),
        ] {
            let mut wrong = given.to_vec();
            wrong[at] = bad;
            assert!(parse(&args(&wrong)).is_err(), "{at} {bad:?}");
        }
        let mut both = given.to_vec();
        both.splice(10..10, ["--record", r"C:\x\session.jsonl"]);
        assert!(parse(&args(&both)).is_err());
        assert!(parse(&args(&given[..11])).is_err());
    }

    #[test]
    fn parses_commands() {
        assert_eq!(parse(&args(&["version"])), Ok(Command::Version));
        assert_eq!(
            parse(&args(&["ps", "--json"])),
            Ok(Command::Ps { ancestors: None })
        );
        assert_eq!(
            parse(&args(&["ps", "--json", "--ancestors", "42"])),
            Ok(Command::Ps {
                ancestors: Some(42)
            })
        );
        for bad in [
            &["ps", "--json", "--ancestors", "0"][..],
            &["ps", "--json", "--ancestors", "x"],
            &["ps", "--json", "--ancestors"],
            &["ps", "--json", "--ancestors", "42", "7"],
            &["ps", "--ancestors", "42"],
        ] {
            assert!(parse(&args(bad)).is_err(), "{bad:?}");
        }
        assert_eq!(
            parse(&args(&["raise", "--pid", "4242"])),
            Ok(Command::Raise {
                target: RaiseTarget::Pid(4242)
            })
        );
        assert_eq!(
            parse(&args(&["raise", "--exe", "Code.EXE"])),
            Ok(Command::Raise {
                target: RaiseTarget::Exe("Code.EXE".into())
            })
        );
        assert_eq!(
            parse(&args(&[
                "open-link",
                "vscode://anthropic.claude-code/open?session=1"
            ])),
            Ok(Command::OpenLink {
                url: "vscode://anthropic.claude-code/open?session=1".into()
            })
        );
        assert_eq!(
            parse(&args(&[
                "peer-account",
                "--peer-port",
                "5000",
                "--own-port",
                "18473",
                "--daemon-pid",
                "42"
            ])),
            Ok(Command::PeerAccount {
                peer_port: 5000,
                own_port: 18473,
                daemon_pid: 42
            })
        );
        assert!(parse(&args(&["peer-account", "--peer-port", "5000"])).is_err());
        assert!(
            parse(&args(&[
                "peer-account",
                "--peer-port",
                "0",
                "--own-port",
                "1",
                "--daemon-pid",
                "1"
            ]))
            .is_err()
        );
        assert!(
            parse(&args(&[
                "peer-account",
                "--peer-port",
                "x",
                "--own-port",
                "1",
                "--daemon-pid",
                "1"
            ]))
            .is_err()
        );
        assert!(
            parse(&args(&[
                "peer-account",
                "--peer-port",
                "70000",
                "--own-port",
                "1",
                "--daemon-pid",
                "1"
            ]))
            .is_err()
        );
        // A home off this computer is refused on Windows, by the flag's name (#5070).
        for home in [r"\\127.0.0.1\x", "//127.0.0.1/x", "C:x"] {
            let parsed = parse(&args(&["serve", "--home", home]));
            if cfg!(windows) {
                assert_eq!(
                    parsed,
                    Err("--home must be a full path on this computer.".into())
                );
            } else {
                assert!(parsed.is_ok());
            }
        }
        assert_eq!(
            parse(&args(&["serve", "--home", "/h"])),
            Ok(Command::Serve {
                home: "/h".into(),
                history_limit: DEFAULT_HISTORY_LIMIT,
                reexec: true,
            })
        );
        assert_eq!(
            parse(&args(&["serve", "--history-limit", "50", "--home", "/h"])),
            Ok(Command::Serve {
                home: "/h".into(),
                history_limit: 50,
                reexec: true,
            })
        );
        assert_eq!(
            parse(&args(&["serve", "--home", "/h", "--no-reexec"])),
            Ok(Command::Serve {
                home: "/h".into(),
                history_limit: DEFAULT_HISTORY_LIMIT,
                reexec: false,
            })
        );
        assert!(parse(&args(&["serve"])).is_err());
        assert!(parse(&args(&["serve", "--home"])).is_err());
        assert!(parse(&args(&["serve", "--home", "/h", "--x"])).is_err());
        assert!(parse(&args(&["ps"])).is_err());
        assert!(parse(&args(&[])).is_err());
    }

    #[test]
    fn parses_files() {
        assert_eq!(
            parse(&args(&["files", "--json", "7", "8"])),
            Ok(Command::Files { pids: vec![7, 8] })
        );
        // Each process once, in the order first named.
        assert_eq!(
            parse(&args(&["files", "--json", "8", "7", "8"])),
            Ok(Command::Files { pids: vec![8, 7] })
        );
        let distinct = |n: u32| -> Vec<String> {
            let pids = (1..=n).map(|pid| pid.to_string());
            args(&["files", "--json"]).into_iter().chain(pids).collect()
        };
        assert_eq!(
            parse(&distinct(32)),
            Ok(Command::Files {
                pids: (1..=32).collect()
            })
        );
        assert!(parse(&distinct(33)).is_err());
        for bad in [
            &["files"][..],
            &["files", "--json"],
            &["files", "7"],
            &["files", "--json", "0"],
            &["files", "--json", "x"],
            &["files", "--json", "7", "--x"],
        ] {
            assert!(parse(&args(bad)).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn parses_read_file() {
        for (max, path, want) in [
            ("1", r"C:\x", 1),
            ("20971521", "c:/x", 20_971_521),
            ("5", r"\\srv\share\x", 5),
            ("5", r"\??\C:\x", 5),
        ] {
            assert_eq!(
                parse(&args(&["read-file", "--max", max, "--", path])),
                Ok(Command::ReadFile {
                    max: want,
                    path: path.into()
                }),
                "{max} {path}"
            );
        }
        let path = r"C:\x";
        for bad in [
            &["read-file"][..],
            &["read-file", "--max", "5", "--"],
            &["read-file", "--max", "0", "--", path],
            &["read-file", "--max", "20971522", "--", path],
            &["read-file", "--max", "", "--", path],
            &["read-file", "--max", "x", "--", path],
            &["read-file", "--max", "-1", "--", path],
            &["read-file", "--max", "+5", "--", path],
            &["read-file", "--max", "99999999999999999999", "--", path],
            &["read-file", "--max", "5", path],
            &["read-file", "--", path],
            &["read-file", "--max", "5", "--", path, path],
            &["read-file", "--max", "5", "--", r"secret\file"],
            &["read-file", "--max", "5", "--", "C:x"],
            &["read-file", "--max", "5", "--", r"\x"],
        ] {
            assert!(parse(&args(bad)).is_err(), "{bad:?}");
        }
    }

    #[test]
    fn refuses_bad_raise_and_link_arguments() {
        let long_exe = format!("{}.exe", "a".repeat(252));
        let long_url = format!("claude://{}", "a".repeat(2_049 - "claude://".len()));
        for bad in [
            &["raise", "--pid", "1", "--exe", "Code.exe"][..],
            &["raise", "--exe", "Code.exe", "--pid", "1"],
            &["raise"],
            &["raise", "--pid"],
            &["raise", "--pid", "0"],
            &["raise", "--pid", "x"],
            &["raise", "--exe", "C:\\x\\Code.exe"],
            &["raise", "--exe", "x/Code.exe"],
            &["raise", "--exe", "C:Code.exe"],
            &["raise", "--exe", "code"],
            &["raise", "--exe", &long_exe],
            &["raise", "--title", "Code"],
            &["open-link"],
            &["open-link", "http://x"],
            &["open-link", "file:///c:/x"],
            &["open-link", "vscode:x"],
            &["open-link", "vscode://a b"],
            &["open-link", "vscode://a\tb"],
            &["open-link", "vscode://a\nb"],
            &["open-link", &long_url],
            &["open-link", "vscode://a", "codex://b"],
        ] {
            assert!(parse(&args(bad)).is_err(), "{bad:?}");
        }
        // The limits themselves are taken.
        assert!(
            parse(&args(&[
                "raise",
                "--exe",
                &format!("{}.exe", "a".repeat(251))
            ]))
            .is_ok()
        );
        assert!(parse(&args(&["open-link", &long_url[..2_048]])).is_ok());
        for scheme in ["claude", "codex", "vscode", "cursor"] {
            assert!(
                parse(&args(&["open-link", &format!("{scheme}://x")])).is_ok(),
                "{scheme}"
            );
        }
    }

    #[test]
    fn run_dir_is_created() {
        let home = tempfile::tempdir().unwrap();
        let run = run_dir(&home.path().join("nested")).unwrap();
        assert!(run.is_dir());
        #[cfg(windows)]
        {
            use crate::transport::windows::file_dacl;
            // Only the user, inherited by what is made inside.
            file_dacl(&run).assert_users_alone(true);
            // A run directory that exists already is made the user's alone as well.
            let open = home.path().join("open");
            std::fs::create_dir_all(open.join("run")).unwrap();
            assert!(!file_dacl(&open.join("run")).protected);
            run_dir(&open).unwrap();
            file_dacl(&open.join("run")).assert_users_alone(true);
            // A file made in it has nobody else's entries either.
            std::fs::write(open.join("run").join("x"), "x").unwrap();
            file_dacl(&open.join("run").join("x")).assert_only_user_entries();
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                std::fs::metadata(&run).unwrap().permissions().mode() & 0o777,
                0o700
            );
        }
    }
}
