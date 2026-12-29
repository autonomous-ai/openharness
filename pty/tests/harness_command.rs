//! The real `harness` binary, installed as install.ps1 installs it: `<root>\bin\harness.exe`, beside the pointers
//! it reads. It runs the CLI they name with its arguments untouched, in the caller's working folder and
//! environment but for Node's own settings and, on Windows, the computer's own Windows folder, and exits with the
//! CLI's exit code. A broken install says so in one sentence and exits 3.
#[cfg(windows)]
use std::ffi::OsString;
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};

use harness_pty::command::BROKEN;

mod common;

const HARNESS: &str = env!("CARGO_BIN_EXE_harness");

/// The fake CLI prints its own name, what it was given and where it ran, and exits with the code `exit=<n>` asks for.
const CLI_JS: &str = "const a = process.argv.slice(2)\n\
console.log(JSON.stringify({ script: 'cli.js', args: a, cwd: process.cwd(), env: process.env.HARNESS_COMMAND_TEST ?? null }))\n\
const exit = a.find((x) => x.startsWith('exit='))\n\
process.exitCode = exit ? Number(exit.slice(5)) : 0\n";

/// The fake inbox follower prints its own name and what it was given. An ES module, as the real inbox.mjs is.
const INBOX_MJS: &str = "console.log(JSON.stringify({ script: 'inbox.mjs', args: process.argv.slice(2) }))\n";

/// Prints what it was typed and exits 7. It leaves a process running as it leaves an engine's command
/// (`cli/src/lib/engineProcess.ts`): detached, with stdio of its own, until the file it was given is there, or a minute
/// is over.
const LEAVING_CLI_JS: &str = "const fs = require('node:fs')\n\
const [node, letGo, gone] = process.argv.slice(2)\n\
const left = `const fs = require('node:fs')\n\
const [, letGo, gone] = process.argv\n\
setInterval(() => { if (fs.existsSync(letGo)) { fs.writeFileSync(gone, ''); process.exit() } }, 50)\n\
setTimeout(() => process.exit(), 60000)`\n\
require('node:child_process').spawn(node, ['-e', left, letGo, gone], { detached: true, windowsHide: true, stdio: 'ignore' }).unref()\n\
const typed = Buffer.alloc(16)\n\
fs.writeSync(1, typed.subarray(0, fs.readSync(0, typed)))\n\
fs.writeSync(2, 'an error')\n\
process.exitCode = 7\n";

/// The follower's line, as the plugin's mod runs it (`device.js`).
const FOLLOWER: [&str; 4] = ["device", "claude", "inbox", "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d"];

/// A Node to run the fake CLI with: $NODE, or the first one on PATH. With none, the test is skipped on a Rust-only
/// machine, and fails when `CI` is set (harness_launch.rs has the same rule).
fn node() -> Option<PathBuf> {
    if let Some(path) = std::env::var_os("NODE").map(PathBuf::from).filter(|path| path.is_file()) {
        return Some(path);
    }
    let name = if cfg!(windows) { "node.exe" } else { "node" };
    std::env::split_paths(&std::env::var_os("PATH")?).map(|dir| dir.join(name)).find(|path| path.is_file())
}

/// `<root>\bin\harness.exe`, a copy of the binary under test.
fn command(root: &Path) -> PathBuf {
    let bin = root.join("bin");
    fs::create_dir_all(&bin).unwrap();
    let exe = bin.join(Path::new(HARNESS).file_name().unwrap());
    fs::copy(HARNESS, &exe).unwrap();
    exe
}

