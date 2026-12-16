//! The Start Menu shortcut, `<FOLDERID_Programs>\Tim.lnk`, through the shell's COM objects: `IShellLinkW` for
//! the target, `IPropertyStore` for `System.AppUserModel.ID` (`PKEY_AppUserModel_ID`), and `IPersistFile` to save
//! it. An unpackaged app's toasts need that AUMID on a Start Menu shortcut (desktop spec section 2.1), and the app
//! sets the same one on its process, so its windows group under the shortcut a person pinned. The move of a legacy
//! install also repoints a person's own shortcuts to it here ([retarget]), changing nothing else of theirs.
//!
//! windows-sys has the functions and the `ShellLink` CLSID but no COM interfaces, so the three interfaces' virtual
//! tables are declared here, in the order ShObjIdl_core.h, ObjIdl.h and PropSys.h give them. Only the slots called
//! have a type; the others are placeholders of the same size.

use std::path::PathBuf;

/// What a move reads of a shortcut and may change: its target, its icon (the file and the index in it) and the
/// folder it starts in. Its name, arguments, description, hot key and AUMID stay as they are.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Link {
    pub target: PathBuf,
    pub icon: PathBuf,
    pub icon_index: i32,
    pub dir: PathBuf,
}

#[cfg(windows)]
mod com {
    use std::ffi::{OsStr, OsString, c_void};
    use std::io;
    use std::os::windows::ffi::{OsStrExt, OsStringExt};
    use std::path::{Path, PathBuf};
    use std::ptr::null_mut;

    use windows_sys::Win32::System::Com::{CLSCTX_INPROC_SERVER, CoCreateInstance, CoTaskMemFree};
    use windows_sys::Win32::UI::Shell::ShellLink;
    use windows_sys::core::{GUID, HRESULT, PCWSTR, PWSTR};

    use crate::desktop::win::Apartment;

    const IID_ISHELLLINKW: GUID = GUID::from_u128(0x000214f9_0000_0000_c000_000000000046);
    const IID_IPERSISTFILE: GUID = GUID::from_u128(0x0000010b_0000_0000_c000_000000000046);
    const IID_IPROPERTYSTORE: GUID = GUID::from_u128(0x886d8eeb_8cf2_4446_8d02_cdba1dbdcf99);
    /// PKEY_AppUserModel_ID: {9F4C2855-9F79-4B39-A8D0-E1D42DE1D5F3}, 5.
    const PKEY_APPUSERMODEL_ID: PropertyKey = PropertyKey {
        fmtid: GUID::from_u128(0x9f4c2855_9f79_4b39_a8d0_e1d42de1d5f3),
        pid: 5,
    };
    const VT_LPWSTR: u16 = 31;
    const STGM_READ: u32 = 0;
    /// IShellLinkW::GetPath: the path as stored, environment strings not expanded.
    const SLGP_RAWPATH: u32 = 4;

    #[repr(C)]
    struct PropertyKey {
        fmtid: GUID,
        pid: u32,
    }

    /// A PROPVARIANT holding one pointer (VT_LPWSTR): 24 bytes on a 64-bit Windows, as the real one.
    #[repr(C)]
    struct PropVariant {
        vt: u16,
        reserved: [u16; 3],
        pointer: *mut u16,
        rest: usize,
    }

    type Slot = usize;

    #[repr(C)]
    struct Unknown {
        query_interface:
            unsafe extern "system" fn(*mut c_void, *const GUID, *mut *mut c_void) -> HRESULT,
        add_ref: unsafe extern "system" fn(*mut c_void) -> u32,
        release: unsafe extern "system" fn(*mut c_void) -> u32,
    }

    #[repr(C)]
    struct ShellLinkW {
        unknown: Unknown,
        get_path: unsafe extern "system" fn(*mut c_void, PWSTR, i32, *mut c_void, u32) -> HRESULT,
        get_id_list: Slot,
        set_id_list: Slot,
        get_description: Slot,
        set_description: unsafe extern "system" fn(*mut c_void, PCWSTR) -> HRESULT,
        get_working_directory: unsafe extern "system" fn(*mut c_void, PWSTR, i32) -> HRESULT,
        set_working_directory: unsafe extern "system" fn(*mut c_void, PCWSTR) -> HRESULT,
        get_arguments: unsafe extern "system" fn(*mut c_void, PWSTR, i32) -> HRESULT,
        set_arguments: unsafe extern "system" fn(*mut c_void, PCWSTR) -> HRESULT,
        get_hotkey: Slot,
        set_hotkey: Slot,
        get_show_cmd: Slot,
        set_show_cmd: Slot,
        get_icon_location: unsafe extern "system" fn(*mut c_void, PWSTR, i32, *mut i32) -> HRESULT,
        set_icon_location: unsafe extern "system" fn(*mut c_void, PCWSTR, i32) -> HRESULT,
        set_relative_path: Slot,
        resolve: Slot,
        set_path: unsafe extern "system" fn(*mut c_void, PCWSTR) -> HRESULT,
    }

