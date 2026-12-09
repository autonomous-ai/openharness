//! The libraries a Windows program imports, read from its PE import table, and the check that it carries its C runtime
//! inside itself: it imports neither the Visual C++ runtime nor the Universal CRT, so it needs no runtime library
//! installed on the computer (`.cargo/config.toml`, `+crt-static`). Shared by pty/ and serial/ (`#[path]`).
#![allow(dead_code)]

use std::path::Path;

fn u16_at(bytes: &[u8], at: usize) -> u16 {
    u16::from_le_bytes([bytes[at], bytes[at + 1]])
}

fn u32_at(bytes: &[u8], at: usize) -> u32 {
    u32::from_le_bytes(bytes[at..at + 4].try_into().unwrap())
}

/// The names of the libraries [exe] imports, in its import directory's order (PE32 and PE32+).
pub fn imported_libraries(exe: &Path) -> Vec<String> {
    let bytes = std::fs::read(exe).unwrap_or_else(|error| panic!("{}: {error}", exe.display()));
    let pe = u32_at(&bytes, 0x3c) as usize;
    assert_eq!(&bytes[pe..pe + 4], b"PE\0\0", "{} is not a PE file", exe.display());
    let coff = pe + 4;
    let sections = u16_at(&bytes, coff + 2) as usize;
    let optional = coff + 20;
    let section_table = optional + u16_at(&bytes, coff + 16) as usize;
    // The data directories follow the optional header's fixed part: 112 bytes in PE32+ (x64, arm64), 96 in PE32.
    let directories = optional + if u16_at(&bytes, optional) == 0x20b { 112 } else { 96 };
    // The second directory is the import table.
    let imports = u32_at(&bytes, directories + 8);
    let offset = |rva: u32| -> usize {
        (0..sections)
            .map(|index| section_table + index * 40)
            .find_map(|section| {
                let size = u32_at(&bytes, section + 8).max(u32_at(&bytes, section + 16));
                let (start, raw) = (u32_at(&bytes, section + 12), u32_at(&bytes, section + 20));
                (rva >= start && rva < start + size).then(|| (rva - start + raw) as usize)
            })
            .unwrap_or_else(|| panic!("{}: an address outside every section", exe.display()))
    };
    let mut names = Vec::new();
    if imports == 0 {
        return names;
    }
    // One 20-byte descriptor a library, its name's address at 12, until a descriptor of zeros.
    let mut descriptor = offset(imports);
    loop {
        let name = u32_at(&bytes, descriptor + 12);
        if name == 0 {
            return names;
        }
        let at = offset(name);
        let end = at + bytes[at..].iter().position(|&byte| byte == 0).unwrap();
        names.push(String::from_utf8_lossy(&bytes[at..end]).into_owned());
        descriptor += 20;
    }
}

/// Whether [library] is part of the C runtime a program can link dynamically: the Visual C++ runtime (vcruntime,
/// msvcp), the Universal CRT (ucrtbase) or one of its API sets (api-ms-win-crt-*), release or debug.
pub fn is_c_runtime(library: &str) -> bool {
    let library = library.to_ascii_lowercase();
    ["vcruntime", "msvcp", "ucrtbase", "api-ms-win-crt-"].iter().any(|prefix| library.starts_with(prefix))
}

/// Fails unless [exe] imports no C runtime library. The import table must have been read: every Windows program
/// imports kernel32.dll, so a table read as empty fails too.
pub fn assert_static_c_runtime(exe: &Path) {
    let libraries = imported_libraries(exe);
    assert!(
        libraries.iter().any(|library| library.eq_ignore_ascii_case("kernel32.dll")),
        "{}: no kernel32.dll among its imports {libraries:?}",
        exe.display()
    );
    let runtime: Vec<&String> = libraries.iter().filter(|library| is_c_runtime(library)).collect();
    assert!(runtime.is_empty(), "{} imports the C runtime: {runtime:?}", exe.display());
}
