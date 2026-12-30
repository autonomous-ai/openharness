//! The app's rules: a pure reducer from an event to the effects it asks for.

use crate::install::GETTING_READY;
use crate::keepalive::{Keep, KeepAlive};
use crate::logs::reason;
use crate::model::{about_credits, due, menu, menu_log};
use crate::types::{
    Action, AppState, AppUpdate, CliState, Daemon, Effect, Event, LoginEvent, LogsExport, MenuAction, MenuItem,
    NotifyMode, Phase, Saved, Screen, UpdateFailure, View,
};
use crate::update::{newer, plain_version};
use std::ffi::OsString;

/// The menu reads the account and the CLI's version again at most this often.
const READ_EVERY_SECS: u64 = 60;

/// Account reads in a round while the account is unknown: a CLI's first cold start can outlast a read's deadline, and
/// an unknown account offers no sign-in.
const ACCOUNT_TRIES: u32 = 4;

/// The app asks for its own update at most this often: as often as the CLI's updater.
const CHECK_EVERY_SECS: u64 = 60;

/// The longest a version whose download, signature or install failed waits to be tried again.
const RETRY_MAX_SECS: u64 = 3_600;

/// The one launch argument the app reads, from its Windows installer (installer-hooks.nsh).
const HELD_ARGUMENT: &str = "--update-held=";

/// Where a person whose app cannot replace itself gets the new one. Fixed: nothing of the manifest reaches `open`.
const DEVICE_PAGE: &str = "https://harness.autonomous.ai/device";

/// A start left to the desktop app, which supervises its own daemon.
const DESKTOP_RUNS: &str = "keep-alive: the desktop app runs; not starting";

pub struct App {
    state: AppState,
    keep: KeepAlive,
    /// The last menu sent.
    menu: Vec<MenuItem>,
    /// The last About credits sent.
    credits: Option<String>,
    /// What the window shows; None while it is hidden.
    window: Option<View>,
    /// The sign-in that runs, as its screen draws it.
    login: Option<View>,
    /// The install's step, kept after it ends until the first screen is chosen.
    step: &'static str,
    /// The CLI was found and the account has not answered since: its first answer chooses the first screen.
    awaiting_account: bool,
    /// The last time an event told, for the keep-alive.
    now: u64,
    last_read: u64,
    /// Account reads that have not answered: an empty answer asks again only when none runs, so runs never pile.
    reading: u32,
    /// Account reads in this round, the first included.
    tries: u32,
    /// An empty answer left the account unknown: the next tick asks again.
    ask_again: bool,
    /// The app started the daemon: its first status line reads the account again, at once, as a read made while it
    /// was down may have needed it.
    read_when_up: bool,
    /// The desktop app ran at the last tick.
    desktop_running: bool,
    /// When the last update check started.
    checked_at: Option<u64>,
    /// A check, or the download or install it found, has not answered, or the install is held, or waits for the
    /// relaunch: no second check starts, however long the Mac slept or the wait lasts. Only the new process starts
    /// without it.
    updating: bool,
    /// The version the last check found.
    found: Option<String>,
    /// The version last logged as not writable, so it is said once.
    skipped: Option<String>,
    /// The version whose download, signature or install failed, how often, and when last.
    failed: Option<Failed>,
    /// An update is installed: the app relaunches on the first tick with nothing running.
    relaunch: bool,
    /// Installing ends the app (Windows): the install waits for what a relaunch waits for.
    install_exits_app: bool,
    /// An update is downloaded where installing ends the app: it installs on the first tick with nothing running.
    install_held: bool,
    /// Why the login item could not be read, last said: a read every 5 s (Linux) says it once.
    login_unread: Option<String>,
    /// Chief models' page holds what the person typed, or an ask under way, as it last said; closing empties it.
    chief_held: bool,
}

impl App {
    pub fn new(
        saved: Saved,
        cli_found: bool,
        desktop_installed: bool,
        now: u64,
        install_exits_app: bool,
    ) -> (App, Vec<Effect>) {
        let keep = KeepAlive::new();
        let state = AppState {
            cli: CliState::Removed,
            daemon: keep.daemon(),
            dial: None,
            signed_in: None,
            desktop_installed,
            starts_at_login: false,
            saved,
            app_update: AppUpdate::None,
            cli_version: None,
            logs: LogsExport::Idle,
        };
        let mut app = App {
            state,
            keep,
            menu: Vec::new(),
            credits: None,
            window: None,
            login: None,
            step: GETTING_READY,
            awaiting_account: false,
            now,
            last_read: now,
            reading: 0,
            tries: 0,
            ask_again: false,
            read_when_up: false,
            desktop_running: false,
            checked_at: None,
            updating: false,
            found: None,
            skipped: None,
            failed: None,
            relaunch: false,
            install_exits_app,
            install_held: false,
            login_unread: None,
            chief_held: false,
        };
        let mut effects = Vec::new();
        if !saved.login_item {
            effects.push(Effect::RegisterLoginItem);
        }
        effects.push(Effect::ReadLoginItem);
        // A CLI seen once and gone now was removed on purpose: it stays Removed, never installed on its own.
        if cli_found {
            app.found(&mut effects);
            effects.push(Effect::SpawnWatch);
        } else if !saved.cli_seen {
            app.install(&mut effects);
        }
        app.send_menu(&mut effects);
        (app, effects)
    }

    pub fn handle(&mut self, event: Event) -> Vec<Effect> {
        let mut effects = Vec::new();
        self.apply(event, &mut effects);
        self.send_menu(&mut effects);
        effects
    }

    /// The launch's arguments, after the program's own path. The app reads one, which only its Windows installer
    /// passes: `--update-held=<version>,<tries>` when an update found harness-device.exe held or could not move it
    /// aside, or failed and put it back, installed nothing and started this app again (installer-hooks.nsh). That
    /// version then waits as one whose install failed `tries` times, from this start, so a file held for good costs a
    /// growing wait, not a download every half minute; a newer version is tried at once. An installer that did install passes the same argument on
    /// to the version it installed, which is then told to wait for itself, and the updater passes the app's arguments
    /// on to every later relaunch: so a held version that is not newer than this app's `own` version is dropped,
    /// unsaid. Anything else is ignored and said once, without its text.
    pub fn launched(&mut self, args: &[OsString], own: &str) -> Vec<Effect> {
        let held = match args {
            [arg] => arg.to_str().and_then(held_argument),
            _ => None,
        };
        match held {
            Some((version, _)) if !newer(&version, own) => Vec::new(),
            Some((version, tries)) => {
                let line = format!("update: held {version} (try {tries}), retry after {} s", retry_wait(tries));
                self.failed = Some(Failed { version, tries, at: self.now });
                vec![Effect::Log(line)]
            }
            None if args.is_empty() => Vec::new(),
            None => vec![Effect::Log("update: ignored launch argument".into())],
        }
    }

    /// The binary keeps the view each Show hands it; only the tests ask the rules.
    #[cfg(test)]
    pub fn view(&self) -> Option<View> {
        self.window.clone()
    }

    fn apply(&mut self, event: Event, effects: &mut Vec<Effect>) {
        match event {
            Event::Tick { now, desktop_running } => {
                self.now = now;
                if self.relaunch && !self.relaunch_waits() {
                    self.relaunch = false;
                    self.forget_unanswered(effects);
                    self.stop_watch(effects);
                    effects.push(Effect::Relaunch);
                    return;
                }
                if self.install_held && !self.relaunch_waits() {
                    self.install_held = false;
                    self.forget_unanswered(effects);
                    self.installing();
                    // Drawn and said first: the install ends this process before anything after it runs.
                    self.send_menu(effects);
                    if let Some(version) = &self.found {
                        effects.push(Effect::Log(format!("update: installing {version}")));
                    }
                    effects.push(Effect::InstallUpdate);
                    return;
                }
                match self.state.cli {
                    CliState::Found => match self.keep.tick(now, desktop_running) {
                        Some(Keep::SpawnWatch) => effects.push(Effect::SpawnWatch),
                        Some(Keep::RunStart) => self.run_start(effects),
                        Some(Keep::HoldBack) => effects.push(Effect::Log(DESKTOP_RUNS.into())),
                        None => {}
                    },
                    // A CLI installed by hand is found again; an install that runs is waited for.
                    CliState::Removed | CliState::InstallFailed => effects.push(Effect::FindCli),
                    CliState::Installing => {}
                }
                // A sign-in that finished meanwhile knows the account: no retry then.
                let unknown = self.state.cli == CliState::Found && self.state.signed_in.is_none();
                if std::mem::take(&mut self.ask_again) && unknown {
                    self.ask(effects);
                }
                self.desktop_running = desktop_running;
                // abs_diff: a clock set back checks too.
                let due = self.checked_at.is_none_or(|at| now.abs_diff(at) >= CHECK_EVERY_SECS);
                if due && !self.running() && !self.updating {
                    self.checked_at = Some(now);
                    self.updating = true;
                    effects.push(Effect::CheckUpdate);
                }
            }
            Event::MenuOpened { now, desktop_installed } => {
                self.now = now;
                self.state.desktop_installed = desktop_installed;
                effects.push(Effect::ReadLoginItem);
                // abs_diff: a clock set back reads again too.
                if self.state.cli == CliState::Found && now.abs_diff(self.last_read) >= READ_EVERY_SECS {
                    self.read(effects);
                }
            }
            Event::Cli(true) if matches!(self.state.cli, CliState::Removed | CliState::InstallFailed) => {
                self.found(effects);
                effects.push(Effect::SpawnWatch);
            }
            // Gone (`harness uninstall`): what ran on it ends, and nothing it said is known any more.
            Event::Cli(false) if self.state.cli == CliState::Found => {
                self.state.cli = CliState::Removed;
                self.stop_watch(effects);
                if self.login.take().is_some() {
                    effects.push(Effect::CancelLogin);
                }
                self.state.signed_in = None;
                self.state.cli_version = None;
                self.awaiting_account = false;
                self.reading = 0;
                self.ask_again = false;
                if self.window.is_some() {
                    self.show(None, effects);
                }
            }
            Event::Cli(_) => {}
            Event::WatchLine(status) => {
                self.keep.watch_line();
                self.state.dial = Some(status);
                if std::mem::take(&mut self.read_when_up) {
                    self.read(effects);
                }
            }
            Event::WatchExit(code) => {
                let before = self.keep.daemon();
                self.keep.watch_exit(code, self.now);
                self.state.dial = None;
                // A start the CLI refused (a flash, an uninstall) exits 0 as a real one does: this down tells it.
                if self.keep.daemon() == Daemon::Stopped && before != Daemon::Stopped {
                    effects.push(Effect::Log("keep-alive: the start changed nothing".into()));
                }
            }
            Event::StartDone { ok } => {
                self.keep.start_done(ok);
                effects.push(Effect::SpawnWatch);
            }
            // A step that comes late, or again, draws nothing.
            Event::InstallStep(step) if self.state.cli == CliState::Installing && step != self.step => {
                self.step = step;
                self.redraw(Screen::Install, effects);
            }
            Event::InstallStep(_) => {}
            // The runner found a CLI after it. The window stays on Install until the first screen is chosen.
            Event::InstallDone(Ok(())) => {
                self.found(effects);
                if self.desktop_running {
                    effects.extend([Effect::Log(DESKTOP_RUNS.into()), Effect::SpawnWatch]);
                } else {
                    self.keep.start_begun(self.now);
                    self.run_start(effects);
                }
            }
            Event::InstallDone(Err(lines)) => {
                self.state.cli = CliState::InstallFailed;
                // Decision 1: a closed window stays closed, and the menu offers Install.
                if self.showing(Screen::Install) {
                    self.show(Some(screen_at(Screen::Install, Phase::Failed, lines)), effects);
                }
            }
            // A read that failed keeps the last answer. Only a real answer chooses the first screen: unknown is not
            // signed out.
            Event::Auth(answer) if self.state.cli == CliState::Found => {
                self.reading = self.reading.saturating_sub(1);
                if answer.is_some() {
                    self.state.signed_in = answer;
                    self.first_screen(effects);
                } else if self.state.signed_in.is_none() && self.reading == 0 {
                    self.no_answer(effects);
                }
            }
            Event::CliVersion(version) if self.state.cli == CliState::Found => {
                self.state.cli_version = version.or(self.state.cli_version.take());
            }
            // A read of a CLI that went away answers late: nothing reads it.
            Event::Auth(_) | Event::CliVersion(_) => {}
            Event::Login(event) => self.login_event(event, effects),
            // A failure is tried again at the next start.
            Event::LoginItem(registered) => {
                if registered {
                    self.remember(|saved| saved.login_item = true, effects);
                }
            }
            Event::PointerOver => effects.push(Effect::ReadLoginItem),
            Event::StartsAtLogin(Ok(on)) => {
                self.login_unread = None;
                self.state.starts_at_login = on;
                // On is registered, by whoever: taken away after this, it is not registered again.
                if on {
                    self.remember(|saved| saved.login_item = true, effects);
                }
            }
            // The row keeps what the system last said.
            Event::StartsAtLogin(Err(why)) => {
                if self.login_unread.as_ref() != Some(&why) {
                    effects.push(Effect::Log(format!("login item: {why}")));
                    self.login_unread = Some(why);
                }
            }
            Event::Menu(action) => match action {
                MenuAction::Install => self.install(effects),
                MenuAction::SignIn => self.show(Some(self.view_of(Screen::SignIn)), effects),
                MenuAction::SoundOn | MenuAction::SoundOff => {
                    effects.push(Effect::SetSound(action == MenuAction::SoundOn));
                    // A native check item flips its own check when clicked: the menu drawn again puts it back
                    // where the dial is, and the dial's next status line moves it.
                    effects.push(Effect::Menu(self.menu.clone()));
                }
                MenuAction::NotifyFull | MenuAction::NotifyYou => {
                    let mode = if action == MenuAction::NotifyFull { NotifyMode::Full } else { NotifyMode::You };
                    effects.push(Effect::SetNotify(mode));
                    // As Sound's: the check moves when the watch's next line says the mode was saved.
                    effects.push(Effect::Menu(self.menu.clone()));
                }
                MenuAction::Voice(lang) => {
                    effects.push(Effect::SetVoice(lang));
                    // As Sound's: the check moves when the watch's next line says the language was saved.
                    effects.push(Effect::Menu(self.menu.clone()));
                }
                MenuAction::LoginOn | MenuAction::LoginOff => {
                    let on = action == MenuAction::LoginOn;
                    // Their choice stands: a first registration that never worked is not tried again over it.
                    if !on {
                        self.remember(|saved| saved.login_item = true, effects);
                    }
                    effects.extend([Effect::SetLoginItem(on), Effect::ReadLoginItem]);
                    // As Sound's: the check moves when the system says the item did.
                    effects.push(Effect::Menu(self.menu.clone()));
                }
                MenuAction::Update => effects.push(Effect::OpenUrl(DEVICE_PAGE.into())),
                MenuAction::OpenHarness => effects.push(Effect::OpenDesktop),
                // Shown again when it shows already, so the window comes forward and reads afresh.
                MenuAction::ChiefModels => self.show(Some(self.view_of(Screen::ChiefModels)), effects),
                MenuAction::About => effects.push(Effect::ShowAbout(about_credits(&self.state))),
                MenuAction::Quit => {
                    self.stop_watch(effects);
                    effects.push(Effect::Quit);
                }
                // The row is a disabled line while one runs, or absent with no CLI: a click that lands then does
                // nothing.
                MenuAction::ExportLogs => {
                    if self.state.cli == CliState::Found && self.state.logs != LogsExport::Running {
                        self.state.logs = LogsExport::Running;
                        effects.push(Effect::ExportLogs);
                    }
                }
            },
            Event::Act(action) => self.act(action, effects),
            Event::ChiefHeld(held) => self.chief_held = held,
            // Decision 2: closing answers an offer, and never stops what runs.
            Event::WindowClosed => {
                // The page is emptied, and what was typed in it with it.
                self.chief_held = false;
                // Closing Sign in is its Later.
                if self.showing(Screen::SignIn) {
                    self.remember(|saved| saved.asked_sign_in = true, effects);
                    self.next(effects);
                    return;
                }
                // Any other screen closes.
                self.show(None, effects);
            }
            // Nothing newer: a row that offered a version goes, as this app is at least as new.
            Event::UpdateChecked(None) => {
                self.updating = false;
                self.found = None;
                self.state.app_update = AppUpdate::None;
            }
            // Downloaded even while a sign-in runs: only the relaunch waits for it, and where installing ends the app,
            // the install.
            Event::UpdateChecked(Some(version)) => {
                // Checked every minute, a release that fails the same way was downloaded whole each minute: it waits
                // two checks, then four, eight, up to an hour, as the CLI's updater waits on a build it refused. A
                // newer version is tried at once.
                if let Some(failed) = self.failed.as_ref().filter(|failed| failed.version == version) {
                    if self.now.abs_diff(failed.at) < retry_wait(failed.tries) {
                        self.updating = false;
                        return;
                    }
                }
                // Said once per version: the check repeats every minute.
                if self.found.as_ref() != Some(&version) {
                    effects.push(Effect::Log(format!("update: found {version}")));
                }
                self.found = Some(version);
                // Where installing ends the app, the row shows from the install's start.
                if !self.install_exits_app {
                    self.installing();
                }
                effects.push(Effect::DownloadUpdate);
            }
            Event::UpdateDownloaded => {
                if self.install_exits_app {
                    self.install_held = true;
                } else {
                    effects.push(Effect::InstallUpdate);
                }
            }
            // `updating` stays set: until the relaunch this process is the old version, and a check would install
            // the same one again.
            Event::UpdateInstalled => {
                if let Some(version) = &self.found {
                    effects.push(Effect::Log(format!("update: installed {version}")));
                }
                self.state.app_update = AppUpdate::None;
                self.relaunch = true;
            }
            Event::UpdateFailed(failure) => self.update_failed(failure, effects),
            // Heard whatever became of the CLI since the click: the runner always answers, so the row never waits.
            Event::LogsExported(Ok(exported)) => {
                self.state.logs = LogsExport::Saved(exported.shown);
                effects.extend([Effect::Reveal(exported.zip), Effect::Log("logs: exported".into())]);
            }
            Event::LogsExported(Err(failure)) => {
                self.state.logs = LogsExport::Failed(failure);
                effects.push(Effect::Log(format!("logs: export failed: {}", reason(failure))));
            }
        }
    }

