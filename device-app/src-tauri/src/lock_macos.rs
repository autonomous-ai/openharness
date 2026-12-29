//! The lock and the unlock on macOS: loginwindow posts each to every app in the session. No timer, no permission.

use crate::lock::LockSource;
use objc2::rc::Retained;
use objc2::runtime::{AnyObject, NSObject};
use objc2::{AnyThread, DefinedClass, define_class, msg_send, sel};
use objc2_core_graphics::CGSessionCopyCurrentDictionary;
use objc2_foundation::{
    NSDictionary, NSDistributedNotificationCenter, NSNotification, NSNotificationSuspensionBehavior, NSNumber,
    NSString, ns_string,
};

/// `com.apple.screenIsLocked` and `screenIsUnlocked`, after the state the session's dictionary holds now.
pub struct MacLock;

impl LockSource for MacLock {
    fn start(&self, changed: Box<dyn Fn(bool) + Send + Sync>) {
        let observer = LockObserver::new(changed);
        follow(&observer, ns_string!("com.apple.screenIsLocked"), ns_string!("com.apple.screenIsUnlocked"));
        // Read after the observer is added, so a change between the two is not missed; LockFeed drops a repeat.
        if let Some(locked) = locked_now() {
            (observer.ivars())(locked);
        }
        // The centre does not keep it, and it hears for the app's life.
        std::mem::forget(observer);
    }
}

define_class!(
    /// The selector form of `addObserver` is the one that takes a suspension behaviour.
    // SAFETY: NSObject asks nothing of a subclass, and this one has no Drop.
    #[unsafe(super(NSObject))]
    #[name = "HarnessDeviceLockObserver"]
    #[ivars = Box<dyn Fn(bool) + Send + Sync>]
    struct LockObserver;

    impl LockObserver {
        #[unsafe(method(locked:))]
        fn locked(&self, _notification: &NSNotification) {
            (self.ivars())(true);
        }

        #[unsafe(method(unlocked:))]
        fn unlocked(&self, _notification: &NSNotification) {
            (self.ivars())(false);
        }
    }
);

impl LockObserver {
    fn new(changed: Box<dyn Fn(bool) + Send + Sync>) -> Retained<Self> {
        let this = Self::alloc().set_ivars(changed);
        // SAFETY: NSObject's init, on an object just allocated.
        unsafe { msg_send![super(this), init] }
    }
}

/// AppKit holds a distributed notification for an app that is not active until it is, unless it is to be delivered at
/// once: a menu-bar app hardly ever is active.
fn follow(observer: &LockObserver, locked: &NSString, unlocked: &NSString) {
    let centre = NSDistributedNotificationCenter::defaultCenter();
    for (name, selector) in [(locked, sel!(locked:)), (unlocked, sel!(unlocked:))] {
        // SAFETY: the observer has both methods, each taking the notification, and outlives the centre's use of it.
        unsafe {
            centre.addObserver_selector_name_object_suspensionBehavior(
                observer,
                selector,
                Some(name),
                None,
                NSNotificationSuspensionBehavior::DeliverImmediately,
            );
        }
    }
}

/// None with no session at the screen (over SSH), or with a dictionary that cannot be read.
fn locked_now() -> Option<bool> {
    let session = CGSessionCopyCurrentDictionary()?;
    // SAFETY: a CFDictionary is an NSDictionary (toll-free bridged), and `session` outlives the borrow.
    locked_in(unsafe { &*(&raw const *session).cast::<NSDictionary<NSString, AnyObject>>() })
}

/// The session's dictionary holds the key only while the screen is locked.
fn locked_in(session: &NSDictionary<NSString, AnyObject>) -> Option<bool> {
    match session.objectForKey(ns_string!("CGSSessionScreenIsLocked")) {
        None => Some(false),
        Some(value) => value.downcast::<NSNumber>().ok().map(|locked| locked.boolValue()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn session(key: &NSString, value: &AnyObject) -> Retained<NSDictionary<NSString, AnyObject>> {
        NSDictionary::from_slices(&[key], &[value])
    }

    #[test]
    fn a_session_is_locked_only_while_its_dictionary_says_so() {
        let key = ns_string!("CGSSessionScreenIsLocked");
        assert_eq!(locked_in(&session(key, &NSNumber::new_bool(true))), Some(true));
        assert_eq!(locked_in(&session(key, &NSNumber::new_bool(false))), Some(false));
        assert_eq!(locked_in(&session(ns_string!("kCGSSessionOnConsoleKey"), &NSNumber::new_bool(true))), Some(false));
        // A value of another kind is not known, never unlocked.
        assert_eq!(locked_in(&session(key, ns_string!("yes"))), None);
    }

    /// What the centre calls, called as it does: a notification posted for real would reach every app of this session.
    #[test]
    fn the_observer_tells_a_lock_and_an_unlock() {
        use std::sync::mpsc;
        let (send, told) = mpsc::channel();
        let observer = LockObserver::new(Box::new(move |locked| {
            let _ = send.send(locked);
        }));
        let note = unsafe { NSNotification::notificationWithName_object(ns_string!("harness.device.test"), None) };
        let _: () = unsafe { msg_send![&*observer, locked: &*note] };
        let _: () = unsafe { msg_send![&*observer, unlocked: &*note] };
        assert_eq!(told.try_iter().collect::<Vec<_>>(), [true, false]);
    }
}