    #[repr(C)]
    struct PersistFile {
        unknown: Unknown,
        get_class_id: Slot,
        is_dirty: Slot,
        load: unsafe extern "system" fn(*mut c_void, PCWSTR, u32) -> HRESULT,
        save: unsafe extern "system" fn(*mut c_void, PCWSTR, i32) -> HRESULT,
        save_completed: Slot,
        get_cur_file: Slot,
    }

    #[repr(C)]
    struct PropertyStore {
        unknown: Unknown,
        get_count: Slot,
        get_at: Slot,
        get_value:
            unsafe extern "system" fn(*mut c_void, *const PropertyKey, *mut PropVariant) -> HRESULT,
        set_value: unsafe extern "system" fn(
            *mut c_void,
            *const PropertyKey,
            *const PropVariant,
        ) -> HRESULT,
        commit: unsafe extern "system" fn(*mut c_void) -> HRESULT,
    }

    fn check(hr: HRESULT) -> io::Result<()> {
        if hr < 0 {
            Err(io::Error::from_raw_os_error(hr))
        } else {
            Ok(())
        }
    }

    fn wide(text: &OsStr) -> Vec<u16> {
        text.encode_wide().chain(std::iter::once(0)).collect()
    }

    /// One interface pointer, released when dropped.
    struct Object(*mut c_void);
    impl Object {
        fn table<T>(&self) -> &T {
            unsafe { &**(self.0 as *mut *const T) }
        }
        fn query(&self, iid: &GUID) -> io::Result<Object> {
            let mut out = null_mut();
            check(unsafe { (self.table::<Unknown>().query_interface)(self.0, iid, &mut out) })?;
            Ok(Object(out))
        }
    }
    impl Drop for Object {
        fn drop(&mut self) {
            unsafe { (self.table::<Unknown>().release)(self.0) };
        }
    }

    fn shell_link() -> io::Result<Object> {
        let mut out = null_mut();
        check(unsafe {
            CoCreateInstance(
                &ShellLink,
                null_mut(),
                CLSCTX_INPROC_SERVER,
                &IID_ISHELLLINKW,
                &mut out,
            )
        })?;
        Ok(Object(out))
    }

    pub fn create(
        link: &Path,
        target: &Path,
        icon: &Path,
        dir: &Path,
        aumid: &str,
    ) -> io::Result<()> {
        let _apartment = Apartment::enter()?;
        let object = shell_link()?;
        let table = object.table::<ShellLinkW>();
        unsafe {
            check((table.set_path)(
                object.0,
                wide(target.as_os_str()).as_ptr(),
            ))?;
            check((table.set_working_directory)(
                object.0,
                wide(dir.as_os_str()).as_ptr(),
            ))?;
            check((table.set_description)(
                object.0,
                wide(OsStr::new(super::super::DISPLAY_NAME)).as_ptr(),
            ))?;
            check((table.set_icon_location)(
                object.0,
                wide(icon.as_os_str()).as_ptr(),
                0,
            ))?;
        }
        let store = object.query(&IID_IPROPERTYSTORE)?;
        let id = wide(OsStr::new(aumid));
        let value = PropVariant {
            vt: VT_LPWSTR,
            reserved: [0; 3],
            pointer: id.as_ptr() as *mut u16,
            rest: 0,
        };
        unsafe {
            check((store.table::<PropertyStore>().set_value)(
                store.0,
                &PKEY_APPUSERMODEL_ID,
                &value,
            ))?;
            check((store.table::<PropertyStore>().commit)(store.0))?;
        }
        if let Some(parent) = link.parent() {
            std::fs::create_dir_all(parent)?;
        }
        let file = object.query(&IID_IPERSISTFILE)?;
        check(unsafe {
            (file.table::<PersistFile>().save)(file.0, wide(link.as_os_str()).as_ptr(), 1)
        })
    }