/// An install under `root` whose Node is a hard link to the real one (or a copy), inside runtime\.
fn install(root: &Path, node: &Path) -> PathBuf {
    let node = fs::canonicalize(node).unwrap();
    let dir = root.join("runtime").join("node-test");
    fs::create_dir_all(&dir).unwrap();
    let linked = dir.join(node.file_name().unwrap());
    if fs::hard_link(&node, &linked).is_err() {
        fs::copy(&node, &linked).unwrap();
    }
    fs::write(root.join("runtime").join("current-node"), format!("{}\r\n", linked.display())).unwrap();
    let cli = root.join("cli").join("1.2.3");
    fs::create_dir_all(&cli).unwrap();
    fs::write(cli.join("cli.js"), CLI_JS).unwrap();
    fs::write(root.join("cli").join("current"), "1.2.3\r\n").unwrap();
    command(root)
}

/// Runs [command]. A copy just written can be "busy" on Linux for a moment: a test beside this one forked while the copy's
/// file was still open for writing, and that child holds it until it execs (ETXTBSY, seen in PR CI).
fn output_of(command: &mut Command) -> std::process::Output {
    for _ in 0..50 {
        match command.output() {
            Err(error) if error.kind() == std::io::ErrorKind::ExecutableFileBusy => std::thread::sleep(std::time::Duration::from_millis(20)),
            other => return other.unwrap(),
        }
    }
    command.output().unwrap()
}

macro_rules! require_node {
    () => {
        match node() {
            Some(node) => node,
            None => {
                assert!(std::env::var_os("CI").is_none(), "no node on PATH, and CI is set: the runner must have one");
                eprintln!("skipped: no node on PATH");
                return;
            }
        }
    };
}

#[test]
fn passes_every_argument_through_untouched_from_the_callers_folder_and_environment() {
    let node = require_node!();
    let dir = tempfile::tempdir().unwrap();
    let exe = install(dir.path(), &node);
    let work = tempfile::tempdir().unwrap();
    let args = ["send", "a&b", "say \"hi\" & echo pwned > x", "%OS%", "50%", "x^y", "wow!", "two words", "", "a\\\\\"b", "|<>"];
    let out = output_of(Command::new(&exe).args(args).current_dir(work.path()).env("HARNESS_COMMAND_TEST", "seen"));
    assert!(out.status.success(), "{out:?}");
    let report: serde_json::Value = serde_json::from_slice(&out.stdout).unwrap();
    assert_eq!(report["args"], serde_json::json!(args));
    assert_eq!(fs::canonicalize(report["cwd"].as_str().unwrap()).unwrap(), fs::canonicalize(work.path()).unwrap());
    assert_eq!(report["env"], "seen");
    // Nothing ran but the CLI: no file was created by a `> x`.
    assert_eq!(fs::read_dir(work.path()).unwrap().count(), 0);
}

/// Node starts on the release's own settings, whatever the caller's environment says of them
/// (`NODE_START_VARIABLES`): a preload NODE_OPTIONS names does not run, and of the variables Node reads at its start
/// only the three trust ones reach the CLI. Everything else of the caller's environment does.
#[test]
fn node_starts_without_the_callers_node_settings() {
    let node = require_node!();
    let dir = tempfile::tempdir().unwrap();
    let exe = install(dir.path(), &node);
    fs::write(dir.path().join("cli").join("1.2.3").join("cli.js"), "console.log(JSON.stringify(Object.keys(process.env)))\n").unwrap();
    let (preload, ran, ca) = (dir.path().join("preload.cjs"), dir.path().join("preloaded"), dir.path().join("ca.pem"));
    fs::write(&preload, format!("require('node:fs').writeFileSync({}, '')\n", serde_json::json!(ran.to_str().unwrap()))).unwrap();
    fs::write(&ca, "").unwrap();
    let mut command = Command::new(&exe);
    for name in harness_pty::command::NODE_START_VARIABLES {
        command.env(name, "");
    }
    command.env("NODE_OPTIONS", format!("--require={}", preload.display()));
    command.env("NODE_EXTRA_CA_CERTS", &ca).env("SSL_CERT_FILE", &ca).env("SSL_CERT_DIR", dir.path());
    command.env("HARNESS_COMMAND_TEST", "seen");
    let out = output_of(&mut command);
    assert!(out.status.success(), "{out:?}");
    let names: Vec<String> = serde_json::from_slice(&out.stdout).unwrap();
    let mut given: Vec<&str> = names
        .iter()
        .map(String::as_str)
        .filter(|name| harness_pty::command::NODE_START_VARIABLES.iter().chain(&["NODE_EXTRA_CA_CERTS", "SSL_CERT_FILE", "SSL_CERT_DIR", "HARNESS_COMMAND_TEST"]).any(|set| set.eq_ignore_ascii_case(name)))
        .collect();
    given.sort_unstable();
    assert_eq!(given, ["HARNESS_COMMAND_TEST", "NODE_EXTRA_CA_CERTS", "SSL_CERT_DIR", "SSL_CERT_FILE"]);
    assert!(!ran.exists(), "the preload NODE_OPTIONS named ran");
}