    /// The row says the update installs. A version already blocked keeps its row while it is tried again, so the menu
    /// does not flip.
    fn installing(&mut self) {
        if self.found.as_ref().is_some_and(|version| self.state.app_update != AppUpdate::Blocked(version.clone())) {
            self.state.app_update = AppUpdate::Installing;
        }
    }

    /// A failure changes nothing on disk: the next check tries again.
    fn update_failed(&mut self, failure: UpdateFailure, effects: &mut Vec<Effect>) {
        self.updating = false;
        let word = match failure {
            UpdateFailure::Check => "check",
            UpdateFailure::Download => "download",
            UpdateFailure::Signature => "signature",
            UpdateFailure::Install => "install",
            // Nothing was downloaded. The menu offers the page instead, and the log says so once per version.
            UpdateFailure::NotWritable => {
                let Some(version) = self.found.clone() else { return };
                if self.skipped.as_ref() != Some(&version) {
                    effects.push(Effect::Log("update: skipped not-writable".into()));
                }
                self.skipped = Some(version.clone());
                self.state.app_update = AppUpdate::Blocked(version);
                return;
            }
        };
        effects.push(Effect::Log(format!("update: failed {word}")));
        if failure != UpdateFailure::Check
            && let Some(version) = self.found.clone()
        {
            let tries =
                self.failed.as_ref().filter(|failed| failed.version == version).map_or(1, |failed| failed.tries + 1);
            self.failed = Some(Failed { version, tries, at: self.now });
        }
        if self.state.app_update == AppUpdate::Installing {
            self.state.app_update = AppUpdate::None;
        }
    }

    /// The CLI install or a sign-in: no update check starts, and no relaunch, while one runs.
    fn running(&self) -> bool {
        self.state.cli == CliState::Installing || self.login.is_some()
    }

    /// The relaunch, and an install that ends the app, would cut short a run or a daemon start, so they wait for
    /// them, each bounded by its deadline. For the window only while Chief models holds what the person typed, or an
    /// ask under way: the new process would show it empty, and an answer would be lost. The other screens hold
    /// nothing typed, and the new process shows them again; an open window alone never holds an update.
    fn relaunch_waits(&self) -> bool {
        self.running() || self.keep.starting() || (self.chief_held && self.showing(Screen::ChiefModels))
    }

    /// The process ends with the window open, its screen never answered, so the new process asks again: Sign in opened
    /// from the menu was asked before. Sign in that shows though this computer signed in elsewhere is no question left.
    /// A first CLI install that failed runs again at the start by itself.
    fn forget_unanswered(&mut self, effects: &mut Vec<Effect>) {
        let Some(screen) = self.window.as_ref().map(|shown| shown.screen) else { return };
        let signed_in = self.state.signed_in == Some(true);
        self.remember(
            |saved| match screen {
                Screen::SignIn if !signed_in => saved.asked_sign_in = false,
                Screen::SignIn => {}
                Screen::Install | Screen::ChiefModels => {}
            },
            effects,
        );
    }

    /// Only a button the window shows does something, so a second click on one that started a run does nothing.
    fn act(&mut self, action: Action, effects: &mut Vec<Effect>) {
        let Some(shown) = &self.window else { return };
        match (shown.screen, shown.phase, action) {
            (Screen::Install, Phase::Failed, Action::Retry) => self.install(effects),
            (Screen::SignIn, Phase::Offer, Action::SignIn) | (Screen::SignIn, Phase::Failed, Action::Retry) => {
                let working = screen_at(Screen::SignIn, Phase::Working, Vec::new());
                self.login = Some(working.clone());
                effects.push(Effect::RunLogin);
                self.show(Some(working), effects);
            }
            (Screen::SignIn, Phase::Offer, Action::Later) => {
                self.remember(|saved| saved.asked_sign_in = true, effects);
                self.next(effects);
            }
            (Screen::SignIn, Phase::Working | Phase::Browser, Action::Cancel) => {
                self.login = None;
                effects.push(Effect::CancelLogin);
                self.show(Some(screen_at(Screen::SignIn, Phase::Offer, Vec::new())), effects);
            }
            _ => {}
        }
    }

    fn login_event(&mut self, event: LoginEvent, effects: &mut Vec<Effect>) {
        // A sign-in that was cancelled or went with its CLI answers late: nothing reads it, but for a success while its
        // CLI is here, as one that finished just after its cancel signed this computer in all the same.
        let Some(login) = &mut self.login else {
            if event == LoginEvent::Done(Ok(())) && self.state.cli == CliState::Found {
                self.signed_in(effects);
            }
            return;
        };
        match event {
            LoginEvent::AuthorizeUrl(url) => {
                effects.push(Effect::OpenUrl(url));
                login.phase = Phase::Browser;
                login.lines.clear();
                self.redraw(Screen::SignIn, effects);
            }
            LoginEvent::Waiting(text) => {
                login.lines = vec![text];
                self.redraw(Screen::SignIn, effects);
            }
            LoginEvent::Done(Ok(())) => self.signed_in(effects),
            LoginEvent::Done(Err(text)) => {
                self.login = None;
                if self.showing(Screen::SignIn) {
                    self.show(Some(screen_at(Screen::SignIn, Phase::Failed, vec![text])), effects);
                }
            }
        }
    }

    fn signed_in(&mut self, effects: &mut Vec<Effect>) {
        self.login = None;
        self.state.signed_in = Some(true);
        self.remember(|saved| saved.asked_sign_in = true, effects);
        self.reading += 1;
        effects.push(Effect::ReadAuth);
        if self.showing(Screen::SignIn) {
            self.next(effects);
        }
    }

    /// A CLI is here, as at start: the caller watches the daemon or starts it.
    fn found(&mut self, effects: &mut Vec<Effect>) {
        self.state.cli = CliState::Found;
        self.remember(|saved| saved.cli_seen = true, effects);
        self.keep = KeepAlive::new();
        self.awaiting_account = true;
        self.read(effects);
    }

    fn run_start(&mut self, effects: &mut Vec<Effect>) {
        self.read_when_up = true;
        effects.push(Effect::RunStart);
    }

    fn stop_watch(&mut self, effects: &mut Vec<Effect>) {
        self.keep.stop_watch();
        effects.push(Effect::StopWatch);
    }

    /// Only where no CLI is: a CLI found after a failed install is never installed over.
    fn install(&mut self, effects: &mut Vec<Effect>) {
        if !matches!(self.state.cli, CliState::Removed | CliState::InstallFailed) {
            return;
        }
        self.state.cli = CliState::Installing;
        self.step = GETTING_READY;
        effects.push(Effect::RunInstall);
        self.show(Some(self.view_of(Screen::Install)), effects);
    }

    /// A new round of reads, with its own tries. The menu's minute counts from a round's start.
    fn read(&mut self, effects: &mut Vec<Effect>) {
        self.tries = 0;
        self.ask_again = false;
        self.last_read = self.now;
        effects.push(Effect::ReadVersion);
        self.ask(effects);
    }

    /// The account alone: a retry asks no version, which only About shows, beside a slow cold start.
    fn ask(&mut self, effects: &mut Vec<Effect>) {
        effects.push(Effect::ReadAuth);
        self.reading += 1;
        self.tries += 1;
    }

    /// The account is still unknown and no read runs: the next tick asks again, while the round has tries left.
    fn no_answer(&mut self, effects: &mut Vec<Effect>) {
        if self.tries < ACCOUNT_TRIES {
            self.ask_again = true;
            let next = self.tries + 1;
            effects.push(Effect::Log(format!("account: no answer; asking again ({next} of {ACCOUNT_TRIES})")));
        } else {
            effects.push(Effect::Log(format!("account: no answer after {ACCOUNT_TRIES} tries")));
            // The install has finished: its screen gives way, as at an answer.
            if self.showing(Screen::Install) {
                self.next(effects);
            }
        }
    }

    /// At the account's first answer, the window shows the screen that is due. A window that shows another screen keeps
    /// it; the Install screen gives way, as its install has finished.
    fn first_screen(&mut self, effects: &mut Vec<Effect>) {
        if !std::mem::take(&mut self.awaiting_account) {
            return;
        }
        if self.window.as_ref().is_some_and(|shown| shown.screen != Screen::Install) {
            return;
        }
        let view = due(&self.state).map(|screen| self.view_of(screen));
        if view != self.window {
            self.show(view, effects);
        }
    }

    /// A screen ended: the next one due, or no window.
    fn next(&mut self, effects: &mut Vec<Effect>) {
        let view = due(&self.state).map(|screen| self.view_of(screen));
        self.show(view, effects);
    }

    /// The screen as it stands: what runs shows its progress, else the offer.
    fn view_of(&self, screen: Screen) -> View {
        match screen {
            Screen::Install => screen_at(screen, Phase::Working, vec![self.step.to_string()]),
            Screen::SignIn => self.login.clone().unwrap_or_else(|| screen_at(screen, Phase::Offer, Vec::new())),
            Screen::ChiefModels => screen_at(screen, Phase::Offer, Vec::new()),
        }
    }

    /// A run that moved on is drawn only in a window that shows it: a closed window stays closed.
    fn redraw(&mut self, screen: Screen, effects: &mut Vec<Effect>) {
        if self.showing(screen) {
            self.show(Some(self.view_of(screen)), effects);
        }
    }

    fn showing(&self, screen: Screen) -> bool {
        self.window.as_ref().is_some_and(|shown| shown.screen == screen)
    }

    fn show(&mut self, view: Option<View>, effects: &mut Vec<Effect>) {
        self.window = view.clone();
        effects.push(Effect::Show(view));
    }

    /// Saves only what changed.
    fn remember(&mut self, change: impl FnOnce(&mut Saved), effects: &mut Vec<Effect>) {
        let before = self.state.saved;
        change(&mut self.state.saved);
        if self.state.saved != before {
            effects.push(Effect::Save(self.state.saved));
        }
    }

