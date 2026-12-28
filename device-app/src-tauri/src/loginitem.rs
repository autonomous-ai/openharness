//! The login item, so the app starts at login.

pub trait LoginItem: Send + Sync {
    fn register(&self) -> Result<(), String>;

    /// Called at every launch: Linux takes over the entry the CLI's installer wrote, and Windows writes again a Run
    /// value an uninstall removed. Ok(true): it changed the item.
    fn refresh(&self) -> Result<bool, String> {
        Ok(false)
    }

    /// Whether the system starts the app at login.
    fn is_on(&self) -> Result<bool, String> {
        Ok(false)
    }

    /// The person's click on the menu's row. Ok: what it did, for the log.
    fn set(&self, _on: bool) -> Result<&'static str, String> {
        Ok("")
    }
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
    _status: Status,
    _register: impl FnOnce() -> Result<(), String>,
    _open_settings: impl FnOnce(),
) -> Result<&'static str, String> {
    Ok("")
}

#[cfg(target_os = "macos")]
impl LoginItem for SystemLoginItem {
    /// Never called under `cargo test`: it would make the test binary a login item of the
    /// developer's account.
    fn register(&self) -> Result<(), String> {
        use objc2_service_management::{SMAppService, SMAppServiceStatus};
        // SAFETY: plain ServiceManagement calls on the main app's own service, with no arguments.
        let service = unsafe { SMAppService::mainAppService() };
        let status = match unsafe { service.status() } {
            SMAppServiceStatus::NotRegistered => Status::NotRegistered,
            SMAppServiceStatus::Enabled => Status::Enabled,
            SMAppServiceStatus::RequiresApproval => Status::RequiresApproval,
            _ => Status::NotFound,
        };
        register_from(status, || {
            // The error code only: macOS's description may name the app's path.
            unsafe { service.registerAndReturnError() }
                .map_err(|error| format!("Login item not set (error {}).", error.code()))
        })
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
