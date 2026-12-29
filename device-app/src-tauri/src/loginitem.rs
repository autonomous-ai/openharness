//! The login item, so the app starts at login: on from the first start, and the menu's Start at login row.

pub trait LoginItem: Send + Sync {
    fn register(&self) -> Result<(), String>;

    /// Called at every launch: Linux takes over the entry the CLI's installer wrote, and Windows writes again a Run
    /// value an uninstall removed. Ok(true): it changed the item.
    fn refresh(&self) -> Result<bool, String> {
        Ok(false)
    }

    /// Whether the system starts the app at login.
    fn is_on(&self) -> Result<bool, String>;

    /// The person's click on the menu's row. Ok: what it did, for the log.
    fn set(&self, on: bool) -> Result<&'static str, String>;
}

pub const TURNED_ON: &str = "turned on";
pub const TURNED_OFF: &str = "turned off";
pub const OPENED_SETTINGS: &str = "opened Login Items";

pub struct SystemLoginItem;

/// What the OS says of the app's login item (ServiceManagement on macOS).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Status {
    NotRegistered,
    Enabled,
    /// Registered, and the person has not allowed it or has turned it off since.
    RequiresApproval,
    NotFound,
}

/// Registers the item only when it is not registered: one the person turned off reads RequiresApproval, and is never
/// turned on again over their choice. macOS can say NotFound of a main app's service it has never registered.
pub fn register_from(status: Status, register: impl FnOnce() -> Result<(), String>) -> Result<(), String> {
    match status {
        Status::NotRegistered | Status::NotFound => register(),
        Status::Enabled | Status::RequiresApproval => Ok(()),
    }
}

/// Turned on by the person's click. One they turned off in System Settings only they can turn on, there.
pub fn turn_on_from(
    status: Status,
    register: impl FnOnce() -> Result<(), String>,
    open_settings: impl FnOnce(),
) -> Result<&'static str, String> {
    if status == Status::RequiresApproval {
        open_settings();
        return Ok(OPENED_SETTINGS);
    }
    register_from(status, register).map(|()| TURNED_ON)
}

/// The main app's own service, and what macOS says of it now.
#[cfg(target_os = "macos")]
fn main_app() -> (objc2::rc::Retained<objc2_service_management::SMAppService>, Status) {
    use objc2_service_management::{SMAppService, SMAppServiceStatus};
    // Read at every opening of the menu, on a thread with no pool of its own.
    objc2::rc::autoreleasepool(|_| {
        // SAFETY: plain ServiceManagement calls on the main app's own service, with no arguments.
        let service = unsafe { SMAppService::mainAppService() };
        let status = match unsafe { service.status() } {
            SMAppServiceStatus::NotRegistered => Status::NotRegistered,
            SMAppServiceStatus::Enabled => Status::Enabled,
            SMAppServiceStatus::RequiresApproval => Status::RequiresApproval,
            _ => Status::NotFound,
        };
        (service, status)
    })
}

/// The error code only: macOS's description may name the app's path.
#[cfg(target_os = "macos")]
fn failed(error: objc2::rc::Retained<objc2_foundation::NSError>) -> String {
    format!("Login item not set (error {}).", error.code())
}

/// Neither `register` nor `set` is called under `cargo test`: they would change the developer's own login items.
#[cfg(target_os = "macos")]
impl LoginItem for SystemLoginItem {
    fn register(&self) -> Result<(), String> {
        let (service, status) = main_app();
        // SAFETY: as in main_app.
        register_from(status, || unsafe { service.registerAndReturnError() }.map_err(failed))
    }

    fn is_on(&self) -> Result<bool, String> {
        Ok(main_app().1 == Status::Enabled)
    }

    fn set(&self, on: bool) -> Result<&'static str, String> {
        use objc2_service_management::SMAppService;
        let (service, status) = main_app();
        // SAFETY: as in main_app.
        unsafe {
            if !on {
                return service.unregisterAndReturnError().map(|()| TURNED_OFF).map_err(failed);
            }
            turn_on_from(
                status,
                || service.registerAndReturnError().map_err(failed),
                || SMAppService::openSystemSettingsLoginItems(),
            )
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The status, and how many times `register` was called.
    fn from(status: Status) -> (Result<(), String>, usize) {
        let mut calls = 0;
        let result = register_from(status, || {
            calls += 1;
            Ok(())
        });
        (result, calls)
    }

    #[test]
    fn only_an_item_not_registered_is_registered() {
        assert_eq!(from(Status::NotRegistered), (Ok(()), 1));
        assert_eq!(from(Status::Enabled), (Ok(()), 0));
        // An item the person turned off stays off, also after the app's state file is lost.
        assert_eq!(from(Status::RequiresApproval), (Ok(()), 0));
        // What macOS says of a main app's service it has never registered.
        assert_eq!(from(Status::NotFound), (Ok(()), 1));
    }

    #[test]
    fn a_click_registers_or_opens_settings_where_only_the_person_can_turn_it_on() {
        let clicked = |status: Status, answer: Result<(), String>| {
            let (mut registered, mut opened) = (0, 0);
            let result = turn_on_from(
                status,
                || {
                    registered += 1;
                    answer
                },
                || opened += 1,
            );
            (result, registered, opened)
        };
        // Turned off from the menu, or removed in System Settings.
        for status in [Status::NotRegistered, Status::NotFound] {
            assert_eq!(clicked(status, Ok(())), (Ok(TURNED_ON), 1, 0), "{status:?}");
            let failed = Err("Login item not set (error 1).".to_string());
            assert_eq!(clicked(status, failed), (Err("Login item not set (error 1).".into()), 1, 0), "{status:?}");
        }
        assert_eq!(clicked(Status::RequiresApproval, Ok(())), (Ok(OPENED_SETTINGS), 0, 1));
        assert_eq!(clicked(Status::Enabled, Ok(())), (Ok(TURNED_ON), 0, 0));
    }
}