    /// Every event ends here: a menu that changed is sent, and logged. Credits that changed go first, so a menu that
    /// draws About with them has them.
    fn send_menu(&mut self, effects: &mut Vec<Effect>) {
        self.state.daemon = self.keep.daemon();
        let credits = about_credits(&self.state);
        if credits != self.credits {
            effects.push(Effect::AboutCredits(credits.clone()));
            self.credits = credits;
        }
        let items = menu(&self.state);
        if items != self.menu {
            effects.push(Effect::Menu(items.clone()));
            effects.push(Effect::Log(format!("menu: {}", menu_log(&items))));
            self.menu = items;
        }
    }
}

/// A version whose download, signature or install failed `tries` times, the last at `at`.
struct Failed {
    version: String,
    tries: u32,
    at: u64,
}

/// How long a version that failed `tries` times waits: two checks, then four, eight, up to an hour.
fn retry_wait(tries: u32) -> u64 {
    (CHECK_EVERY_SECS << tries.min(6)).min(RETRY_MAX_SECS)
}

/// `--update-held=<version>,<tries>` and nothing else: a version as the manifest's (X.Y.Z, `plain_version`), and tries
/// from 1 to 99 written plain, as the installer writes them. None for any other text.
fn held_argument(arg: &str) -> Option<(String, u32)> {
    let (version, tries) = arg.strip_prefix(HELD_ARGUMENT)?.split_once(',')?;
    let plain =
        matches!(tries.len(), 1 | 2) && !tries.starts_with('0') && tries.bytes().all(|byte| byte.is_ascii_digit());
    if !plain {
        return None;
    }
    Some((plain_version(version)?, tries.parse().ok()?))
}