/// harness.exe gives node the computer's own Windows folder: `SystemRoot`, `windir` and its drive as `SystemDrive`,
/// each once, whatever the caller's environment says of them.
#[cfg(windows)]
#[test]
fn node_gets_the_computers_own_windows_folder() {
    let node = require_node!();
    let dir = tempfile::tempdir().unwrap();
    let exe = install(dir.path(), &node);
    let report = "const names = ['SystemRoot', 'SystemDrive', 'windir']\n\
const given = Object.keys(process.env).filter((key) => names.some((name) => name.toLowerCase() === key.toLowerCase()))\n\
console.log(JSON.stringify({ values: names.map((name) => process.env[name] ?? null), given: given.length }))\n";
    fs::write(dir.path().join("cli").join("1.2.3").join("cli.js"), report).unwrap();
    let other = tempfile::tempdir().unwrap();
    let out = output_of(
        Command::new(&exe).env("SystemRoot", other.path()).env("SYSTEMDRIVE", other.path()).env("windir", other.path()),
    );
    assert!(out.status.success(), "{out:?}");
    let report: serde_json::Value = serde_json::from_slice(&out.stdout).unwrap();
    let folder = common::windows_folder();
    assert_eq!(report["values"], serde_json::json!([folder, &folder[..2], folder]));
    assert_eq!(report["given"], 3);
}

