//! harness-serial.exe carries its C runtime inside itself (`.cargo/config.toml`), as the terminal host's programs do,
//! so it needs no runtime library installed on the computer: its import table names none.
#![cfg(windows)]

#[path = "../../pty/tests/crt_imports/mod.rs"]
mod crt_imports;

#[test]
fn harness_serial_exe_imports_no_c_runtime() {
    crt_imports::assert_static_c_runtime(std::path::Path::new(env!("CARGO_BIN_EXE_harness-serial")));
}
