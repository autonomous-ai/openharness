//! The programs this crate ships on Windows carry their C runtime inside themselves (`.cargo/config.toml`), so they need
//! no runtime library installed on the computer: their import tables name none (`crt_imports`).
#![cfg(windows)]

mod crt_imports;

use std::path::Path;

#[test]
fn harness_exe_imports_no_c_runtime() {
    crt_imports::assert_static_c_runtime(Path::new(env!("CARGO_BIN_EXE_harness")));
}

#[test]
fn harness_pty_exe_imports_no_c_runtime() {
    crt_imports::assert_static_c_runtime(Path::new(env!("CARGO_BIN_EXE_harness-pty")));
}

#[test]
fn harness_launch_exe_imports_no_c_runtime() {
    crt_imports::assert_static_c_runtime(Path::new(env!("CARGO_BIN_EXE_harness-launch")));
}

#[test]
fn harness_desktop_launcher_exe_imports_no_c_runtime() {
    crt_imports::assert_static_c_runtime(Path::new(env!("CARGO_BIN_EXE_harness-desktop-launcher")));
}