/// harness.exe gives node one `SystemRoot`, `windir` and `SystemDrive`, the computer's own, and no `NODE_OPTIONS`,
/// whatever copies of those names, in any case, its caller's environment holds.
#[cfg(windows)]
#[test]
fn node_gets_each_name_once_whatever_copies_the_caller_gives() {
    let node = require_node!();
    let dir = tempfile::tempdir().unwrap();
    let exe = install(dir.path(), &node);
    fs::write(dir.path().join("cli").join("1.2.3").join("cli.js"), common::COPIES_CLI_JS).unwrap();
    let (report, preload, ran) = (dir.path().join("report.json"), dir.path().join("preload.cjs"), dir.path().join("preloaded"));
    fs::write(&preload, format!("require('node:fs').writeFileSync({}, '')\n", serde_json::json!(ran.to_str().unwrap()))).unwrap();
    let require = OsString::from(format!("--require={}", preload.display()));
    let (one, two) = (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
    let (one, two) = (one.path().as_os_str(), two.path().as_os_str());
    let environment = common::environment_with(
        &[("HARNESS_TEST_REPORT", report.as_os_str()), ("SYSTEMROOT", one), ("WINDIR", one), ("systemdrive", one), ("NODE_OPTIONS", &require)],
        &[("SystemRoot", two), ("windir", two), ("SystemDrive", two), ("node_options", &require)],
    );
    assert_eq!(common::run_with_environment(&exe, &[], &environment), 0);
    let report: serde_json::Value = serde_json::from_slice(&fs::read(&report).unwrap()).unwrap();
    assert_eq!(report, common::each_name_once());
    assert!(!ran.exists(), "the preload NODE_OPTIONS named ran");
}

#[test]
fn exits_with_the_clis_exit_code() {
    let node = require_node!();
    let dir = tempfile::tempdir().unwrap();
    let exe = install(dir.path(), &node);
    for code in [0, 1, 7, 255] {
        let status = output_of(Command::new(&exe).arg(format!("exit={code}"))).status;
        assert_eq!(status.code(), Some(code));
    }
}

/// Whether [done] comes true in time.
fn comes_true(mut done: impl FnMut() -> bool) -> bool {
    let deadline = Instant::now() + Duration::from_secs(20);
    while !done() {
        if Instant::now() > deadline {
            return false;
        }
        thread::sleep(Duration::from_millis(20));
    }
    true
}

/// On Windows node got harness.exe's own standard handles as well, beside the copies that are its stdio, and what it
/// left running got them from it: whoever read the output waited for the end of that.
#[test]
fn the_callers_pipes_end_with_the_cli_and_not_with_what_it_leaves_running() {
    let node = require_node!();
    let dir = tempfile::tempdir().unwrap();
    let exe = install(dir.path(), &node);
    fs::write(dir.path().join("cli").join("1.2.3").join("cli.js"), LEAVING_CLI_JS).unwrap();
    let (let_go, gone) = (dir.path().join("let-go"), dir.path().join("gone"));
    let (stdin, mut typing) = std::io::pipe().unwrap();
    typing.write_all(b"typed").unwrap();
    let mut command = Command::new(exe);
    command.arg(&node).args([&let_go, &gone]).stdin(stdin);
    let (sender, receiver) = mpsc::channel();
    thread::spawn(move || sender.send(output_of(&mut command)));

    let read = receiver.recv_timeout(Duration::from_secs(20));
    let stdin_ended = read.is_ok() && comes_true(|| typing.write_all(b".").is_err());
    fs::write(&let_go, b"").unwrap();
    assert!(comes_true(|| gone.exists()), "the CLI left nothing running");
    let out = read.expect("whoever reads stdout and stderr waits for what the CLI left running");
    assert_eq!((String::from_utf8_lossy(&out.stdout), String::from_utf8_lossy(&out.stderr)), ("typed".into(), "an error".into()));
    assert_eq!(out.status.code(), Some(7));
    assert!(stdin_ended, "whoever writes to stdin waits for what the CLI left running");
}

/// The terminal app is no longer on Windows (#5058): a copy of this program named `hn`, which an earlier install laid as
/// `bin\hn.exe`, is `harness` by that name too, and its arguments reach the CLI as they are.
#[test]
fn named_hn_it_is_harness() {
    let node = require_node!();
    let dir = tempfile::tempdir().unwrap();
    let exe = install(dir.path(), &node);
    let hn = exe.with_file_name(if cfg!(windows) { "hn.exe" } else { "hn" });
    fs::copy(&exe, &hn).unwrap();
    let out = output_of(Command::new(&hn).args(["list-sessions", "-F", "#S"]));
    assert!(out.status.success(), "{out:?}");
    let report: serde_json::Value = serde_json::from_slice(&out.stdout).unwrap();
    assert_eq!(report["args"], serde_json::json!(["list-sessions", "-F", "#S"]));
}

#[test]
fn a_broken_install_says_so_in_one_sentence_and_exits_3() {
    let dir = tempfile::tempdir().unwrap();
    let exe = command(dir.path());
    let out = output_of(Command::new(&exe).arg("version"));
    assert_eq!(out.status.code(), Some(3));
    assert_eq!(String::from_utf8_lossy(&out.stderr).trim_end(), BROKEN);
    assert!(out.stdout.is_empty());
}

#[test]
fn a_node_that_cannot_start_exits_4() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    // Both pointers resolve, but the "Node" is an empty file: not executable on Unix, not a program on Windows.
    let runtime = root.join("runtime").join("node-test");
    fs::create_dir_all(&runtime).unwrap();
    let fake = runtime.join(if cfg!(windows) { "node.exe" } else { "node" });
    fs::write(&fake, b"").unwrap();
    fs::write(root.join("runtime").join("current-node"), format!("{}\r\n", fake.display())).unwrap();
    fs::create_dir_all(root.join("cli").join("1.2.3")).unwrap();
    fs::write(root.join("cli").join("1.2.3").join("cli.js"), b"").unwrap();
    fs::write(root.join("cli").join("current"), "1.2.3\r\n").unwrap();
    let out = output_of(Command::new(command(root)).arg("version"));
    assert_eq!(out.status.code(), Some(4));
    assert!(String::from_utf8_lossy(&out.stderr).contains("could not start its Node runtime"), "{out:?}");
}