fn screen_at(screen: Screen, phase: Phase, lines: Vec<String>) -> View {
    View { screen, phase, lines }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::install::{DOWNLOADING_HARNESS, GETTING_READY, INSTALLING_TMUX};
    use crate::model::UPDATING_APP;
    use crate::types::{
        Action, DialStatus, Effect, Event, ExportFailure, Exported, LoginEvent, MenuAction, MenuItem, NotifyMode,
        Phase, Saved, Screen, UpdateFailure, View, VoiceLang,
    };
    use std::ffi::OsString;
    use std::path::PathBuf;

    /// Second 0 of a minute.
    const B: u64 = 1794556800;

    /// How often the app asks for its own update: as often as the CLI.
    const M1: u64 = 60;

    /// A CLI seen before and a login item registered: only what each test does is saved.
    const SEEN: Saved = Saved { version: 1, cli_seen: true, asked_sign_in: false, login_item: true };

    fn found() -> App {
        found_where(false)
    }

    /// Found, where installing the app's update ends the app (`true`) or not.
    fn found_where(install_exits_app: bool) -> App {
        App::new(SEEN, true, false, B, install_exits_app).0
    }

    /// No CLI, never seen.
    fn fresh() -> App {
        App::new(Saved { login_item: true, ..Saved::default() }, false, false, B, false).0
    }

    fn removed() -> App {
        App::new(SEEN, false, false, B, false).0
    }

    fn has(effects: &[Effect], effect: &Effect) -> bool {
        effects.contains(effect)
    }

    fn count(effects: &[Effect], effect: &Effect) -> usize {
        effects.iter().filter(|each| *each == effect).count()
    }

    /// The labels of the last menu sent.
    fn rows(effects: &[Effect]) -> Vec<String> {
        let items = effects
            .iter()
            .rev()
            .find_map(|effect| match effect {
                Effect::Menu(items) => Some(items),
                _ => None,
            })
            .expect("a menu");
        items
            .iter()
            .filter_map(|item| match item {
                MenuItem::Text(label)
                | MenuItem::Action(_, label)
                | MenuItem::Check(_, label, _)
                | MenuItem::Submenu(label, _) => Some(label.clone()),
                MenuItem::Separator => None,
            })
            .collect()
    }

    /// The items of the last menu sent.
    fn menu_of(effects: &[Effect]) -> Vec<MenuItem> {
        effects
            .iter()
            .rev()
            .find_map(|effect| match effect {
                Effect::Menu(items) => Some(items.clone()),
                _ => None,
            })
            .expect("a menu")
    }

    /// What the window was told to show, in order.
    fn shows(effects: &[Effect]) -> Vec<Option<View>> {
        effects
            .iter()
            .filter_map(|effect| match effect {
                Effect::Show(view) => Some(view.clone()),
                _ => None,
            })
            .collect()
    }

    /// The log lines that are not the menu.
    fn logs(effects: &[Effect]) -> Vec<String> {
        effects
            .iter()
            .filter_map(|effect| match effect {
                Effect::Log(line) if !line.starts_with("menu: ") => Some(line.clone()),
                _ => None,
            })
            .collect()
    }

    fn shown(screen: Screen, phase: Phase, lines: &[&str]) -> Option<View> {
        Some(View { screen, phase, lines: lines.iter().map(|line| line.to_string()).collect() })
    }

    fn tick(now: u64) -> Event {
        Event::Tick { now, desktop_running: false }
    }

    fn login(event: LoginEvent) -> Event {
        Event::Login(event)
    }

    /// The account's first answer.
    fn answer(app: &mut App, signed_in: bool) -> Vec<Effect> {
        app.handle(Event::Auth(Some(signed_in)))
    }

    /// Found, signed out: the window offers sign-in.
    fn on_sign_in() -> App {
        on_sign_in_where(false)
    }

    fn on_sign_in_where(install_exits_app: bool) -> App {
        let mut app = found_where(install_exits_app);
        answer(&mut app, false);
        assert_eq!(app.view(), shown(Screen::SignIn, Phase::Offer, &[]));
        app
    }

    #[test]
    fn a_found_cli_is_watched_and_read() {
        let (app, effects) = App::new(Saved::default(), true, false, B, false);
        let seen = Saved { cli_seen: true, ..Saved::default() };
        let asked =
            [Effect::SpawnWatch, Effect::ReadAuth, Effect::ReadVersion, Effect::Save(seen), Effect::RegisterLoginItem];
        for effect in asked {
            assert!(has(&effects, &effect), "{effect:?}");
        }
        assert_eq!(rows(&effects)[0], "Starting Harness");
        assert!(shows(&effects).is_empty());
        assert_eq!(app.view(), None);

        let (_, effects) = App::new(SEEN, true, false, B, false);
        assert!(!effects.iter().any(|effect| matches!(effect, Effect::Save(_))));
    }

    #[test]
    fn no_cli_ever_seen_installs_on_its_own() {
        let (app, effects) = App::new(Saved::default(), false, false, B, false);
        assert!(has(&effects, &Effect::RunInstall));
        assert!(!has(&effects, &Effect::SpawnWatch));
        assert_eq!(shows(&effects), [shown(Screen::Install, Phase::Working, &[GETTING_READY])]);
        assert_eq!(rows(&effects)[0], "Setting up Harness");
        assert_eq!(app.view(), shown(Screen::Install, Phase::Working, &[GETTING_READY]));
    }

    #[test]
    fn a_cli_that_was_seen_and_is_gone_is_never_reinstalled() {
        let (app, effects) = App::new(SEEN, false, false, B, false);
        assert!(
            effects.iter().all(|effect| matches!(effect, Effect::Menu(_) | Effect::Log(_) | Effect::ReadLoginItem)),
            "{effects:?}"
        );
        assert_eq!(rows(&effects), ["Harness removed", "Install", "Start at login", "About", "Quit"]);
        assert_eq!(app.view(), None);

        let mut app = found();
        let effects = app.handle(Event::Cli(false));
        assert!(has(&effects, &Effect::StopWatch));
        assert!(!has(&effects, &Effect::RunInstall));
        assert_eq!(rows(&effects), ["Harness removed", "Install", "Start at login", "About", "Quit"]);
    }

    #[test]
    fn a_cli_that_goes_away_ends_what_needed_it() {
        let mut app = on_sign_in();
        app.handle(Event::Act(Action::SignIn));
        let effects = app.handle(Event::Cli(false));
        assert!(has(&effects, &Effect::StopWatch));
        assert_eq!(shows(&effects), [None]);
        assert_eq!(rows(&effects), ["Harness removed", "Install", "Start at login", "About", "Quit"]);

        // The sign-in it was running is gone with it: a CLI that comes back can sign in again.
        app.handle(Event::Cli(true));
        assert_eq!(shows(&answer(&mut app, false)), [shown(Screen::SignIn, Phase::Offer, &[])]);
        assert!(has(&app.handle(Event::Act(Action::SignIn)), &Effect::RunLogin));
    }

    #[test]
    fn reads_that_answer_after_the_cli_went_away_are_not_heard() {
        let mut app = found();
        let mut effects = app.handle(Event::Cli(false));
        effects.extend(app.handle(Event::Auth(Some(true))));
        assert_eq!(rows(&effects), ["Harness removed", "Install", "Start at login", "About", "Quit"]);
    }

    #[test]
    fn the_login_item_is_registered_once() {
        let saved = Saved { cli_seen: true, ..Saved::default() };
        let (mut app, effects) = App::new(saved, true, false, B, false);
        assert!(has(&effects, &Effect::RegisterLoginItem));
        let registered = Saved { login_item: true, ..saved };
        assert_eq!(app.handle(Event::LoginItem(true)), [Effect::Save(registered)]);

        let (_, effects) = App::new(registered, true, false, B, false);
        assert!(!has(&effects, &Effect::RegisterLoginItem));

        let (mut app, _) = App::new(saved, true, false, B, false);
        assert!(app.handle(Event::LoginItem(false)).is_empty());
    }

    /// The Start at login row of the last menu sent.
    fn login_row(effects: &[Effect]) -> MenuItem {
        let row = |item: &MenuItem| matches!(item, MenuItem::Check(_, label, _) if label == "Start at login");
        menu_of(effects).into_iter().find(row).expect("a Start at login row")
    }

    fn login_on() -> MenuItem {
        MenuItem::Check(MenuAction::LoginOff, "Start at login".into(), true)
    }

    fn login_off() -> MenuItem {
        MenuItem::Check(MenuAction::LoginOn, "Start at login".into(), false)
    }

    #[test]
    fn the_login_item_is_read_at_start_and_when_the_menu_may_open() {
        for (saved, cli) in [(Saved::default(), false), (SEEN, true), (SEEN, false)] {
            let (mut app, effects) = App::new(saved, cli, false, B, false);
            assert_eq!(count(&effects, &Effect::ReadLoginItem), 1, "{saved:?}");
            // After a first registration, so it says what that left.
            let at = |effect: &Effect| effects.iter().position(|each| each == effect);
            assert!(at(&Effect::RegisterLoginItem) < at(&Effect::ReadLoginItem), "{saved:?}");
            // Before anything the CLI answers, so no menu with the dial's rows shows an item that is on as off.
            assert_eq!(at(&Effect::ReadLoginItem), Some(usize::from(!saved.login_item)), "{saved:?}");
            // At each opening, with no wait between two, whatever became of the CLI.
            for _ in 0..2 {
                assert_eq!(app.handle(Event::PointerOver), [Effect::ReadLoginItem]);
                let opened = app.handle(Event::MenuOpened { now: B + 1, desktop_installed: false });
                assert_eq!(opened, [Effect::ReadLoginItem]);
            }
        }
    }

    #[test]
    fn the_login_row_is_what_the_system_says() {
        let mut app = found();
        assert_eq!(login_row(&app.handle(Event::StartsAtLogin(Ok(true)))), login_on());
        assert!(app.handle(Event::StartsAtLogin(Ok(true))).is_empty());
        // Turned off in the system's own settings.
        assert_eq!(login_row(&app.handle(Event::StartsAtLogin(Ok(false)))), login_off());
        // It stays through what takes every row of the dial and the CLI away.
        app.handle(Event::StartsAtLogin(Ok(true)));
        assert_eq!(login_row(&app.handle(Event::Cli(false))), login_on());
    }

    #[test]
    fn a_login_item_that_cannot_be_read_keeps_its_row_and_is_said_once() {
        let mut app = found();
        app.handle(Event::StartsAtLogin(Ok(true)));
        let unread = |code: u32| Event::StartsAtLogin(Err(format!("Login item not read (error {code}).")));
        let said = |code: u32| [Effect::Log(format!("login item: Login item not read (error {code})."))];
        assert_eq!(app.handle(unread(13)), said(13));
        // Linux reads it every 5 s: the same failure is not a line each time.
        assert!(app.handle(unread(13)).is_empty());
        assert_eq!(app.handle(unread(5)), said(5));
        assert!(app.handle(Event::StartsAtLogin(Ok(true))).is_empty());
        assert_eq!(app.handle(unread(5)), said(5));
    }

    #[test]
    fn a_click_on_start_at_login_changes_it_and_draws_the_row_where_the_system_is() {
        for on in [true, false] {
            let mut app = found();
            app.handle(Event::StartsAtLogin(Ok(!on)));
            let menu = app.menu.clone();
            let click = if on { MenuAction::LoginOn } else { MenuAction::LoginOff };
            // A native check flips by itself: the menu drawn again puts it back until the system answers.
            assert_eq!(
                app.handle(Event::Menu(click)),
                [Effect::SetLoginItem(on), Effect::ReadLoginItem, Effect::Menu(menu)]
            );
            // The change failed, or waits for System Settings: nothing moves.
            assert!(app.handle(Event::StartsAtLogin(Ok(!on))).is_empty());
            let row = if on { login_on() } else { login_off() };
            assert_eq!(login_row(&app.handle(Event::StartsAtLogin(Ok(on)))), row);
        }
    }

    /// The person's own off, though the first registration never worked: the next start does not register again.
    #[test]
    fn a_login_item_turned_off_from_the_menu_is_never_registered_again() {
        let saved = Saved { cli_seen: true, ..Saved::default() };
        let (mut app, _) = App::new(saved, true, false, B, false);
        app.handle(Event::LoginItem(false));
        let kept = Saved { login_item: true, ..saved };
        assert!(has(&app.handle(Event::Menu(MenuAction::LoginOff)), &Effect::Save(kept)));
        let (_, effects) = App::new(kept, true, false, B, false);
        assert!(!has(&effects, &Effect::RegisterLoginItem));
        // One that is on needs no first registration either: taken away in the system later, it stays away.
        let (mut app, _) = App::new(saved, true, false, B, false);
        assert!(!has(&app.handle(Event::Menu(MenuAction::LoginOn)), &Effect::Save(kept)));
        assert!(has(&app.handle(Event::StartsAtLogin(Ok(true))), &Effect::Save(kept)));
    }

    /// The state an older version left, its item since removed or turned off in the system: the update's first start
    /// reads the item and sets nothing.
    #[test]
    fn an_update_sets_no_login_item() {
        for install_exits_app in [true, false] {
            let (mut app, mut effects) = App::new(SEEN, true, false, B, install_exits_app);
            effects.extend(app.handle(Event::StartsAtLogin(Ok(false))));
            effects.extend(app.handle(Event::MenuOpened { now: B + 1, desktop_installed: false }));
            effects.extend(app.handle(tick(B + 5)));
            let sets = |effect: &Effect| matches!(effect, Effect::RegisterLoginItem | Effect::SetLoginItem(_));
            assert!(!effects.iter().any(sets), "{effects:?}");
        }
    }

    #[test]
    fn an_install_that_works_starts_the_daemon_and_moves_on() {
        let mut app = fresh();
        let effects = app.handle(Event::InstallDone(Ok(())));
        let seen = Saved { cli_seen: true, login_item: true, ..Saved::default() };
        for effect in [Effect::Save(seen), Effect::RunStart, Effect::ReadAuth] {
            assert!(has(&effects, &effect), "{effect:?}");
        }
        assert!(!has(&effects, &Effect::SpawnWatch));
        assert!(shows(&effects).is_empty());
        assert_eq!(app.view(), shown(Screen::Install, Phase::Working, &[GETTING_READY]));
        assert_eq!(rows(&effects)[0], "Starting Harness");

        // Started at once, outside the slot, and once: a tick in the next slot asks nothing while it runs.
        assert!(!has(&app.handle(tick(B + 70)), &Effect::RunStart));
        assert!(has(&app.handle(Event::StartDone { ok: true }), &Effect::SpawnWatch));
        assert_eq!(shows(&answer(&mut app, false)), [shown(Screen::SignIn, Phase::Offer, &[])]);
    }

    #[test]
    fn an_install_while_the_desktop_app_runs_leaves_the_start_to_it() {
        let mut app = fresh();
        app.handle(Event::Tick { now: B + 5, desktop_running: true });
        let effects = app.handle(Event::InstallDone(Ok(())));
        assert!(!has(&effects, &Effect::RunStart));
        assert!(has(&effects, &Effect::SpawnWatch));
        assert_eq!(logs(&effects), ["keep-alive: the desktop app runs; not starting"]);
    }

    #[test]
    fn an_install_that_fails_shows_its_lines_and_retry() {
        let mut app = fresh();
        let effects = app.handle(Event::InstallDone(Err(vec!["a".into(), "b".into()])));
        assert_eq!(shows(&effects), [shown(Screen::Install, Phase::Failed, &["a", "b"])]);
        assert_eq!(rows(&effects)[..2], ["Setting up Harness", "Install"]);

        let effects = app.handle(Event::Act(Action::Retry));
        assert!(has(&effects, &Effect::RunInstall));
        assert_eq!(shows(&effects), [shown(Screen::Install, Phase::Working, &[GETTING_READY])]);
    }

    #[test]
    fn the_install_screen_shows_its_step() {
        let at = |step: &str| shown(Screen::Install, Phase::Working, &[step]);
        let (mut app, effects) = App::new(Saved::default(), false, false, B, false);
        assert_eq!(shows(&effects), [at(GETTING_READY)]);
        assert_eq!(shows(&app.handle(Event::InstallStep(INSTALLING_TMUX))), [at(INSTALLING_TMUX)]);
        assert!(shows(&app.handle(Event::InstallStep(INSTALLING_TMUX))).is_empty());

        // A closed window stays closed.
        app.handle(Event::WindowClosed);
        assert!(shows(&app.handle(Event::InstallStep(DOWNLOADING_HARNESS))).is_empty());
        assert_eq!(app.view(), None);

        // Retry starts again at the beginning.
        let mut app = fresh();
        app.handle(Event::InstallStep(DOWNLOADING_HARNESS));
        app.handle(Event::InstallDone(Err(vec!["a".into()])));
        assert_eq!(shows(&app.handle(Event::Act(Action::Retry))), [at(GETTING_READY)]);

        // The last step stays until the first screen is chosen; a step that comes after the install is not drawn.
        let mut app = fresh();
        app.handle(Event::InstallStep(INSTALLING_TMUX));
        app.handle(Event::InstallDone(Ok(())));
        assert_eq!(app.view(), at(INSTALLING_TMUX));
        assert!(shows(&app.handle(Event::InstallStep(DOWNLOADING_HARNESS))).is_empty());
        assert_eq!(app.view(), at(INSTALLING_TMUX));
    }

    #[test]
    fn retry_never_installs_over_a_cli_that_was_found() {
        let mut app = fresh();
        app.handle(Event::InstallDone(Err(vec!["a".into()])));
        app.handle(Event::Cli(true));
        assert!(!has(&app.handle(Event::Act(Action::Retry)), &Effect::RunInstall));
    }

    #[test]
    fn the_first_screen_waits_for_the_account() {
        // The account's answer chooses it, once.
        let mut app = found();
        assert_eq!(shows(&app.handle(Event::Auth(Some(false)))), [shown(Screen::SignIn, Phase::Offer, &[])]);
        assert!(shows(&app.handle(Event::Auth(Some(false)))).is_empty());

        // The Install screen gives way at it.
        let mut app = fresh();
        app.handle(Event::InstallDone(Ok(())));
        assert_eq!(shows(&app.handle(Event::Auth(Some(true)))), [None]);

        let asked = Saved { asked_sign_in: true, ..SEEN };
        let mut app = App::new(asked, true, false, B, false).0;
        assert!(shows(&answer(&mut app, false)).is_empty());
        assert_eq!(app.view(), None);
    }

    #[test]
    fn no_offer_screen_at_first_run() {
        let mut app = found();
        let effects = answer(&mut app, true);
        assert!(shows(&effects).is_empty());
        assert_eq!(app.view(), None);

        // After the CLI's install too: the Install screen closes.
        let mut app = fresh();
        app.handle(Event::InstallDone(Ok(())));
        assert_eq!(shows(&answer(&mut app, true)), [None]);
        assert_eq!(app.view(), None);
    }

    #[test]
    fn sign_in_from_offer_to_browser_to_done() {
        let mut app = on_sign_in();
        let effects = app.handle(Event::Act(Action::SignIn));
        assert!(has(&effects, &Effect::RunLogin));
        assert_eq!(shows(&effects), [shown(Screen::SignIn, Phase::Working, &[])]);

        let url = "https://id.example/a?state=S".to_string();
        let effects = app.handle(login(LoginEvent::AuthorizeUrl(url.clone())));
        assert!(has(&effects, &Effect::OpenUrl(url)));
        assert_eq!(shows(&effects), [shown(Screen::SignIn, Phase::Browser, &[])]);

        let effects = app.handle(login(LoginEvent::Waiting("w".into())));
        assert_eq!(shows(&effects), [shown(Screen::SignIn, Phase::Browser, &["w"])]);

        let effects = app.handle(login(LoginEvent::Done(Ok(()))));
        assert!(has(&effects, &Effect::Save(Saved { asked_sign_in: true, ..SEEN })));
        assert!(has(&effects, &Effect::ReadAuth));
        assert!(rows(&effects).contains(&"Signed in".to_string()));
        // Nothing is due after it: the window closes.
        assert_eq!(shows(&effects), [None]);
    }

    #[test]
    fn a_sign_in_that_fails_offers_retry() {
        let mut app = on_sign_in();
        app.handle(Event::Act(Action::SignIn));
        let effects = app.handle(login(LoginEvent::Done(Err("fetch failed".into()))));
        assert_eq!(shows(&effects), [shown(Screen::SignIn, Phase::Failed, &["fetch failed"])]);
        assert!(has(&app.handle(Event::Act(Action::Retry)), &Effect::RunLogin));
    }

    #[test]
    fn cancel_takes_the_sign_in_back() {
        let mut app = on_sign_in();
        app.handle(Event::Act(Action::SignIn));
        app.handle(login(LoginEvent::AuthorizeUrl("https://id.example/a".into())));
        let effects = app.handle(Event::Act(Action::Cancel));
        assert!(has(&effects, &Effect::CancelLogin));
        assert_eq!(shows(&effects), [shown(Screen::SignIn, Phase::Offer, &[])]);
        assert!(app.handle(login(LoginEvent::Done(Err("cancelled".into())))).is_empty());
    }

    #[test]
    fn a_sign_in_that_finishes_just_after_cancel_signed_in() {
        let mut app = on_sign_in();
        app.handle(Event::Act(Action::SignIn));
        app.handle(login(LoginEvent::AuthorizeUrl("https://id.example/a".into())));
        app.handle(Event::Act(Action::Cancel));
        let effects = app.handle(login(LoginEvent::Done(Ok(()))));
        assert!(has(&effects, &Effect::ReadAuth));
        assert!(has(&effects, &Effect::Save(Saved { asked_sign_in: true, ..SEEN })));
        assert!(rows(&effects).contains(&"Signed in".to_string()));
        assert_eq!(shows(&effects), [None]);

        // One that went with its CLI signed in no CLI that is here.
        let mut app = on_sign_in();
        app.handle(Event::Act(Action::SignIn));
        app.handle(Event::Cli(false));
        assert!(app.handle(login(LoginEvent::Done(Ok(())))).is_empty());
    }

    #[test]
    fn later_is_remembered() {
        let mut app = found();
        answer(&mut app, false);
        let later = Saved { asked_sign_in: true, ..SEEN };
        let effects = app.handle(Event::Act(Action::Later));
        assert!(has(&effects, &Effect::Save(later)));
        assert_eq!(shows(&effects), [None]);

        let mut app = App::new(later, true, false, B, false).0;
        assert!(shows(&answer(&mut app, false)).is_empty());
    }

    #[test]
    fn the_menu_reads_again_at_most_once_a_minute() {
        let reads = |effects: &[Effect]| [Effect::ReadAuth, Effect::ReadVersion].map(|read| has(effects, &read));
        let opened = |now: u64, desktop_installed: bool| Event::MenuOpened { now, desktop_installed };
        let mut app = found();
        assert_eq!(reads(&app.handle(opened(B + 10, false))), [false; 2]);
        assert_eq!(reads(&app.handle(opened(B + 60, false))), [true; 2]);
        assert_eq!(reads(&app.handle(opened(B + 70, false))), [false; 2]);

        let effects = app.handle(opened(B + 80, true));
        assert_eq!(rows(&effects), ["Starting Harness", "Start at login", "Open Tim", "Export logs", "About", "Quit"]);
        assert_eq!(
            rows(&app.handle(opened(B + 90, false))),
            ["Starting Harness", "Start at login", "Export logs", "About", "Quit"]
        );

        assert_eq!(reads(&removed().handle(opened(B + 120, false))), [false; 2]);
    }

    /// Whether the menu offers Sign in.
    fn offers_sign_in(app: &App) -> bool {
        app.menu.iter().any(|item| matches!(item, MenuItem::Action(MenuAction::SignIn, _)))
    }

    #[test]
    fn an_account_read_with_no_answer_asks_again_at_the_next_tick() {
        let reads = |effects: &[Effect]| [Effect::ReadAuth, Effect::ReadVersion].map(|read| has(effects, &read));
        let mut app = found();
        let effects = app.handle(Event::Auth(None));
        assert_eq!(logs(&effects), ["account: no answer; asking again (2 of 4)"]);
        assert_eq!(reads(&effects), [false; 2]);
        assert!(shows(&effects).is_empty());
        // Only the account is asked again: the version waits for the menu's next read, beside no second cold start.
        assert_eq!(reads(&app.handle(tick(B + 5))), [true, false]);
        assert_eq!(reads(&app.handle(tick(B + 10))), [false; 2]);

        // Unknown is not signed out: the answer that comes then still offers sign-in, once.
        let effects = answer(&mut app, false);
        assert_eq!(shows(&effects), [shown(Screen::SignIn, Phase::Offer, &[])]);
        assert!(rows(&effects).contains(&"Sign in…".to_string()));
    }

    #[test]
    fn an_account_that_never_answers_is_asked_four_times_in_all() {
        let mut app = found();
        let mut asked = 1;
        for now in [B + 5, B + 10, B + 15] {
            app.handle(Event::Auth(None));
            asked += count(&app.handle(tick(now)), &Effect::ReadAuth);
        }
        assert_eq!(asked, 4);
        let effects = app.handle(Event::Auth(None));
        assert_eq!(logs(&effects), ["account: no answer after 4 tries"]);
        for now in [B + 20, B + 25] {
            assert!(!has(&app.handle(tick(now)), &Effect::ReadAuth));
        }
        // Left unknown: nothing is offered on a guess.
        assert_eq!(app.view(), None);
        assert!(!offers_sign_in(&app));

        // A later read starts its own four, and its answer still offers sign-in.
        assert!(has(&app.handle(Event::MenuOpened { now: B + 60, desktop_installed: false }), &Effect::ReadAuth));
        assert_eq!(logs(&app.handle(Event::Auth(None))), ["account: no answer; asking again (2 of 4)"]);
        assert!(has(&app.handle(tick(B + 65)), &Effect::ReadAuth));
        assert_eq!(shows(&answer(&mut app, false)), [shown(Screen::SignIn, Phase::Offer, &[])]);
        assert!(offers_sign_in(&app));
    }

    #[test]
    fn the_install_screen_waits_for_the_tries_then_closes() {
        let mut app = fresh();
        app.handle(Event::InstallDone(Ok(())));
        for now in [B + 5, B + 10, B + 15] {
            assert!(shows(&app.handle(Event::Auth(None))).is_empty());
            assert!(has(&app.handle(tick(now)), &Effect::ReadAuth));
        }
        assert_eq!(shows(&app.handle(Event::Auth(None))), [None]);
    }

    #[test]
    fn a_known_account_is_not_asked_again_early() {
        let mut app = found();
        answer(&mut app, false);
        assert!(has(&app.handle(Event::MenuOpened { now: B + 60, desktop_installed: false }), &Effect::ReadAuth));
        let effects = app.handle(Event::Auth(None));
        assert!(logs(&effects).is_empty(), "{effects:?}");
        for now in [B + 65, B + 70] {
            assert!(!has(&app.handle(tick(now)), &Effect::ReadAuth));
        }
        assert!(offers_sign_in(&app));
    }

    #[test]
    fn an_account_known_before_the_tick_is_not_asked_again() {
        let mut app = found();
        assert_eq!(logs(&app.handle(Event::Auth(None))), ["account: no answer; asking again (2 of 4)"]);
        // A sign-in that finished meanwhile knows the account, and reads it once itself.
        assert_eq!(count(&app.handle(login(LoginEvent::Done(Ok(())))), &Effect::ReadAuth), 1);
        assert!(!has(&app.handle(tick(B + 5)), &Effect::ReadAuth));
    }

    #[test]
    fn a_cli_found_again_counts_only_its_own_reads() {
        let mut app = found();
        // The first CLI goes with its read unanswered; its answer, late, is read by nothing.
        app.handle(Event::Cli(false));
        app.handle(Event::Auth(None));
        app.handle(Event::Cli(true));
        assert_eq!(logs(&app.handle(Event::Auth(None))), ["account: no answer; asking again (2 of 4)"]);
        assert!(has(&app.handle(tick(B + 5)), &Effect::ReadAuth));
    }

    #[test]
    fn no_account_read_is_asked_while_one_runs() {
        let mut app = found();
        for now in [B + 5, B + 10] {
            assert!(!has(&app.handle(tick(now)), &Effect::ReadAuth));
        }
        // The menu's read runs beside the first: the first's empty answer waits for it.
        assert!(has(&app.handle(Event::MenuOpened { now: B + 60, desktop_installed: false }), &Effect::ReadAuth));
        assert!(logs(&app.handle(Event::Auth(None))).is_empty());
        for now in [B + 65, B + 70] {
            assert!(!has(&app.handle(tick(now)), &Effect::ReadAuth));
        }
        assert_eq!(logs(&app.handle(Event::Auth(None))), ["account: no answer; asking again (2 of 4)"]);
        assert!(has(&app.handle(tick(B + 75)), &Effect::ReadAuth));
    }

    /// Whether any effect is about Orca, which the devices service sets up on its own.
    fn of_orca(effects: &[Effect]) -> bool {
        effects.iter().any(|effect| format!("{effect:?}").to_lowercase().contains("orca"))
    }

    #[test]
    fn the_menu_opening_runs_nothing_of_orca() {
        let (mut app, mut effects) = App::new(SEEN, true, false, B, false);
        effects.extend(answer(&mut app, true));
        // Past five minutes, when the menu once asked Orca again.
        effects.extend(app.handle(Event::MenuOpened { now: B + 300, desktop_installed: false }));
        assert!(!of_orca(&effects), "{effects:?}");
    }

    #[test]
    fn a_new_cli_version_runs_nothing_of_orca() {
        let (mut app, mut effects) = App::new(SEEN, true, false, B, false);
        effects.extend(answer(&mut app, true));
        effects.extend(app.handle(Event::CliVersion(Some("0.6.66".into()))));
        effects.extend(app.handle(Event::CliVersion(Some("0.6.67".into()))));
        assert!(!of_orca(&effects), "{effects:?}");
    }

    #[test]
    fn the_first_status_line_after_a_start_reads_again() {
        let reads = |effects: &[Effect]| has(effects, &Effect::ReadAuth);
        let line = || {
            Event::WatchLine(DialStatus {
                attached: false,
                fw: None,
                hw: None,
                board: None,
                updating: None,
                problem: None,
                muted: None,
                notify: None,
                voice_lang: None,
            })
        };

        // The reads after an install ran beside the start, while the daemon may have been down.
        let mut app = fresh();
        app.handle(Event::InstallDone(Ok(())));
        answer(&mut app, false);
        app.handle(Event::StartDone { ok: true });
        assert!(reads(&app.handle(line())));
        assert!(!reads(&app.handle(line())));

        let mut app = found();
        app.handle(Event::WatchExit(Some(3)));
        app.handle(tick(B + 5));
        app.handle(Event::WatchExit(Some(3)));
        assert!(has(&app.handle(tick(B + 10)), &Effect::RunStart));
        app.handle(Event::StartDone { ok: true });
        assert!(reads(&app.handle(line())));

        // A watch that connects with no start before it reads nothing.
        assert!(!reads(&found().handle(line())));
    }

    #[test]
    fn a_sound_click_asks_the_dial_and_draws_the_menu_again() {
        let mut app = found();
        let line = DialStatus {
            attached: true,
            fw: Some("0.0.95".into()),
            hw: None,
            board: None,
            updating: None,
            problem: None,
            muted: None,
            notify: None,
            voice_lang: None,
        };
        let menu = menu_of(&app.handle(Event::WatchLine(line)));
        // Twice over: a click remembers nothing, so the same click gives the same effects.
        for _ in 0..2 {
            for (action, on) in [(MenuAction::SoundOff, false), (MenuAction::SoundOn, true)] {
                assert_eq!(app.handle(Event::Menu(action)), [Effect::SetSound(on), Effect::Menu(menu.clone())]);
            }
        }
    }

    #[test]
    fn a_voice_click_asks_the_dial_and_draws_the_menu_again() {
        let mut app = found();
        let line = DialStatus {
            attached: true,
            fw: Some("0.0.95".into()),
            hw: None,
            board: None,
            updating: None,
            problem: None,
            muted: None,
            notify: None,
            voice_lang: None,
        };
        let menu = menu_of(&app.handle(Event::WatchLine(line)));
        // Twice over: a click remembers nothing, so the same click gives the same effects.
        for _ in 0..2 {
            for lang in VoiceLang::ALL {
                assert_eq!(
                    app.handle(Event::Menu(MenuAction::Voice(lang))),
                    [Effect::SetVoice(lang), Effect::Menu(menu.clone())]
                );
            }
        }
    }

    #[test]
    fn the_check_follows_the_dial_not_the_click() {
        let mut app = found();
        let line = |muted| {
            Event::WatchLine(DialStatus {
                attached: true,
                fw: Some("0.0.95".into()),
                hw: None,
                board: None,
                updating: None,
                problem: None,
                muted: Some(muted),
                notify: None,
                voice_lang: None,
            })
        };
        let checks = |effects: &[Effect]| -> Vec<MenuItem> {
            menu_of(effects)
                .into_iter()
                .filter(|item| matches!(item, MenuItem::Check(_, label, _) if label == "Sound"))
                .collect()
        };
        let on = MenuItem::Check(MenuAction::SoundOff, "Sound".into(), true);
        let off = MenuItem::Check(MenuAction::SoundOn, "Sound".into(), false);

        let effects = app.handle(line(false));
        assert_eq!(checks(&effects), vec![on.clone()]);
        assert!(has(
            &effects,
            &Effect::Log("menu: Device ready | Sound ✓ | Start at login | Export logs | About | Quit".into())
        ));

        // The click's own check flipped natively: the menu drawn again puts it back where the dial is.
        let effects = app.handle(Event::Menu(MenuAction::SoundOff));
        assert_eq!(checks(&effects), [on]);
        assert!(!effects.iter().any(|effect| matches!(effect, Effect::Log(text) if text.starts_with("menu:"))));

        let effects = app.handle(line(true));
        assert_eq!(checks(&effects), [off]);
        assert!(has(
            &effects,
            &Effect::Log("menu: Device ready | Sound | Start at login | Export logs | About | Quit".into())
        ));

        assert!(checks(&app.handle(Event::WatchExit(Some(3)))).is_empty());
    }

    #[test]
    fn the_voice_check_follows_the_dial_not_the_click() {
        let mut app = found();
        let line = |voice_lang| {
            Event::WatchLine(DialStatus {
                attached: true,
                fw: Some("0.0.95".into()),
                hw: None,
                board: None,
                updating: None,
                problem: None,
                muted: None,
                notify: None,
                voice_lang,
            })
        };
        let submenus = |effects: &[Effect]| -> Vec<MenuItem> {
            menu_of(effects).into_iter().filter(|item| matches!(item, MenuItem::Submenu(..))).collect()
        };
        let checked = |held: Option<VoiceLang>| {
            let choices = VoiceLang::ALL
                .into_iter()
                .map(|lang| MenuItem::Check(MenuAction::Voice(lang), lang.name().into(), held == Some(lang)))
                .collect();
            MenuItem::Submenu("Voice language".into(), choices)
        };
        let menu_line = |effects: &[Effect]| {
            effects.iter().any(|effect| matches!(effect, Effect::Log(text) if text.starts_with("menu:")))
        };

        let effects = app.handle(line(Some(Some(VoiceLang::En))));
        assert_eq!(submenus(&effects), [checked(Some(VoiceLang::En))]);
        assert!(has(
            &effects,
            &Effect::Log(
                "menu: Device ready | Voice language: English | Start at login | Export logs | About | Quit".into()
            )
        ));

        // The click's own check flipped natively: the menu drawn again puts it back where the dial is.
        let effects = app.handle(Event::Menu(MenuAction::Voice(VoiceLang::Vi)));
        assert_eq!(submenus(&effects), [checked(Some(VoiceLang::En))]);
        assert!(!menu_line(&effects));

        let effects = app.handle(line(Some(Some(VoiceLang::Vi))));
        assert_eq!(submenus(&effects), [checked(Some(VoiceLang::Vi))]);
        assert!(has(
            &effects,
            &Effect::Log(
                "menu: Device ready | Voice language: Tiếng Việt | Start at login | Export logs | About | Quit".into()
            )
        ));

        // The dial holds a code outside the seven.
        let effects = app.handle(line(Some(None)));
        assert_eq!(submenus(&effects), [checked(None)]);
        assert!(has(
            &effects,
            &Effect::Log("menu: Device ready | Voice language | Start at login | Export logs | About | Quit".into())
        ));

        assert!(submenus(&app.handle(Event::WatchExit(Some(3)))).is_empty());
    }

    fn notifying(mode: NotifyMode) -> Event {
        Event::WatchLine(DialStatus {
            attached: true,
            fw: Some("0.0.95".into()),
            hw: None,
            board: None,
            updating: None,
            problem: None,
            muted: None,
            notify: Some(mode),
            voice_lang: None,
        })
    }

    #[test]
    fn a_notifications_click_tells_the_watch_and_draws_the_menu_again() {
        let mut app = found();
        let menu = menu_of(&app.handle(notifying(NotifyMode::Full)));
        // Twice over: a click remembers nothing, so the same click gives the same effects.
        for _ in 0..2 {
            for (action, mode) in [(MenuAction::NotifyYou, NotifyMode::You), (MenuAction::NotifyFull, NotifyMode::Full)]
            {
                assert_eq!(app.handle(Event::Menu(action)), [Effect::SetNotify(mode), Effect::Menu(menu.clone())]);
            }
        }
    }

    #[test]
    fn the_check_follows_the_watch_not_the_click() {
        let mut app = found();
        let submenus = |effects: &[Effect]| -> Vec<MenuItem> {
            menu_of(effects).into_iter().filter(|item| matches!(item, MenuItem::Submenu(..))).collect()
        };
        let checked = |full, you| {
            MenuItem::Submenu(
                "Notifications".into(),
                vec![
                    MenuItem::Check(MenuAction::NotifyFull, "All".into(), full),
                    MenuItem::Check(MenuAction::NotifyYou, "Needs you".into(), you),
                ],
            )
        };

        let effects = app.handle(notifying(NotifyMode::Full));
        assert_eq!(submenus(&effects), [checked(true, false)]);
        assert!(has(
            &effects,
            &Effect::Log(
                "menu: Device ready | Notifications: All | Start at login | Export logs | About | Quit".into()
            )
        ));

        // The click's own check flipped natively: the menu drawn again puts it back where the watch says.
        let effects = app.handle(Event::Menu(MenuAction::NotifyYou));
        assert_eq!(submenus(&effects), [checked(true, false)]);
        assert!(!effects.iter().any(|effect| matches!(effect, Effect::Log(text) if text.starts_with("menu:"))));

        let effects = app.handle(notifying(NotifyMode::You));
        assert_eq!(submenus(&effects), [checked(false, true)]);
        assert!(has(
            &effects,
            &Effect::Log(
                "menu: Device ready | Notifications: Needs you | Start at login | Export logs | About | Quit".into()
            )
        ));

        assert!(submenus(&app.handle(Event::WatchExit(Some(3)))).is_empty());
    }

    #[test]
    fn a_dial_line_changes_the_menu_and_the_log() {
        let mut app = found();
        let line = DialStatus {
            attached: true,
            fw: Some("0.0.95".into()),
            hw: None,
            board: None,
            updating: None,
            problem: None,
            muted: None,
            notify: None,
            voice_lang: None,
        };
        let effects = app.handle(Event::WatchLine(line.clone()));
        assert_eq!(rows(&effects)[0], "Device ready");
        assert!(has(&effects, &Effect::Log("menu: Device ready | Start at login | Export logs | About | Quit".into())));
        assert!(app.handle(Event::WatchLine(line)).is_empty());

        assert_eq!(rows(&app.handle(Event::WatchExit(Some(3))))[0], "Starting Harness");
    }

    #[test]
    fn the_keep_alive_drives_the_daemon() {
        let two_downs = || {
            let mut app = found();
            app.handle(Event::WatchExit(Some(3)));
            assert_eq!(app.handle(tick(B + 5)), [Effect::SpawnWatch, Effect::CheckUpdate]);
            app.handle(Event::WatchExit(Some(3)));
            app
        };

        let mut app = two_downs();
        assert!(has(&app.handle(tick(B + 10)), &Effect::RunStart));
        assert!(has(&app.handle(Event::StartDone { ok: true }), &Effect::SpawnWatch));
        let effects = app.handle(Event::WatchExit(Some(3)));
        assert_eq!(rows(&effects)[0], "Harness stopped");
        assert_eq!(logs(&effects), ["keep-alive: the start changed nothing"]);
        app.handle(tick(B + 15));
        assert!(logs(&app.handle(Event::WatchExit(Some(3)))).is_empty());

        let mut app = two_downs();
        // Told only when a start is held back, not when the desktop app starts running.
        assert!(logs(&app.handle(Event::Tick { now: B + 9, desktop_running: true })).is_empty());
        let effects = app.handle(Event::Tick { now: B + 10, desktop_running: true });
        assert!(!has(&effects, &Effect::RunStart));
        assert!(!has(&effects, &Effect::SpawnWatch));
        assert_eq!(logs(&effects), ["keep-alive: the desktop app runs; not starting"]);
        assert!(logs(&app.handle(Event::Tick { now: B + 15, desktop_running: true })).is_empty());
        // It still watches the dial: it looks again 15 s after the last down.
        assert_eq!(app.handle(Event::Tick { now: B + 20, desktop_running: true }), [Effect::SpawnWatch]);
    }

    #[test]
    fn only_a_watch_the_app_stopped_ends_for_good() {
        let mut app = found();
        app.handle(Event::WatchExit(Some(0)));
        assert_eq!(app.handle(tick(B + 5)), [Effect::SpawnWatch, Effect::CheckUpdate]);

        let mut app = found();
        app.handle(Event::Menu(MenuAction::Quit));
        app.handle(Event::WatchExit(Some(0)));
        assert!(!has(&app.handle(tick(B + 5)), &Effect::SpawnWatch));
    }

    #[test]
    fn a_cli_that_comes_back_is_found_on_a_tick() {
        let mut app = removed();
        assert_eq!(app.handle(tick(B + 5)), [Effect::FindCli, Effect::CheckUpdate]);
        let effects = app.handle(Event::Cli(true));
        for effect in [Effect::SpawnWatch, Effect::ReadAuth, Effect::ReadVersion] {
            assert!(has(&effects, &effect), "{effect:?}");
        }
        assert_eq!(rows(&effects), ["Starting Harness", "Start at login", "Export logs", "About", "Quit"]);

        // An install under way is not looked past.
        assert!(!has(&fresh().handle(tick(B + 5)), &Effect::FindCli));
    }

    #[test]
    fn a_second_click_runs_nothing_twice() {
        let mut app = on_sign_in();
        let mut effects = app.handle(Event::Act(Action::SignIn));
        effects.extend(app.handle(Event::Act(Action::SignIn)));
        effects.extend(app.handle(Event::Menu(MenuAction::SignIn)));
        effects.extend(app.handle(Event::Menu(MenuAction::SignIn)));
        assert_eq!(count(&effects, &Effect::RunLogin), 1);
        assert_eq!(app.view(), shown(Screen::SignIn, Phase::Working, &[]));

        let mut app = removed();
        let mut effects = app.handle(Event::Menu(MenuAction::Install));
        effects.extend(app.handle(Event::Menu(MenuAction::Install)));
        assert_eq!(count(&effects, &Effect::RunInstall), 1);

        // A button the window does not show does nothing.
        assert!(found().handle(Event::Act(Action::SignIn)).is_empty());
    }

    #[test]
    fn closing_the_window_on_an_offer_is_later() {
        let mut app = on_sign_in();
        let effects = app.handle(Event::WindowClosed);
        assert!(has(&effects, &Effect::Save(Saved { asked_sign_in: true, ..SEEN })));
        assert_eq!(shows(&effects), [None]);
    }

    #[test]
    fn closing_the_window_never_stops_what_runs() {
        let mut app = on_sign_in();
        app.handle(Event::Act(Action::SignIn));
        app.handle(login(LoginEvent::AuthorizeUrl("https://id.example/a".into())));
        let effects = app.handle(Event::WindowClosed);
        assert!(!has(&effects, &Effect::CancelLogin));
        assert!(has(&effects, &Effect::Save(Saved { asked_sign_in: true, ..SEEN })));
        assert_eq!(shows(&effects), [None]);
        let effects = app.handle(login(LoginEvent::Done(Ok(()))));
        assert!(rows(&effects).contains(&"Signed in".to_string()));
        assert!(shows(&effects).is_empty());

        // Decision 1: a failed install whose window was closed is offered from the menu.
        let mut app = fresh();
        assert_eq!(app.handle(Event::WindowClosed), [Effect::Show(None)]);
        let effects = app.handle(Event::InstallDone(Err(vec!["x".into()])));
        assert_eq!(rows(&effects), ["Setting up Harness", "Install", "Start at login", "About", "Quit"]);
        assert!(shows(&effects).is_empty());
    }

    #[test]
    fn about_shows_the_versions_it_knows() {
        let about = |app: &mut App| app.handle(Event::Menu(MenuAction::About));
        let mut app = found();
        assert_eq!(about(&mut app), [Effect::ShowAbout(None)]);
        assert_eq!(
            app.handle(Event::CliVersion(Some("0.6.58".into()))),
            [Effect::AboutCredits(Some("Harness 0.6.58".into()))]
        );
        assert_eq!(about(&mut app), [Effect::ShowAbout(Some("Harness 0.6.58".into()))]);
        app.handle(notifying(NotifyMode::Full));
        assert_eq!(about(&mut app), [Effect::ShowAbout(Some("Device 0.0.95 · Harness 0.6.58".into()))]);
        // A read that failed keeps the last answer.
        app.handle(Event::CliVersion(None));
        assert_eq!(about(&mut app), [Effect::ShowAbout(Some("Device 0.0.95 · Harness 0.6.58".into()))]);

        // A CLI that went away takes its version with it, and its read that answers late is not heard.
        let mut app = found();
        app.handle(Event::CliVersion(Some("0.6.58".into())));
        app.handle(Event::Cli(false));
        app.handle(Event::CliVersion(Some("0.6.58".into())));
        assert_eq!(about(&mut app), [Effect::ShowAbout(None)]);
    }

    /// Off macOS, About is drawn into the menu with its credits, so the binary hears them before the menu they go in.
    #[test]
    fn the_about_credits_are_told_when_they_change_and_only_then() {
        let credits = |effects: &[Effect]| -> Vec<Option<String>> {
            effects
                .iter()
                .filter_map(|effect| match effect {
                    Effect::AboutCredits(credits) => Some(credits.clone()),
                    _ => None,
                })
                .collect()
        };
        let credits_before_menu = |effects: &[Effect]| {
            let credits = effects.iter().position(|effect| matches!(effect, Effect::AboutCredits(_)));
            let menu = effects.iter().position(|effect| matches!(effect, Effect::Menu(_)));
            assert!(credits < menu, "{effects:?}");
        };
        let mut app = found();
        app.handle(Event::CliVersion(Some("0.6.58".into())));
        let effects = app.handle(notifying(NotifyMode::Full));
        assert_eq!(credits(&effects), [Some("Device 0.0.95 · Harness 0.6.58".to_string())]);
        credits_before_menu(&effects);

        assert!(credits(&app.handle(notifying(NotifyMode::Full))).is_empty());

        let mut app = found();
        app.handle(Event::CliVersion(Some("0.6.58".into())));
        let effects = app.handle(Event::Cli(false));
        assert_eq!(credits(&effects), [None]);
        credits_before_menu(&effects);
    }

    #[test]
    fn open_and_quit() {
        let mut app = found();
        assert_eq!(app.handle(Event::Menu(MenuAction::OpenHarness)), [Effect::OpenDesktop]);
        assert_eq!(app.handle(Event::Menu(MenuAction::Quit)), [Effect::StopWatch, Effect::Quit]);
    }

    #[test]
    fn the_first_tick_checks_and_then_every_minute() {
        let mut app = found();
        assert!(has(&app.handle(tick(B + 5)), &Effect::CheckUpdate));
        app.handle(Event::UpdateChecked(None));
        for now in [B + 10, B + M1] {
            assert!(!has(&app.handle(tick(now)), &Effect::CheckUpdate), "{now}");
        }
        assert!(has(&app.handle(tick(B + 5 + M1)), &Effect::CheckUpdate));
        app.handle(Event::UpdateChecked(None));
        // A clock set back checks too: abs_diff.
        assert!(has(&app.handle(tick(B + 5)), &Effect::CheckUpdate));
    }

    #[test]
    fn no_second_check_starts_while_one_runs() {
        let mut app = found();
        assert!(has(&app.handle(tick(B + 5)), &Effect::CheckUpdate));
        // A Mac asleep through the check, or a clock that jumps: a minute on, it has not answered.
        assert!(!has(&app.handle(tick(B + 5 + M1)), &Effect::CheckUpdate));
        app.handle(Event::UpdateChecked(None));
        assert!(has(&app.handle(tick(B + 10 + M1)), &Effect::CheckUpdate));
    }

    #[test]
    fn no_check_starts_while_the_cli_installs_or_a_sign_in_runs() {
        let mut app = fresh();
        assert!(!has(&app.handle(tick(B + 5)), &Effect::CheckUpdate));
        app.handle(Event::InstallDone(Ok(())));
        assert!(has(&app.handle(tick(B + 10)), &Effect::CheckUpdate));

        let mut app = on_sign_in();
        app.handle(Event::Act(Action::SignIn));
        assert!(!has(&app.handle(tick(B + 5)), &Effect::CheckUpdate));
        app.handle(login(LoginEvent::Done(Ok(()))));
        assert!(has(&app.handle(tick(B + 10)), &Effect::CheckUpdate));
    }

    #[test]
    fn a_found_update_downloads_then_installs_then_relaunches() {
        let mut app = found();
        app.handle(tick(B + 5));
        let effects = app.handle(Event::UpdateChecked(Some("0.1.3".into())));
        assert!(has(&effects, &Effect::DownloadUpdate));
        assert!(!has(&effects, &Effect::InstallUpdate));
        assert_eq!(logs(&effects), ["update: found 0.1.3"]);
        let menu = menu_of(&effects);
        let row = MenuItem::Text(UPDATING_APP.into());
        let at = menu.iter().position(|item| *item == row).expect("the row");
        assert_eq!(menu[at + 1..at + 3], [login_off(), MenuItem::Separator]);
        assert_eq!(app.handle(Event::UpdateDownloaded), [Effect::InstallUpdate]);
        assert!(!has(&app.handle(tick(B + 5 + M1)), &Effect::CheckUpdate));

        let effects = app.handle(Event::UpdateInstalled);
        assert_eq!(logs(&effects), ["update: installed 0.1.3"]);
        assert!(!rows(&effects).contains(&UPDATING_APP.to_string()));
        assert!(!has(&effects, &Effect::Relaunch));
        assert_eq!(app.handle(tick(B + 10 + M1)), [Effect::StopWatch, Effect::Relaunch]);
    }

    #[test]
    fn a_sign_in_delays_the_relaunch_not_the_download() {
        let mut app = on_sign_in();
        app.handle(tick(B + 5));
        app.handle(Event::Act(Action::SignIn));
        assert!(has(&app.handle(Event::UpdateChecked(Some("0.1.3".into()))), &Effect::DownloadUpdate));
        assert_eq!(app.handle(Event::UpdateDownloaded), [Effect::InstallUpdate]);
        app.handle(Event::UpdateInstalled);
        assert!(!has(&app.handle(tick(B + 10)), &Effect::Relaunch));
        // Signed in: nothing holds the relaunch any more.
        app.handle(login(LoginEvent::Done(Ok(()))));
        assert!(app.handle(tick(B + 15)).ends_with(&[Effect::StopWatch, Effect::Relaunch]));
    }

    // Chief models holds what the person typed, or an ask under way: the relaunch waits for it to be empty or closed.
    #[test]
    fn chief_models_holding_what_is_typed_delays_the_relaunch() {
        let mut app = found();
        answer(&mut app, true);
        app.handle(Event::Menu(MenuAction::ChiefModels));
        app.handle(Event::ChiefHeld(true));
        app.handle(Event::UpdateInstalled);
        assert!(!has(&app.handle(tick(B + 10)), &Effect::Relaunch));
        app.handle(Event::ChiefHeld(false));
        assert!(app.handle(tick(B + 15)).ends_with(&[Effect::StopWatch, Effect::Relaunch]));

        let mut app = found();
        answer(&mut app, true);
        app.handle(Event::Menu(MenuAction::ChiefModels));
        app.handle(Event::ChiefHeld(true));
        app.handle(Event::UpdateInstalled);
        assert!(!has(&app.handle(tick(B + 10)), &Effect::Relaunch));
        // Closing empties the page.
        app.handle(Event::WindowClosed);
        assert!(app.handle(tick(B + 15)).ends_with(&[Effect::StopWatch, Effect::Relaunch]));
        // Shown again, it holds nothing until it says so.
        app.handle(Event::Menu(MenuAction::ChiefModels));
        assert!(!app.relaunch_waits());
    }

    /// The first check finds 0.1.3, downloads it and installs it.
    fn installed(app: &mut App) {
        assert!(has(&app.handle(tick(B + 5)), &Effect::CheckUpdate));
        assert!(has(&app.handle(Event::UpdateChecked(Some("0.1.3".into()))), &Effect::DownloadUpdate));
        assert_eq!(app.handle(Event::UpdateDownloaded), [Effect::InstallUpdate]);
        app.handle(Event::UpdateInstalled);
    }

    #[test]
    fn a_start_of_the_daemon_delays_the_relaunch() {
        let mut app = found();
        app.handle(Event::WatchExit(Some(3)));
        assert!(has(&app.handle(tick(B + 5)), &Effect::CheckUpdate));
        app.handle(Event::WatchExit(Some(3)));
        assert!(has(&app.handle(tick(B + 10)), &Effect::RunStart));
        app.handle(Event::UpdateChecked(Some("0.1.3".into())));
        app.handle(Event::UpdateDownloaded);
        app.handle(Event::UpdateInstalled);
        assert!(!has(&app.handle(tick(B + 15)), &Effect::Relaunch));
        app.handle(Event::StartDone { ok: true });
        assert!(app.handle(tick(B + 20)).ends_with(&[Effect::StopWatch, Effect::Relaunch]));
    }

    /// The app the relaunch starts, from what this one saved.
    fn relaunched(app: &App) -> App {
        App::new(app.state.saved, true, false, B, false).0
    }

    #[test]
    fn an_open_window_does_not_delay_the_relaunch() {
        // Sign in left open, as at a first launch: never answered, it was never saved as asked, and the new process
        // offers it again.
        let mut app = on_sign_in();
        installed(&mut app);
        assert_eq!(app.handle(tick(B + 10)), [Effect::StopWatch, Effect::Relaunch]);
        assert_eq!(shows(&answer(&mut relaunched(&app), false)), [shown(Screen::SignIn, Phase::Offer, &[])]);
    }

    #[test]
    fn sign_in_opened_from_the_menu_and_open_at_the_relaunch_is_offered_again_by_the_new_process() {
        // Later at the first launch, then Sign in from the menu, left open.
        let later = Saved { asked_sign_in: true, ..SEEN };
        let mut app = App::new(later, true, false, B, false).0;
        answer(&mut app, false);
        app.handle(Event::Menu(MenuAction::SignIn));
        installed(&mut app);
        assert_eq!(app.handle(tick(B + 10)), [Effect::Save(SEEN), Effect::StopWatch, Effect::Relaunch]);
        assert_eq!(shows(&answer(&mut relaunched(&app), false)), [shown(Screen::SignIn, Phase::Offer, &[])]);

        // Where installing ends the app, the install ends it too.
        let mut app = App::new(later, true, false, B, true).0;
        answer(&mut app, false);
        app.handle(Event::Menu(MenuAction::SignIn));
        assert!(has(&app.handle(tick(B + 5)), &Effect::CheckUpdate));
        held(&mut app);
        let effects = app.handle(tick(B + 10));
        assert_eq!(effects[0], Effect::Save(SEEN), "{effects:?}");
        starts_the_held_install(&effects[1..]);

        // Signed in elsewhere, as with `harness login`, while it shows: the Later stays saved.
        let mut app = App::new(later, true, false, B, false).0;
        answer(&mut app, false);
        app.handle(Event::Menu(MenuAction::SignIn));
        app.handle(Event::Auth(Some(true)));
        installed(&mut app);
        assert_eq!(app.handle(tick(B + 10)), [Effect::StopWatch, Effect::Relaunch]);
    }

    #[test]
    fn an_install_waiting_to_relaunch_checks_no_more() {
        let mut app = found();
        app.handle(Event::WatchExit(Some(3)));
        assert!(has(&app.handle(tick(B + 5)), &Effect::CheckUpdate));
        app.handle(Event::WatchExit(Some(3)));
        assert!(has(&app.handle(tick(B + 10)), &Effect::RunStart));
        app.handle(Event::UpdateChecked(Some("0.1.3".into())));
        app.handle(Event::UpdateDownloaded);
        app.handle(Event::UpdateInstalled);
        // A daemon start holds the relaunch past a minute: this process is still the old version, and a check would
        // find the installed one again and install it a second time.
        assert!(!has(&app.handle(tick(B + 5 + M1)), &Effect::CheckUpdate));
        app.handle(Event::StartDone { ok: true });
        assert!(app.handle(tick(B + 10 + M1)).ends_with(&[Effect::StopWatch, Effect::Relaunch]));
    }

    /// The check finds 0.1.3 and its download answers, where installing ends the app: no row and no install yet.
    fn held(app: &mut App) {
        assert!(has(&app.handle(Event::UpdateChecked(Some("0.1.3".into()))), &Effect::DownloadUpdate));
        assert!(!rows_now(app).contains(&UPDATING_APP.to_string()));
        assert!(app.handle(Event::UpdateDownloaded).is_empty());
    }

    /// The tick a held install starts on: the row is drawn and the line said before the install, which ends the app;
    /// the watch is not stopped and nothing relaunches.
    fn starts_the_held_install(effects: &[Effect]) {
        assert_eq!(effects.len(), 4, "{effects:?}");
        assert!(rows(&effects[..1]).contains(&UPDATING_APP.to_string()), "{effects:?}");
        assert_eq!(effects[2..], [Effect::Log("update: installing 0.1.3".into()), Effect::InstallUpdate]);
    }

    #[test]
    fn where_the_install_exits_the_app_it_waits_for_what_a_relaunch_waits_for() {
        // The window open does not hold it: the new process shows it again.
        let mut app = on_sign_in_where(true);
        assert!(has(&app.handle(tick(B + 5)), &Effect::CheckUpdate));
        held(&mut app);
        starts_the_held_install(&app.handle(tick(B + 10)));

        // A sign-in running, its window closed.
        let mut app = on_sign_in_where(true);
        assert!(has(&app.handle(tick(B + 5)), &Effect::CheckUpdate));
        app.handle(Event::Act(Action::SignIn));
        app.handle(Event::WindowClosed);
        held(&mut app);
        assert!(!has(&app.handle(tick(B + 10)), &Effect::InstallUpdate));
        app.handle(login(LoginEvent::Done(Ok(()))));
        starts_the_held_install(&app.handle(tick(B + 15)));

        // A start of the daemon running.
        let mut app = found_where(true);
        app.handle(Event::WatchExit(Some(3)));
        assert!(has(&app.handle(tick(B + 5)), &Effect::CheckUpdate));
        app.handle(Event::WatchExit(Some(3)));
        assert!(has(&app.handle(tick(B + 10)), &Effect::RunStart));
        held(&mut app);
        assert!(!has(&app.handle(tick(B + 15)), &Effect::InstallUpdate));
        app.handle(Event::StartDone { ok: true });
        starts_the_held_install(&app.handle(tick(B + 20)));

        // The CLI installing, from the menu after it was removed, its window closed.
        let mut app = App::new(SEEN, false, false, B, true).0;
        assert!(has(&app.handle(tick(B + 5)), &Effect::CheckUpdate));
        app.handle(Event::Menu(MenuAction::Install));
        app.handle(Event::WindowClosed);
        held(&mut app);
        assert!(!has(&app.handle(tick(B + 10)), &Effect::InstallUpdate));
        app.handle(Event::InstallDone(Err(Vec::new())));
        starts_the_held_install(&app.handle(tick(B + 15)));
    }

    #[test]
    fn a_held_install_starts_no_second_check() {
        let mut app = found_where(true);
        app.handle(Event::WatchExit(Some(3)));
        assert!(has(&app.handle(tick(B + 5)), &Effect::CheckUpdate));
        app.handle(Event::WatchExit(Some(3)));
        assert!(has(&app.handle(tick(B + 10)), &Effect::RunStart));
        held(&mut app);
        // A daemon start holds it past a minute: the download waits to be installed, and a check would fetch it again.
        assert!(!has(&app.handle(tick(B + 5 + M1)), &Effect::CheckUpdate));
        app.handle(Event::StartDone { ok: true });
        starts_the_held_install(&app.handle(tick(B + 10 + M1)));
    }

    #[test]
    fn an_install_that_fails_where_it_exits_the_app_is_tried_again_after_the_wait() {
        let mut app = found_where(true);
        app.handle(tick(B + 5));
        held(&mut app);
        starts_the_held_install(&app.handle(tick(B + 10)));
        let effects = app.handle(Event::UpdateFailed(UpdateFailure::Install));
        assert_eq!(logs(&effects), ["update: failed install"]);
        assert!(!rows(&effects).contains(&UPDATING_APP.to_string()));
        // Still checked every minute; the same version waits two checks before it is fetched again, as on a Mac.
        assert!(has(&app.handle(tick(B + 10 + M1)), &Effect::CheckUpdate));
        assert!(app.handle(Event::UpdateChecked(Some("0.1.3".into()))).is_empty());
        assert!(has(&app.handle(tick(B + 10 + 2 * M1)), &Effect::CheckUpdate));
        assert!(has(&app.handle(Event::UpdateChecked(Some("0.1.3".into()))), &Effect::DownloadUpdate));
    }

    #[test]
    fn a_blocked_or_failed_download_reads_as_before() {
        for install_exits_app in [false, true] {
            // Not writable: nothing was downloaded, and the menu offers the page.
            let mut app = found_where(install_exits_app);
            app.handle(tick(B + 5));
            assert!(has(&app.handle(Event::UpdateChecked(Some("0.1.3".into()))), &Effect::DownloadUpdate));
            let effects = app.handle(Event::UpdateFailed(UpdateFailure::NotWritable));
            assert_eq!(logs(&effects), ["update: skipped not-writable"], "{install_exits_app}");
            assert!(rows(&effects).contains(&"Update 0.1.3…".to_string()), "{install_exits_app}");

            // A download or its signature failed: one line, no row, and the version waits.
            for (kind, word) in [(UpdateFailure::Download, "download"), (UpdateFailure::Signature, "signature")] {
                let mut app = found_where(install_exits_app);
                app.handle(tick(B + 5));
                app.handle(Event::UpdateChecked(Some("0.1.3".into())));
                let effects = app.handle(Event::UpdateFailed(kind));
                assert_eq!(logs(&effects), [format!("update: failed {word}")], "{install_exits_app}");
                assert!(!rows_now(&app).contains(&UPDATING_APP.to_string()), "{install_exits_app} {kind:?}");
                assert!(has(&app.handle(tick(B + 5 + M1)), &Effect::CheckUpdate), "{install_exits_app} {kind:?}");
                assert!(app.handle(Event::UpdateChecked(Some("0.1.3".into()))).is_empty(), "{install_exits_app}");
            }
        }
    }

    #[test]
    fn a_failure_is_one_line_and_the_next_check_tries_again() {
        let kinds = [
            (UpdateFailure::Check, "check"),
            (UpdateFailure::Download, "download"),
            (UpdateFailure::Signature, "signature"),
            (UpdateFailure::Install, "install"),
        ];
        for (kind, word) in kinds {
            // Kept from the start, so the last menu in it is the one shown.
            let (mut app, mut sent) = App::new(SEEN, true, false, B, false);
            sent.extend(app.handle(tick(B + 5)));
            // A check fails on its own; the others fail installing what it found.
            if kind != UpdateFailure::Check {
                sent.extend(app.handle(Event::UpdateChecked(Some("0.1.3".into()))));
            }
            // Only an install fails after its download answered.
            if kind == UpdateFailure::Install {
                sent.extend(app.handle(Event::UpdateDownloaded));
            }
            let effects = app.handle(Event::UpdateFailed(kind));
            assert_eq!(logs(&effects), [format!("update: failed {word}")]);
            assert!(!has(&effects, &Effect::InstallUpdate) && !has(&effects, &Effect::Relaunch), "{kind:?}");
            sent.extend(effects);
            assert!(!rows(&sent).contains(&UPDATING_APP.to_string()), "{kind:?}");
            let effects = app.handle(tick(B + 10));
            assert!(!has(&effects, &Effect::CheckUpdate) && !has(&effects, &Effect::Relaunch), "{kind:?}");
            assert!(has(&app.handle(tick(B + 5 + M1)), &Effect::CheckUpdate), "{kind:?}");
        }
    }

    #[test]
    fn a_version_whose_install_failed_waits_longer_each_time() {
        const H1: u64 = 3_600;
        // Checked every minute, a release whose signature fails was downloaded whole every minute, forever.
        for kind in [UpdateFailure::Download, UpdateFailure::Signature, UpdateFailure::Install] {
            let mut app = found();
            let mut at = B + 5;
            for wait in [2 * M1, 4 * M1, 8 * M1, 16 * M1, 32 * M1, H1, H1] {
                assert!(has(&app.handle(tick(at)), &Effect::CheckUpdate), "{kind:?} {wait}");
                assert!(has(&app.handle(Event::UpdateChecked(Some("0.1.3".into()))), &Effect::DownloadUpdate));
                if kind == UpdateFailure::Install {
                    assert_eq!(app.handle(Event::UpdateDownloaded), [Effect::InstallUpdate]);
                }
                app.handle(Event::UpdateFailed(kind));
                // Still checked every minute; the same version is neither fetched nor said, and the menu stays.
                assert!(has(&app.handle(tick(at + wait - M1)), &Effect::CheckUpdate), "{kind:?} {wait}");
                assert!(app.handle(Event::UpdateChecked(Some("0.1.3".into()))).is_empty(), "{kind:?} {wait}");
                at += wait;
            }
            // A newer version is tried at once.
            app.handle(tick(at));
            app.handle(Event::UpdateChecked(Some("0.1.3".into())));
            app.handle(Event::UpdateFailed(kind));
            app.handle(tick(at + M1));
            let effects = app.handle(Event::UpdateChecked(Some("0.1.4".into())));
            assert!(has(&effects, &Effect::DownloadUpdate), "{kind:?}");
            assert_eq!(logs(&effects), ["update: found 0.1.4"]);
        }
    }

    /// The app's own version in the launch tests: older than the 0.1.3 they offer.
    const OWN: &str = "0.1.2";

    /// The app started with these arguments after its own path, as version OWN.
    fn launched_with(app: &mut App, args: &[&str]) -> Vec<Effect> {
        let args: Vec<OsString> = args.iter().map(OsString::from).collect();
        app.launched(&args, OWN)
    }

    #[test]
    fn the_installers_held_argument_is_read_strictly() {
        assert_eq!(held_argument("--update-held=0.1.3,1"), Some(("0.1.3".into(), 1)));
        assert_eq!(held_argument("--update-held=10.200.30000,99"), Some(("10.200.30000".into(), 99)));
        for arg in [
            "",
            "--update-held=",
            "--update-held=0.1.3",
            "--update-held=0.1.3,",
            "--update-held=,1",
            // Tries from 1 to 99, written plain.
            "--update-held=0.1.3,0",
            "--update-held=0.1.3,100",
            "--update-held=0.1.3,-1",
            "--update-held=0.1.3,+1",
            "--update-held=0.1.3,01",
            "--update-held=0.1.3,1a",
            // A version as the manifest's: X.Y.Z, digits only.
            "--update-held=0.1,1",
            "--update-held=0.1.3.4,1",
            "--update-held=v0.1.3,1",
            "--update-held=0.1.3-rc,1",
            "--update-held=0..3,1",
            "--update-held=0.1.123456,1",
            // Its shape.
            "--update-held=0.1.3,1,2",
            "--update-held=0.1.3, 1",
            "--update-held=0.1.3,1 ",
            "--update-held=0.1.3;1",
            "--update-held 0.1.3,1",
            "--Update-Held=0.1.3,1",
            "update-held=0.1.3,1",
            "-psn_0_12345",
        ] {
            assert_eq!(held_argument(arg), None, "{arg:?}");
        }
    }

    #[test]
    fn a_launch_by_an_installer_that_found_the_app_held_waits_as_a_failed_install() {
        // Try 1: two checks pass before the same version is fetched again.
        let mut app = found_where(true);
        let effects = launched_with(&mut app, &["--update-held=0.1.3,1"]);
        assert_eq!(logs(&effects), ["update: held 0.1.3 (try 1), retry after 120 s"]);
        for now in [B + 5, B + 5 + M1] {
            assert!(has(&app.handle(tick(now)), &Effect::CheckUpdate), "{now}");
            assert!(app.handle(Event::UpdateChecked(Some("0.1.3".into()))).is_empty(), "{now}");
        }
        assert!(has(&app.handle(tick(B + 5 + 2 * M1)), &Effect::CheckUpdate));
        let effects = app.handle(Event::UpdateChecked(Some("0.1.3".into())));
        assert!(has(&effects, &Effect::DownloadUpdate));
        assert_eq!(logs(&effects), ["update: found 0.1.3"]);
        assert!(app.handle(Event::UpdateDownloaded).is_empty());
        starts_the_held_install(&app.handle(tick(B + 10 + 2 * M1)));

        // Try 2: four checks.
        let mut app = found_where(true);
        let effects = launched_with(&mut app, &["--update-held=0.1.3,2"]);
        assert_eq!(logs(&effects), ["update: held 0.1.3 (try 2), retry after 240 s"]);
        for now in [B + 5, B + 5 + M1, B + 5 + 2 * M1, B + 5 + 3 * M1] {
            assert!(has(&app.handle(tick(now)), &Effect::CheckUpdate), "{now}");
            assert!(app.handle(Event::UpdateChecked(Some("0.1.3".into()))).is_empty(), "{now}");
        }
        assert!(has(&app.handle(tick(B + 5 + 4 * M1)), &Effect::CheckUpdate));
        assert!(has(&app.handle(Event::UpdateChecked(Some("0.1.3".into()))), &Effect::DownloadUpdate));

        // Up to an hour, as the app's own failures.
        let mut app = found_where(true);
        let effects = launched_with(&mut app, &["--update-held=0.1.3,99"]);
        assert_eq!(logs(&effects), ["update: held 0.1.3 (try 99), retry after 3600 s"]);

        // A newer version is tried at once.
        let mut app = found_where(true);
        launched_with(&mut app, &["--update-held=0.1.3,5"]);
        assert!(has(&app.handle(tick(B + 5)), &Effect::CheckUpdate));
        let effects = app.handle(Event::UpdateChecked(Some("0.1.4".into())));
        assert!(has(&effects, &Effect::DownloadUpdate));
        assert_eq!(logs(&effects), ["update: found 0.1.4"]);
    }

    #[test]
    fn a_held_version_no_newer_than_the_app_is_dropped_unsaid() {
        // The installer that installed 0.1.3 passes its argument on to 0.1.3, and the updater to every later relaunch.
        for own in ["0.1.3", "0.1.4", "0.2.0"] {
            let mut app = found_where(true);
            let args = [OsString::from("--update-held=0.1.3,4")];
            assert!(app.launched(&args, own).is_empty(), "{own}");
            assert!(app.failed.is_none(), "{own}");
            // A newer version is tried at once.
            assert!(has(&app.handle(tick(B + 5)), &Effect::CheckUpdate), "{own}");
            assert!(has(&app.handle(Event::UpdateChecked(Some("0.2.1".into()))), &Effect::DownloadUpdate), "{own}");
        }
    }

    #[test]
    fn any_other_launch_argument_is_ignored_and_said_once_without_its_text() {
        let other: [&[&str]; 4] = [
            &["--flag"],
            &["--update-held=0.1.3,0"],
            &["--update-held=0.1.3,1", "--update-held=0.1.3,1"],
            &[r"C:\Users\a@b.c\x", "--y"],
        ];
        for args in other {
            let mut app = found_where(true);
            assert_eq!(logs(&launched_with(&mut app, args)), ["update: ignored launch argument"], "{args:?}");
            assert!(has(&app.handle(tick(B + 5)), &Effect::CheckUpdate), "{args:?}");
            assert!(has(&app.handle(Event::UpdateChecked(Some("0.1.3".into()))), &Effect::DownloadUpdate), "{args:?}");
        }
        // No argument, as every launch but the installer's: nothing is said.
        assert!(launched_with(&mut found_where(true), &[]).is_empty());
    }

    #[test]
    fn a_check_that_fails_never_makes_a_version_wait_longer() {
        // The check downloaded nothing: only a failed download, signature or install counts against a version.
        let mut app = found();
        app.handle(tick(B + 5));
        app.handle(Event::UpdateChecked(Some("0.1.3".into())));
        app.handle(Event::UpdateFailed(UpdateFailure::Download));
        assert!(has(&app.handle(tick(B + 5 + M1)), &Effect::CheckUpdate));
        app.handle(Event::UpdateFailed(UpdateFailure::Check));
        // Two minutes after its one failed download, it is tried again.
        assert!(has(&app.handle(tick(B + 5 + 2 * M1)), &Effect::CheckUpdate));
        assert!(has(&app.handle(Event::UpdateChecked(Some("0.1.3".into()))), &Effect::DownloadUpdate));
    }

    #[test]
    fn a_bundle_that_cannot_be_replaced_offers_the_page_and_says_so_once() {
        let mut app = found();
        app.handle(tick(B + 5));
        app.handle(Event::UpdateChecked(Some("0.1.3".into())));
        let effects = app.handle(Event::UpdateFailed(UpdateFailure::NotWritable));
        assert_eq!(logs(&effects), ["update: skipped not-writable"]);
        let menu = menu_of(&effects);
        let row = MenuItem::Action(MenuAction::Update, "Update 0.1.3…".into());
        let at = menu.iter().position(|item| *item == row).expect("the row");
        assert_eq!(menu[at + 1..at + 3], [login_off(), MenuItem::Separator]);
        // The fixed page, with nothing of the manifest in it.
        assert_eq!(
            app.handle(Event::Menu(MenuAction::Update)),
            [Effect::OpenUrl("https://harness.autonomous.ai/device".into())]
        );

        // A minute on, the same version: tried again, the row stays, and no line is said twice, found or skipped.
        assert!(has(&app.handle(tick(B + 5 + M1)), &Effect::CheckUpdate));
        let effects = app.handle(Event::UpdateChecked(Some("0.1.3".into())));
        assert!(has(&effects, &Effect::DownloadUpdate));
        assert!(logs(&effects).is_empty());
        assert!(!effects.iter().any(|effect| matches!(effect, Effect::Menu(_))));
        assert!(logs(&app.handle(Event::UpdateFailed(UpdateFailure::NotWritable))).is_empty());

        // A newer version changes the row, and is said once more.
        app.handle(tick(B + 5 + 2 * M1));
        app.handle(Event::UpdateChecked(Some("0.1.4".into())));
        let effects = app.handle(Event::UpdateFailed(UpdateFailure::NotWritable));
        assert_eq!(logs(&effects), ["update: skipped not-writable"]);
        assert!(rows(&effects).contains(&"Update 0.1.4…".to_string()));
    }

    #[test]
    fn nothing_newer_changes_nothing() {
        let mut app = found();
        app.handle(tick(B + 5));
        assert!(app.handle(Event::UpdateChecked(None)).is_empty());

        // Nothing newer than the version a row offers: the row goes.
        app.handle(tick(B + 5 + M1));
        app.handle(Event::UpdateChecked(Some("0.1.3".into())));
        app.handle(Event::UpdateFailed(UpdateFailure::NotWritable));
        app.handle(tick(B + 5 + 2 * M1));
        assert!(!rows(&app.handle(Event::UpdateChecked(None))).contains(&"Update 0.1.3…".to_string()));
    }

    const SAVED_LINE: &str = "Saved to ~/Desktop/harness-logs-20261118-1030.zip";

    fn exported() -> Exported {
        Exported {
            zip: PathBuf::from("/Users/p/Desktop/harness-logs-20261118-1030.zip"),
            shown: "~/Desktop/harness-logs-20261118-1030.zip".into(),
        }
    }

    /// The labels of the menu the app last sent, whether or not this event sent one.
    fn rows_now(app: &App) -> Vec<String> {
        rows(&[Effect::Menu(app.menu.clone())])
    }

    #[test]
    fn a_click_exports_and_the_row_waits() {
        let mut app = found();
        let effects = app.handle(Event::Menu(MenuAction::ExportLogs));
        assert_eq!(count(&effects, &Effect::ExportLogs), 1);
        assert!(menu_of(&effects).contains(&MenuItem::Text("Exporting logs…".into())));
        assert!(app.handle(Event::Menu(MenuAction::ExportLogs)).is_empty());
    }

    #[test]
    fn a_saved_export_is_revealed_and_named() {
        let mut app = found();
        app.handle(Event::Menu(MenuAction::ExportLogs));
        let effects = app.handle(Event::LogsExported(Ok(exported())));
        assert!(has(&effects, &Effect::Reveal(exported().zip)));
        assert_eq!(logs(&effects), ["logs: exported"]);
        assert_eq!(rows(&effects), ["Starting Harness", "Start at login", "Export logs", SAVED_LINE, "About", "Quit"]);
        // The menu's own log line says Saved: the zip may be outside the home, and named whole.
        for effect in &effects {
            if let Effect::Log(line) = effect {
                assert!(!line.contains("harness-logs-"), "{line}");
            }
        }
    }

    #[test]
    fn a_failed_export_says_why() {
        let failures = [
            (ExportFailure::TimedOut, "timed out"),
            (ExportFailure::NoAnswer, "Harness did not answer"),
            (ExportFailure::NoFile, "no file"),
        ];
        for (failure, reason) in failures {
            let mut app = found();
            app.handle(Event::Menu(MenuAction::ExportLogs));
            let effects = app.handle(Event::LogsExported(Err(failure)));
            assert_eq!(
                rows(&effects),
                [
                    "Starting Harness",
                    "Start at login",
                    "Export logs",
                    &format!("Export failed: {reason}"),
                    "About",
                    "Quit"
                ],
                "{failure:?}"
            );
            assert_eq!(logs(&effects), [format!("logs: export failed: {reason}")]);
            assert!(!effects.iter().any(|effect| matches!(effect, Effect::Reveal(_))), "{failure:?}");
        }
    }

    #[test]
    fn the_line_stays_until_the_next_export() {
        let mut app = found();
        app.handle(Event::Menu(MenuAction::ExportLogs));
        app.handle(Event::LogsExported(Ok(exported())));
        app.handle(tick(B + 5));
        app.handle(Event::MenuOpened { now: B + 10, desktop_installed: false });
        assert_eq!(rows_now(&app), ["Starting Harness", "Start at login", "Export logs", SAVED_LINE, "About", "Quit"]);

        // A CLI that goes away takes the row, not the line.
        app.handle(Event::Cli(false));
        assert_eq!(rows_now(&app), ["Harness removed", "Install", "Start at login", SAVED_LINE, "About", "Quit"]);

        app.handle(Event::Cli(true));
        assert_eq!(rows_now(&app), ["Starting Harness", "Start at login", "Export logs", SAVED_LINE, "About", "Quit"]);
        app.handle(Event::Menu(MenuAction::ExportLogs));
        assert_eq!(rows_now(&app), ["Starting Harness", "Start at login", "Exporting logs…", "About", "Quit"]);
    }

    #[test]
    fn without_a_cli_a_click_exports_nothing() {
        let mut app = removed();
        assert!(!has(&app.handle(Event::Menu(MenuAction::ExportLogs)), &Effect::ExportLogs));
        // An export the CLI started before it went still answers.
        let effects = app.handle(Event::LogsExported(Err(ExportFailure::NoAnswer)));
        assert_eq!(
            rows(&effects),
            ["Harness removed", "Install", "Start at login", "Export failed: Harness did not answer", "About", "Quit"]
        );
        assert_eq!(logs(&effects), ["logs: export failed: Harness did not answer"]);
    }

    #[test]
    fn chief_models_opens_from_the_menu_of_a_signed_in_account() {
        let mut app = found();
        assert!(rows(&answer(&mut app, true)).contains(&"Chief models…".to_string()));
        let chief = shown(Screen::ChiefModels, Phase::Offer, &[]);
        assert_eq!(shows(&app.handle(Event::Menu(MenuAction::ChiefModels))), [chief.clone()]);
        assert_eq!(app.view(), chief);
        // Its buttons are the window's own, through its own command: none of the other screens' does anything here.
        for action in [Action::Retry, Action::SignIn, Action::Later, Action::Cancel] {
            let effects = app.handle(Event::Act(action));
            assert!(shows(&effects).is_empty(), "{action:?}");
            assert!(!has(&effects, &Effect::RunLogin), "{action:?}");
        }
        // A second click brings it forward again, read afresh.
        assert_eq!(shows(&app.handle(Event::Menu(MenuAction::ChiefModels))), [chief]);
        // Closing it closes it, and saves nothing.
        let closed = app.handle(Event::WindowClosed);
        assert_eq!(shows(&closed), [None]);
        assert!(!closed.iter().any(|effect| matches!(effect, Effect::Save(_))));
    }

    #[test]
    fn chief_models_goes_with_the_cli() {
        let mut app = found();
        answer(&mut app, true);
        app.handle(Event::Menu(MenuAction::ChiefModels));
        let effects = app.handle(Event::Cli(false));
        assert_eq!(shows(&effects), [None]);
        assert!(!rows(&effects).contains(&"Chief models…".to_string()));
    }
}