    /// The target and the AUMID a shortcut holds (the tests', and a check after an install).
    pub fn read(link: &Path) -> io::Result<(PathBuf, String)> {
        let _apartment = Apartment::enter()?;
        let object = shell_link()?;
        let file = object.query(&IID_IPERSISTFILE)?;
        check(unsafe {
            (file.table::<PersistFile>().load)(file.0, wide(link.as_os_str()).as_ptr(), STGM_READ)
        })?;
        let mut buffer = vec![0u16; 32_768];
        check(unsafe {
            (object.table::<ShellLinkW>().get_path)(
                object.0,
                buffer.as_mut_ptr(),
                buffer.len() as i32,
                null_mut(),
                SLGP_RAWPATH,
            )
        })?;
        let length = buffer.iter().position(|&c| c == 0).unwrap_or(buffer.len());
        let target = PathBuf::from(OsString::from_wide(&buffer[..length]));
        let store = object.query(&IID_IPROPERTYSTORE)?;
        let mut value = PropVariant {
            vt: 0,
            reserved: [0; 3],
            pointer: null_mut(),
            rest: 0,
        };
        check(unsafe {
            (store.table::<PropertyStore>().get_value)(store.0, &PKEY_APPUSERMODEL_ID, &mut value)
        })?;
        let mut aumid = String::new();
        if value.vt == VT_LPWSTR && !value.pointer.is_null() {
            let length = (0..)
                .take_while(|&i| unsafe { *value.pointer.add(i) } != 0)
                .count();
            aumid = String::from_utf16_lossy(unsafe {
                std::slice::from_raw_parts(value.pointer, length)
            });
            unsafe { CoTaskMemFree(value.pointer as *const c_void) };
        }
        Ok((target, aumid))
    }

    /// Read and write as it came; ShellLink holds the whole file once loaded.
    const STGM_READWRITE: u32 = 2;

    /// A shortcut file loaded into a ShellLink, and the IPersistFile that saves it back.
    fn loaded(link: &Path, mode: u32) -> io::Result<(Object, Object)> {
        let object = shell_link()?;
        let file = object.query(&IID_IPERSISTFILE)?;
        check(unsafe {
            (file.table::<PersistFile>().load)(file.0, wide(link.as_os_str()).as_ptr(), mode)
        })?;
        Ok((object, file))
    }

    /// The text one of IShellLinkW's getters writes; S_FALSE (none) is empty.
    fn text(fill: impl FnOnce(PWSTR, i32) -> HRESULT) -> io::Result<PathBuf> {
        let mut buffer = vec![0u16; 32_768];
        check(fill(buffer.as_mut_ptr(), buffer.len() as i32))?;
        let length = buffer.iter().position(|&c| c == 0).unwrap_or(buffer.len());
        Ok(PathBuf::from(OsString::from_wide(&buffer[..length])))
    }

    /// A shortcut's target (environment strings expanded), icon and starting folder.
    pub fn read_link(link: &Path) -> io::Result<super::Link> {
        let _apartment = Apartment::enter()?;
        let (object, _file) = loaded(link, STGM_READ)?;
        let table = object.table::<ShellLinkW>();
        let target = text(|buffer, size| unsafe {
            (table.get_path)(object.0, buffer, size, null_mut(), 0)
        })?;
        let dir = text(|buffer, size| unsafe {
            (table.get_working_directory)(object.0, buffer, size)
        })?;
        let mut icon_index = 0;
        let icon = text(|buffer, size| unsafe {
            (table.get_icon_location)(object.0, buffer, size, &mut icon_index)
        })?;
        Ok(super::Link {
            target,
            icon,
            icon_index,
            dir,
        })
    }

    /// The shortcut at [link] with [value]'s target, icon and starting folder, saved over itself: what else it
    /// holds (its arguments, description, hot key, AUMID) is loaded and saved as it was.
    pub fn write_link(link: &Path, value: &super::Link) -> io::Result<()> {
        let _apartment = Apartment::enter()?;
        let (object, file) = loaded(link, STGM_READWRITE)?;
        let table = object.table::<ShellLinkW>();
        unsafe {
            check((table.set_path)(
                object.0,
                wide(value.target.as_os_str()).as_ptr(),
            ))?;
            check((table.set_working_directory)(
                object.0,
                wide(value.dir.as_os_str()).as_ptr(),
            ))?;
            check((table.set_icon_location)(
                object.0,
                wide(value.icon.as_os_str()).as_ptr(),
                value.icon_index,
            ))?;
        }
        check(unsafe { (file.table::<PersistFile>().save)(file.0, std::ptr::null(), 1) })
    }