/// `cli\1.2.3\inbox.mjs`, the follower's own file beside `cli.js`, as install.ps1 and the updaters stage it.
fn inbox_of(root: &Path) -> PathBuf {
    root.join("cli").join("1.2.3").join("inbox.mjs")
}

/// What the fake that ran printed: its name and its arguments.
fn report_of(exe: &Path, args: &[&str]) -> serde_json::Value {
    let out = output_of(Command::new(exe).args(args));
    assert!(out.status.success(), "{out:?}");
    serde_json::from_slice(&out.stdout).unwrap()
}

#[test]
fn the_follower_runs_inbox_mjs_with_its_arguments_untouched() {
    let node = require_node!();
    let dir = tempfile::tempdir().unwrap();
    let exe = install(dir.path(), &node);
    fs::write(inbox_of(dir.path()), INBOX_MJS).unwrap();
    let report = report_of(&exe, &FOLLOWER);
    assert_eq!(report["script"], "inbox.mjs");
    assert_eq!(report["args"], serde_json::json!(FOLLOWER));
}

#[test]
fn every_other_line_runs_cli_js() {
    let node = require_node!();
    let dir = tempfile::tempdir().unwrap();
    let exe = install(dir.path(), &node);
    fs::write(inbox_of(dir.path()), INBOX_MJS).unwrap();
    let lines: [&[&str]; 3] = [&["version"], &["device", "claude", "attach", "x"], &["device", "claude", "inbox", "x", "extra"]];
    for args in lines {
        let report = report_of(&exe, args);
        assert_eq!(report["script"], "cli.js", "{args:?}");
        assert_eq!(report["args"], serde_json::json!(args));
    }
}

/// A harness.exe from this change on a version folder an older installer or updater wrote.
#[test]
fn an_install_without_inbox_mjs_runs_cli_js_for_the_follower() {
    let node = require_node!();
    let dir = tempfile::tempdir().unwrap();
    let exe = install(dir.path(), &node);
    let report = report_of(&exe, &FOLLOWER);
    assert_eq!(report["script"], "cli.js");
    assert_eq!(report["args"], serde_json::json!(FOLLOWER));
}

#[test]
fn a_folder_named_inbox_mjs_is_not_run() {
    let node = require_node!();
    let dir = tempfile::tempdir().unwrap();
    let exe = install(dir.path(), &node);
    fs::create_dir(inbox_of(dir.path())).unwrap();
    assert_eq!(report_of(&exe, &FOLLOWER)["script"], "cli.js");
}

#[cfg(unix)]
#[test]
fn an_inbox_mjs_that_leads_out_of_cli_is_not_run() {
    let node = require_node!();
    let dir = tempfile::tempdir().unwrap();
    let exe = install(dir.path(), &node);
    let outside = tempfile::tempdir().unwrap();
    let elsewhere = outside.path().join("inbox.mjs");
    fs::write(&elsewhere, INBOX_MJS).unwrap();
    std::os::unix::fs::symlink(&elsewhere, inbox_of(dir.path())).unwrap();
    assert_eq!(report_of(&exe, &FOLLOWER)["script"], "cli.js");
}