    #[test]
    fn a_rewritten_link_keeps_its_arguments_and_aumid() {
        let dir = tempfile::tempdir().unwrap();
        let old = dir.path().join("Harness");
        let new = dir.path().join("Tim");
        for (folder, exe, ico) in [(&old, "Harness.exe", "Harness.ico"), (&new, "Tim.exe", "Tim.ico")] {
            std::fs::create_dir_all(folder).unwrap();
            std::fs::write(folder.join(exe), b"fixture").unwrap();
            std::fs::write(folder.join(ico), b"fixture").unwrap();
        }
        let link = dir.path().join("desktop/My Harness.lnk");
        create(&link, &old.join("Harness.exe"), &old.join("Harness.ico"), &old, "Autonomous.Harness").unwrap();
        // The person's own arguments, as a shortcut they edited would hold.
        let arguments = OsStr::new("--profile \"Nguyễn Văn A\" harness://x");
        let arguments_of = |link: &Path| {
            let _apartment = Apartment::enter().unwrap();
            let (object, _file) = loaded(link, STGM_READ).unwrap();
            text(|buffer, size| unsafe {
                (object.table::<ShellLinkW>().get_arguments)(object.0, buffer, size)
            })
            .unwrap()
        };
        {
            let _apartment = Apartment::enter().unwrap();
            let (object, file) = loaded(&link, STGM_READWRITE).unwrap();
            check(unsafe {
                (object.table::<ShellLinkW>().set_arguments)(object.0, wide(arguments).as_ptr())
            })
            .unwrap();
            check(unsafe { (file.table::<PersistFile>().save)(file.0, std::ptr::null(), 1) })
                .unwrap();
        }
        assert_eq!(arguments_of(&link).as_os_str(), arguments);
        let before = read_link(&link).unwrap();
        assert!(super::super::same_folder(before.dir.as_path(), &old));
        write_link(
            &link,
            &super::Link {
                target: new.join("Tim.exe"),
                icon: new.join("Tim.ico"),
                icon_index: before.icon_index,
                dir: new.clone(),
            },
        )
        .unwrap();
        let after = read_link(&link).unwrap();
        assert_eq!(after.target.file_name().unwrap(), "Tim.exe");
        assert_eq!(after.icon.file_name().unwrap(), "Tim.ico");
        assert!(super::super::same_folder(&after.dir, &new));
        assert_eq!(
            arguments_of(&link).as_os_str(),
            arguments,
            "the person's arguments stay"
        );
        let (_, aumid) = read(&link).unwrap();
        assert_eq!(aumid, "Autonomous.Harness", "the rest of the shortcut stays");
    }

    #[test]
    fn shortcut_readback_keeps_target_icon_working_directory_and_aumid() {
        let dir = tempfile::tempdir().unwrap();
        let install = dir.path().join("Nguyễn Văn A' & 100% !x");
        std::fs::create_dir_all(&install).unwrap();
        let target = install.join("Harness.exe");
        let icon = install.join("Harness.ico");
        std::fs::write(&target, b"fixture").unwrap();
        std::fs::write(&icon, b"fixture").unwrap();
        let link = dir.path().join("programs/Harness.lnk");
        create(&link, &target, &icon, &install, "Autonomous.Harness").unwrap();
        let (got, id) = read(&link).unwrap();
        assert!(super::super::same_folder(got.parent().unwrap(), &install));
        assert_eq!(got.file_name().unwrap(), "Harness.exe");
        assert_eq!(id, "Autonomous.Harness");
        let _apartment = Apartment::enter().unwrap();
        let object = shell_link().unwrap();
        let file = object.query(&IID_IPERSISTFILE).unwrap();
        check(unsafe {
            (file.table::<PersistFile>().load)(file.0, wide(link.as_os_str()).as_ptr(), STGM_READ)
        })
        .unwrap();
        let mut buffer = vec![0u16; 32_768];
        check(unsafe {
            (object.table::<ShellLinkW>().get_working_directory)(
                object.0,
                buffer.as_mut_ptr(),
                buffer.len() as i32,
            )
        })
        .unwrap();
        let end = buffer.iter().position(|&c| c == 0).unwrap();
        assert!(super::super::same_folder(
            Path::new(&OsString::from_wide(&buffer[..end])),
            &install
        ));
        buffer.fill(0);
        let mut index = -1;
        check(unsafe {
            (object.table::<ShellLinkW>().get_icon_location)(
                object.0,
                buffer.as_mut_ptr(),
                buffer.len() as i32,
                &mut index,
            )
        })
        .unwrap();
        let end = buffer.iter().position(|&c| c == 0).unwrap();
        let got_icon = PathBuf::from(OsString::from_wide(&buffer[..end]));
        assert!(super::super::same_folder(
            got_icon.parent().unwrap(),
            &install
        ));
        assert_eq!(got_icon.file_name().unwrap(), "Harness.ico");
        assert_eq!(index, 0);
    }

    #[test]
    fn the_variant_is_the_size_windows_reads() {
        assert_eq!(
            std::mem::size_of::<PropVariant>(),
            if cfg!(target_pointer_width = "64") {
                24
            } else {
                16
            }
        );
    }
}

#[cfg(windows)]
pub use com::{create, read, read_link, write_link};
