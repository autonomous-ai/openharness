//! `type`: what a person said to their device, typed into the console of one agent that runs in a terminal of
//! their own on Windows, as if at its keyboard. Made for any agent; the CLI says for which it is used.
//!
//! Its safety comes before any key: it types only into that very process (pid, start time and program), only
//! into an empty input box, and a message once. What it cannot tell, it does not type, and says why.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use sha2::{Digest, Sha256};

/// The most words taken, in bytes of UTF-8: a spoken message, not a file.
pub const MOST_BYTES: usize = 4_096;
/// So many typed messages are remembered, so that one that comes twice is typed once.
pub const KEPT: usize = 200;

/// Why nothing was typed: each is said to the person in words by the CLI.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Refused {
    /// The pid is no longer that very process: it ended, the pid was used again, or it is another program.
    Gone,
    /// Something stands in its input box already.
    Busy,
    /// Its screen could not be read, or no input box was found on it.
    Unread,
    /// Its console could not be reached.
    Console,
    /// This message was typed already.
    Again,
    /// Nothing is left of the words once control characters are out.
    Empty,
    /// The console refused the keys, or took fewer than were written: something may have gone, so the message
    /// counts as typed and is not typed again.
    Failed,
    /// The words went in, and then the box held more than them: the person typed at that very moment. No
    /// Enter took them.
    Mixed,
    /// A turn is under way: the agent works, and what is typed now would wait in its box.
    Working,
    /// Enter went, and then the screen did not show plainly that the agent took the words: they may have gone. The
    /// message is never typed again.
    Unconfirmed,
    /// The helper ran out of time before any key: nothing was typed, and the message may be typed again.
    Late,
    /// Our words stand whole in Muse's box and no Enter took them: the person may press Enter there. The message is
    /// never typed again.
    Left,
    /// Part of our words stands in Muse's box, or may: Enter there would send half a message. It is never typed again.
    Part,
    /// The words cannot be shown whole in the box, or typed within the time: nothing was typed.
    Long,
    /// The words begin with a sign the agent takes for a command or a list of its own (/ ! @ #): never typed as
    /// they stand.
    Command,
}

impl Refused {
    pub fn code(self) -> &'static str {
        match self {
            Refused::Gone => "gone",
            Refused::Busy => "busy",
            Refused::Unread => "unread",
            Refused::Console => "console",
            Refused::Again => "again",
            Refused::Empty => "empty",
            Refused::Failed => "failed",
            Refused::Mixed => "mixed",
            Refused::Command => "command",
            Refused::Working => "working",
            Refused::Unconfirmed => "unconfirmed",
            Refused::Late => "late",
            Refused::Left => "left",
            Refused::Part => "part",
            Refused::Long => "long",
        }
    }
}

/// The answer, one JSON line.
pub fn answer(result: Result<(), Refused>) -> String {
    match result {
        Ok(()) => r#"{"typed":true}"#.into(),
        Err(why) => format!(r#"{{"typed":false,"why":"{}"}}"#, why.code()),
    }
}

/// The words with nothing in them that a terminal takes for a key of its own: no escape sequence, no control
/// character (C0, DEL, C1), no character that turns the direction of text. A line break or tab is a space, as one
/// prompt is one line; spaces run together. Empty where nothing is left.
pub fn clean(words: &str) -> String {
    let mut out = String::with_capacity(words.len());
    let mut chars = words.chars().peekable();
    while let Some(c) = chars.next() {
        if c == '\u{1b}' {
            skip_escape(&mut chars);
            continue;
        }
        let c = match c {
            '\n' | '\r' | '\t' | '\u{2028}' | '\u{2029}' | '\u{85}' => ' ',
            c if c.is_control() || is_direction(c) => continue,
            c => c,
        };
        if c.is_whitespace() && (out.is_empty() || out.ends_with(' ')) {
            continue;
        }
        out.push(if c.is_whitespace() { ' ' } else { c });
    }
    out.truncate(out.trim_end().len());
    out
}

/// After ESC: a CSI (`[` … a final byte), an OSC, DCS, SOS, PM or APC (… BEL or ESC `\`), or one character.
fn skip_escape(chars: &mut std::iter::Peekable<std::str::Chars<'_>>) {
    match chars.next() {
        Some('[') => {
            for c in chars.by_ref() {
                if ('\u{40}'..='\u{7e}').contains(&c) {
                    break;
                }
            }
        }
        Some(']' | 'P' | 'X' | '^' | '_') => {
            while let Some(c) = chars.next() {
                if c == '\u{7}' || (c == '\u{1b}' && chars.next_if_eq(&'\\').is_some()) {
                    break;
                }
            }
        }
        _ => {}
    }
}

/// The marks that turn the direction of text, which can make words read otherwise than they are typed, and the
/// other characters that are not seen (Unicode's format characters), which can carry hidden words to a model. The
/// joiners stay: emoji and some scripts need them.
fn is_direction(c: char) -> bool {
    matches!(c,
        '\u{00ad}' | '\u{0600}'..='\u{0605}' | '\u{061c}' | '\u{06dd}' | '\u{070f}' | '\u{0890}'..='\u{0891}'
        | '\u{08e2}' | '\u{180e}' | '\u{200b}' | '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}'
        | '\u{2060}'..='\u{2064}' | '\u{2066}'..='\u{206f}' | '\u{feff}' | '\u{fff9}'..='\u{fffb}' | '\u{110bd}'
        | '\u{110cd}' | '\u{13430}'..='\u{1343f}' | '\u{1bca0}'..='\u{1bca3}' | '\u{1d173}'..='\u{1d17a}'
        | '\u{e0001}' | '\u{e0020}'..='\u{e007f}' | '\u{e0100}'..='\u{e01ef}')
}

/// The words as given, cleaned. None where they are more than [MOST_BYTES] or no UTF-8: that is wrong use, and
/// nothing is cut.
pub fn words_of(given: &[u8]) -> Option<Result<String, Refused>> {
    let text = std::str::from_utf8(given)
        .ok()
        .filter(|_| given.len() <= MOST_BYTES)?;
    let words = clean(text);
    Some(if words.is_empty() {
        Err(Refused::Empty)
    } else {
        Ok(words)
    })
}

/// What the process table says of a pid now: its start marker and its program's path. None: no such process.
pub struct Seen<'a> {
    pub start: &'a str,
    pub image: &'a str,
}

/// Whether [seen] is that very process: the same start (a pid is used again) and the program [exe], a file name
/// compared without case. A start that could not be read is no match.
pub fn same_process(seen: Option<Seen<'_>>, start: &str, exe: &str) -> Result<(), Refused> {
    let Some(seen) = seen else {
        return Err(Refused::Gone);
    };
    let name = seen.image.rsplit(['\\', '/']).next().unwrap_or_default();
    if seen.start.is_empty() || seen.start != start || !name.eq_ignore_ascii_case(exe) {
        return Err(Refused::Gone);
    }
    Ok(())
}

/// How long before the end of the caller's time (`--within`) the helper's work ends: its answer comes before it.
pub const MARGIN: Duration = Duration::from_millis(500);
/// No more of our words shown in the box for this long ends the wait for them: the words are left there, no Enter.
const STALL: Duration = Duration::from_secs(2);
/// The most letters typed at once: the next go only once these show in the box and Muse and its record still hold.
const PIECE: usize = 64;
/// The letters typed first, once Muse is seen to read.
const FEW: usize = 4;
/// How long the letters typed at once may wait to be read, so that few are on their way as something else comes up in
/// Muse. With every core busy it needs 30 ms and more for each letter.
const IN_LINE: Duration = Duration::from_millis(100);
/// How long a key that says nothing, a space or Backspace, is given to show.
const FIRST: Duration = Duration::from_secs(1);
/// How old the last look at the box may be as a key goes, and how often it is looked at again: something may come up in
/// Muse meanwhile that takes the key, and its record need not tell.
const FRESH: Duration = Duration::from_millis(200);
const LAST_LOOKS: usize = 3;
/// Kept at the end for after Enter: the box empties or a turn begins.
const AFTER_ENTER: Duration = Duration::from_secs(2);
/// The least time Muse takes to show a letter typed (about 6 ms on GitHub's Windows runners; twice that for a slow
/// computer): words that cannot be shown within the time are refused before the first key.
const LETTER: Duration = Duration::from_millis(12);

/// One agent's console, as the helper reaches it.
pub trait Console {
    /// What its input box holds now, read off the screen: empty where it is empty; Unread where that cannot be told,
    /// Working where a turn is under way.
    fn input(&mut self) -> Result<String, Refused>;
    /// The words in its input box, whatever stands around it, a turn under way too: None where that cannot be told.
    fn held(&mut self) -> Option<String>;
    /// Writes the characters, no Enter. False where the console refused them or took fewer.
    fn write(&mut self, words: &str) -> bool;
    /// Enter.
    fn enter(&mut self) -> bool;
    /// Backspace, [times] over.
    fn back(&mut self, times: usize) -> bool;
    /// Whether its input box holds one space and nothing more, at rest as [Console::input] asks it.
    fn spaced(&mut self) -> bool;
    /// How many letters written to it have not been read yet.
    fn waiting(&mut self) -> usize;
    /// Whether the process it was opened for still runs, still in that console with its rights: one handle, held
    /// from the first check to the last.
    fn alive(&mut self) -> bool;
    /// Whether the screen can show [words] back whole in the box, so that they can be read before Enter: Long where
    /// the box is too small for them, Unread where a cell may not show a letter of them back as typed.
    fn fits(&mut self, words: &str) -> Result<(), Refused>;
    /// Whether the session's record is as the caller saw it when it judged the turn over: Working where it moved,
    /// Unread where it cannot be read.
    fn record_still(&mut self) -> Result<(), Refused>;
}

/// How fast Muse reads the letters written, by its console's queue: the time in which some waited, over those it read.
#[derive(Default)]
struct Speed {
    waiting: usize,
    since: Option<Instant>,
    read: f64,
    took: f64,
}

impl Speed {
    fn wrote(&mut self, letters: usize, now: Instant) {
        if self.waiting == 0 {
            self.since = Some(now);
        }
        self.waiting += letters;
    }

    fn asked(&mut self, waiting: usize, now: Instant) {
        if self.waiting > 0
            && waiting < self.waiting
            && let Some(since) = self.since.replace(now)
        {
            // What came last counts the most.
            self.read = self.read / 2.0 + (self.waiting - waiting) as f64;
            self.took = self.took / 2.0 + (now - since).as_secs_f64();
            self.waiting = waiting;
        }
    }

    /// How many letters it reads within [time]; FEW before any was read.
    fn within(&self, time: Duration) -> usize {
        if self.read == 0.0 {
            return FEW;
        }
        (time.as_secs_f64() * self.read / self.took.max(1e-6)).ceil() as usize
    }
}

/// How often the box is looked at while letters are on their way.
const LOOK_AGAIN: Duration = Duration::from_millis(10);
/// How often the box is read again while the agent draws the words.
const REDRAW: Duration = Duration::from_millis(25);
/// How long after the last key the agent is left before its box is looked at and Enter given: Muse 1.5.5 takes an
/// Enter within about 100 ms of the letters before it as part of a paste, a line break that sends nothing.
const SETTLE: Duration = Duration::from_millis(300);
/// The signs at the start of words that an agent takes for a command, a key or a list of its own.
const SIGNS: [char; 5] = ['/', '!', '@', '#', '?'];

/// Whether [words] would be taken for something of the agent's own: a sign first, or an '@' at a word's start, which
/// opens Muse's file list (Enter would take its row).
fn of_the_agent(words: &str) -> bool {
    words.starts_with(SIGNS) || words.split_whitespace().any(|word| word.starts_with('@'))
}

/// Types [words] and Enter where every check holds: the box is empty, the message was not typed before, and after
/// the words the box holds them and nothing more. The message counts as typed from the moment the first key is
/// written. [claim] takes the message; it is called once the box was seen empty.
pub fn type_into(
    console: &mut dyn Console,
    words: &str,
    claim: impl FnOnce() -> Result<Claimed, Refused>,
    until: Instant,
) -> Result<(), Refused> {
    if of_the_agent(words) {
        return Err(Refused::Command);
    }
    // Taken first, so that no disk work comes between the last look and the keys. Refused below, it is given back.
    let claimed = claim()?;
    console.fits(words)?;
    // Both the screen and the record must say the turn is over, the record read right before the keys.
    let empty = |console: &mut dyn Console| match console.input() {
        Ok(box_) if box_.trim().is_empty() => Ok(false),
        Ok(_) => Err(Refused::Busy),
        // Ours, of a try that a turn cut short.
        Err(Refused::Unread) if console.spaced() => Ok(true),
        Err(why) => Err(why),
    };
    let spaced = just_looked(console, None, empty)?;
    let now = Instant::now();
    if now >= until {
        return Err(Refused::Unread);
    }
    let letters = u32::try_from(words.chars().count()).unwrap_or(u32::MAX);
    if FIRST + LETTER.saturating_mul(letters) + SETTLE + AFTER_ENTER > until - now {
        return Err(Refused::Long);
    }
    // A space goes first, which Muse leaves out as it sends: seen in the box, Muse reads now, and no letter has to wait
    // behind it.
    if spaced {
        console.back(1);
        shows(console, until, |console| {
            console.input() == Ok(String::new())
        })?;
        if just_looked(console, None, empty)? {
            return Err(Refused::Late);
        }
    }
    if !console.write(" ") {
        return Err(Refused::Late);
    }
    if let Err(why) = shows(console, until, |console| console.spaced()) {
        // Taken back only out of a box that surely is Muse's, at rest.
        if still(console).is_ok() && (console.input() == Ok(String::new()) || console.spaced()) {
            console.back(1);
        }
        return Err(why);
    }
    let kept = claimed.keep()?;
    // Once keys went and before Enter, a refusal is told as it is only while Muse still runs. Muse has ended: gone, and
    // no Enter.
    let ended = |console: &mut dyn Console, why: Refused| {
        if console.alive() { why } else { Refused::Gone }
    };
    // The agent draws the words over a while, the longer the more; the person may type at that very moment. As long
    // as more of ours shows than before it is waited for, up to the time kept for after Enter. No more of them than Muse
    // reads within IN_LINE ever wait to be read, nor twice as many to be shown; as it reads some, the next go, so that a
    // slow Muse is never kept waiting for them.
    let shown_by = until.checked_sub(AFTER_ENTER).unwrap_or(until);
    let ours: Vec<char> = words.chars().filter(|c| !c.is_whitespace()).collect();
    let letters: Vec<char> = words.chars().collect();
    let mut most = 0;
    let mut sent = 0;
    let mut gone = 0;
    // More at once only after all before them showed.
    let mut most_at_once = FEW;
    let mut speed = Speed::default();
    let mut grew = Instant::now();
    // When the last look began, where it saw the box with [most] in it. After one that did not, nothing goes.
    let mut seen_at = None;
    loop {
        let before = (gone, most);
        let many = speed.within(IN_LINE).clamp(1, most_at_once);
        let room = many
            .saturating_sub(console.waiting())
            .min((many * 2).saturating_sub(sent - most));
        if gone < letters.len() && room > 0 && (gone == 0 || seen_at.is_some()) {
            let last = seen_at.take().map(|at| (at, ()));
            let holds = just_looked(console, last, |console| {
                if gone == 0 && console.spaced() {
                    return Ok(());
                }
                match console.input()? {
                    box_ if gone == 0 && box_.trim().is_empty() => Err(Refused::Late),
                    _ if gone == 0 => Err(Refused::Busy),
                    box_ => match shown_of(&box_, &ours) {
                        Some(part) if part >= most => Ok(()),
                        Some(_) => Err(Refused::Part),
                        None => Err(Refused::Mixed),
                    },
                }
            });
            match holds {
                Ok(()) => {}
                Err(why) if gone == 0 => {
                    kept.give_back();
                    return Err(why);
                }
                Err(Refused::Gone) => return Err(Refused::Gone),
                Err(Refused::Mixed) => return Err(ended(console, Refused::Mixed)),
                Err(_) => return Err(ended(console, Refused::Part)),
            }
            if most == sent {
                grew = Instant::now();
            }
            let piece: String = letters[gone..].iter().take(room).collect();
            if !console.write(&piece) {
                let why = if most > 0 {
                    Refused::Part
                } else {
                    Refused::Failed
                };
                return Err(ended(console, why));
            }
            let count = piece.chars().count();
            gone += count;
            sent += piece.chars().filter(|c| !c.is_whitespace()).count();
            speed.wrote(count, Instant::now());
        }
        speed.asked(console.waiting(), Instant::now());
        let at = Instant::now();
        seen_at = None;
        if let Ok(box_) = console.input() {
            match shown_of(&box_, &ours) {
                Some(part) if part >= most => {
                    if part > most {
                        (most, grew) = (part, at);
                    }
                    seen_at = Some(at);
                }
                Some(_) => {}
                None => return Err(ended(console, Refused::Mixed)),
            }
        }
        if most >= sent {
            if gone == letters.len() {
                break;
            }
            most_at_once = PIECE.min(many * 4);
            // Else the next letters are held by a box not seen, or by keys of another's in the queue.
            if (gone, most) != before {
                continue;
            }
        }
        let now = Instant::now();
        if now >= grew + STALL || now + REDRAW >= shown_by {
            if gone == 0 {
                kept.give_back();
                return Err(ended(console, Refused::Late));
            }
            if most == 0 {
                return Err(ended(console, Refused::Failed));
            }
            // With the space before them.
            if taken_back(console, gone + 1, &ours, until) {
                kept.give_back();
                return Err(Refused::Late);
            }
            return Err(ended(console, Refused::Part));
        }
        std::thread::sleep(LOOK_AGAIN);
    }
    kept.whole();
    // Muse 1.5.5 takes an Enter within about 100 ms of the letters before it as a line break.
    std::thread::sleep(SETTLE);
    let whole = just_looked(console, None, |console| match console.input() {
        Ok(box_) if same_words(&box_, words) => Ok(()),
        Ok(box_) if shown_of(&box_, &ours).is_none() => Err(Refused::Mixed),
        _ => Err(Refused::Left),
    });
    match whole {
        Ok(()) => {}
        Err(Refused::Gone) => return Err(Refused::Gone),
        Err(Refused::Mixed) => return Err(ended(console, Refused::Mixed)),
        // A prompt queued meanwhile starts a turn, or it answers too slowly: the words stay in the box, unsent.
        Err(_) => return Err(ended(console, Refused::Left)),
    }
    if Instant::now() >= shown_by {
        return Err(ended(console, Refused::Left));
    }
    kept.entering();
    if !console.enter() {
        return Err(ended(console, Refused::Left));
    }
    // Sent, the box empties or a turn begins. Our words still standing there, in a turn too, were not sent; anything else
    // cannot be told, and they may have gone.
    let until = until.min(Instant::now() + AFTER_ENTER);
    loop {
        let seen = console.input();
        if matches!(&seen, Ok(box_) if box_.trim().is_empty()) {
            return Ok(());
        }
        let held = console.held();
        let there = held.as_ref().map(|box_| begins_with(box_, words));
        if seen == Err(Refused::Working) && there == Some(false) {
            return Ok(());
        }
        if Instant::now() + REDRAW >= until {
            return Err(match held {
                Some(box_) if same_words(&box_, words) => Refused::Left,
                Some(_) if there == Some(true) => Refused::Mixed,
                _ => Refused::Unconfirmed,
            });
        }
        std::thread::sleep(REDRAW);
    }
}

/// What [look] finds on the screen, or what the [last] look found, with the record and the process [still] right after
/// it: looked at again where that look is older than FRESH by then, and Late where it always is.
fn just_looked<T>(
    console: &mut dyn Console,
    mut last: Option<(Instant, T)>,
    look: impl Fn(&mut dyn Console) -> Result<T, Refused>,
) -> Result<T, Refused> {
    for _ in 0..LAST_LOOKS {
        let (at, found) = match last.take() {
            Some(last) => last,
            None => (Instant::now(), look(console)?),
        };
        still(console)?;
        if at.elapsed() <= FRESH {
            return Ok(found);
        }
    }
    Err(Refused::Late)
}

/// Whether its record says the turn is still over and its process runs, the process asked last, nearest the key.
fn still(console: &mut dyn Console) -> Result<(), Refused> {
    console.record_still()?;
    // Ended after the look, its box may still stand on the screen.
    if console.alive() {
        Ok(())
    } else {
        Err(Refused::Gone)
    }
}

/// Waits up to FIRST for the box to show what [wanted] asks. A turn under way or another's words end it at once; a screen
/// that cannot be read may be one half drawn.
fn shows(
    console: &mut dyn Console,
    until: Instant,
    wanted: fn(&mut dyn Console) -> bool,
) -> Result<(), Refused> {
    let by = until.min(Instant::now() + FIRST);
    loop {
        if wanted(console) {
            return Ok(());
        }
        let why = match console.input() {
            Err(Refused::Working) => return Err(Refused::Working),
            Ok(box_) if !box_.trim().is_empty() => return Err(Refused::Busy),
            Ok(_) => Refused::Late,
            Err(why) => why,
        };
        if Instant::now() + REDRAW >= by {
            // The space itself, seen by nobody's look but this one, is no screen that cannot be read.
            return Err(if console.spaced() { Refused::Late } else { why });
        }
        std::thread::sleep(REDRAW);
    }
}

/// Takes the [many] letters written back out of the box, and sees it empty: only where it surely is Muse's, at rest, with
/// nothing but [ours] in it and every key read.
fn taken_back(console: &mut dyn Console, many: usize, ours: &[char], until: Instant) -> bool {
    let holds_ours = |console: &mut dyn Console| match console.input()? {
        box_ if shown_of(&box_, ours).is_some() => Ok(()),
        _ => Err(Refused::Mixed),
    };
    if console.waiting() > 0
        || just_looked(console, None, holds_ours).is_err()
        || !console.back(many)
    {
        return false;
    }
    let by = until.min(Instant::now() + FIRST);
    while Instant::now() < by {
        if console.input() == Ok(String::new()) {
            return true;
        }
        std::thread::sleep(REDRAW);
    }
    false
}

/// How many letters of [ours] (spaces out) the box shows, from the first: None where it shows anything else.
fn shown_of(box_: &str, ours: &[char]) -> Option<usize> {
    let mut count = 0;
    for c in box_.chars().filter(|c| !c.is_whitespace()) {
        if ours.get(count) != Some(&c) {
            return None;
        }
        count += 1;
    }
    Some(count)
}

/// Whether the box holds [words] and nothing more. Where the box wraps them over its rows a space may fall at a row's
/// end, so spaces are not counted; any other letter is.
fn same_words(box_: &str, words: &str) -> bool {
    box_.chars()
        .filter(|c| !c.is_whitespace())
        .eq(words.chars().filter(|c| !c.is_whitespace()))
}

/// Whether the box holds all of [words], and more behind them or not, spaces out as in [same_words].
fn begins_with(box_: &str, words: &str) -> bool {
    let mut held = box_.chars().filter(|c| !c.is_whitespace());
    words
        .chars()
        .filter(|c| !c.is_whitespace())
        .all(|c| held.next() == Some(c))
}

/// What a console shows: its rows, a character a cell, and its cursor.
pub struct Shown {
    /// The window's width in cells.
    pub columns: usize,
    pub rows: Vec<String>,
    /// Row and column, from 0.
    pub cursor: (usize, usize),
    pub cursor_shown: bool,
}

/// A rule of Muse's box: a row of '─' across the screen, on Windows the upper one with words between its dashes.
fn is_rule(row: &str) -> bool {
    // The upper rule may carry words: "── Voice input (Alt+V to start) ───…".
    let dashes = row.chars().filter(|&c| c == '─').count();
    row.starts_with("──")
        && row.ends_with("──")
        && dashes >= 20
        && dashes * 2 >= row.chars().count()
}

/// The hints Muse 1.5.5 is seen to show in its empty box, in grey with the cursor before them.
const HINTS: [&str; 1] = ["Type @ to search and insert workspace file paths"];

/// A rule of dashes alone, as wide as a screen may be narrow.
fn is_plain_rule(row: &str) -> bool {
    row.chars().count() >= 20 && row.chars().all(|c| c == '─')
}

/// The upper rule of Muse's box: dashes alone, or with the words it is known to carry.
fn is_upper_rule(row: &str) -> bool {
    is_plain_rule(row)
        || UPPER_WORDS.iter().any(|words| {
            row.strip_prefix(words)
                .is_some_and(|rest| rest.chars().count() >= 2 && rest.chars().all(|c| c == '─'))
        })
}

/// The words Muse 1.5.5 is seen to write into its box's upper rule: the voice key on Windows and on macOS, and "ctrl+o
/// to expand" once tool output in the conversation is folded (alone on Linux).
const UPPER_WORDS: [&str; 5] = [
    "── Voice input (Alt+V to start) ",
    "── Voice input (Alt+V to start) · ctrl+o to expand ",
    "── Voice input (⌥ + v to start) ",
    // Not seen yet: as on Windows.
    "── Voice input (⌥ + v to start) · ctrl+o to expand ",
    "── ctrl+o to expand ",
];

/// Muse's status row under its box: "  echo · <folder> · Auto-review", nothing at its right ("steering the running
/// turn" stands there during a turn).
fn is_status_row(row: &str) -> bool {
    row.strip_prefix("  ").is_some_and(|rest| {
        !rest.starts_with(' ')
            && !rest.contains("   ")
            && !names_a_key(rest)
            && rest
                .rsplit_once(" · ")
                .is_some_and(|(_, last)| STATUS_ENDS.contains(&last))
    })
}

/// The cells that must stand free at the status row's right to know Muse is not in vim's normal mode: it writes
/// "Vim NORMAL" (or "Vim:N") there, and drops it where fewer than 6 are free; letters typed in normal mode are commands.
const VIM_ROOM: usize = 8;

/// How many cells stand free at [row]'s right on a screen [columns] wide; a letter of unknown width counts two.
fn free_at_right(row: &str, columns: usize) -> usize {
    let used: usize = row.chars().map(|c| cells_of(c).unwrap_or(2)).sum();
    columns.saturating_sub(used)
}

/// How Muse's status row is seen to end: the approval mode it runs in.
const STATUS_ENDS: [&str; 5] = [
    "Auto-review",
    "Launch overrides",
    "Read only",
    "Ask me",
    "YOLO",
];

/// How many rows Muse's list of its sub-agents takes from the top of [under], the rows under its box: 0 where it is not
/// that list whole. It stands there while they run, and after they ended until the next prompt typed. Its first row says
/// `main` alone beside a draft, and other words once one is picked or looked into: keys do other things there. Behind the
/// branch stands Muse's sign for it, on Windows ◊, · and ♦ for ◇, ◈ and ◆. A sub-agent's own words are the model's and may
/// say anything.
fn agents_in(under: &[&str]) -> usize {
    let agent = |row: &&str, branch: &str| {
        row.strip_prefix(branch).is_some_and(|rest| {
            ["◇ ", "◈ ", "◆ ", "◊ ", "· ", "♦ "]
                .iter()
                .any(|sign| rest.starts_with(sign))
        })
    };
    if !under
        .first()
        .is_some_and(|row| ["main", "main · ↓ to select"].contains(row))
    {
        return 0;
    }
    let more = under[1..].iter().take_while(|row| agent(row, "├ ")).count();
    if under.get(1 + more).is_some_and(|row| agent(row, "└ ")) {
        more + 2
    } else {
        0
    }
}

/// A row offering a numbered choice behind a pointer, as Muse's questions do: "⟩ 1. Allow", "> 1  Yes, run it". A
/// numbered list in an answer has none.
fn is_choice(row: &str) -> bool {
    let Some(row) = row.trim_start().strip_prefix(['>', '❯', '›', '⟩']) else {
        return false;
    };
    let row = row.trim_start();
    let digits = row.chars().take_while(char::is_ascii_digit).count();
    (1..=2).contains(&digits) && matches!(row.chars().nth(digits), Some('.' | ')' | ' '))
}

/// A row naming the Enter or Esc key, in any case, as a question's hint does.
fn names_a_key(row: &str) -> bool {
    row.split(|c: char| !c.is_alphanumeric())
        .any(|word| word.eq_ignore_ascii_case("enter") || word.eq_ignore_ascii_case("esc"))
}

/// Muse's mark for the line being typed, and for the person's prompts above: '❯', or '>' on Windows.
fn is_typed_line(row: &str) -> bool {
    ["❯", ">"].iter().any(|mark| {
        row == *mark
            || row
                .strip_prefix(mark)
                .is_some_and(|rest| rest.starts_with(' '))
    })
}

/// Muse's mark for a row of its own: '◆', or '♦' on Windows.
fn is_answer(row: &str) -> bool {
    row.starts_with("◆ ") || row.starts_with("♦ ")
}

/// The least window in which Muse's row of a turn under way surely shows whole: narrower it wraps or is cut, shorter
/// it may stand above the top.
const LEAST_COLUMNS: usize = 60;
const LEAST_ROWS: usize = 15;

/// What Muse shows while a turn is under way, a question is open, input is queued or it checks itself, looked for
/// over all rows above its box joined with the spaces taken out, so a row wrapped onto the next is seen too.
const NOT_READY: [&str; 7] = [
    "escto",
    // "esc to interrupt", "ctrl+c to interrupt"; not "Interrupted", which a turn ended by Esc leaves.
    "tointerrupt",
    "Entertoselect",
    "Requestuserinput",
    "Doublechecking",
    "messagetoskip",
    "Queuedinput",
];

/// What Muse's own rows of the last turn show while it works, looked for without case on each.
const NOT_READY_ROW: [&str; 8] = [
    "running",
    "working(",
    "thinking",
    "callingtools",
    "compacting",
    "reconnecting",
    "queued",
    "…",
];

/// Whether the rows above Muse's box show no sign of a turn: none of [NOT_READY] over them all, and on the rows from
/// the person's last prompt on (all in view where it is out of view) each that starts at the left an answer of
/// Muse's with none of [NOT_READY_ROW]. A prompt with nothing after it is a turn about to begin. That the turn is
/// over the session's record tells; the screen must not say otherwise, and is the only guard while the record lags.
fn ready_above(rows: &[&str]) -> Result<(), Refused> {
    let plain: String = rows
        .concat()
        .chars()
        .filter(|c| !c.is_whitespace())
        .collect();
    if NOT_READY.iter().any(|sign| plain.contains(sign)) {
        return Err(Refused::Working);
    }
    let signed = |row: &&&str| row.starts_with(|c: char| !c.is_whitespace()) && !is_rule(row);
    let turn = match rows.iter().rposition(|row| is_typed_line(row)) {
        Some(at) => &rows[at + 1..],
        None => rows,
    };
    if turn.len() < rows.len() && !turn.iter().any(|row| signed(&row)) {
        return Err(Refused::Working);
    }
    // A question of Muse's, never seen on Windows yet, offers numbered choices behind a pointer or names Enter or Esc:
    // not the known box, whatever else stands there.
    if turn.iter().any(|row| is_choice(row) || names_a_key(row)) {
        return Err(Refused::Unread);
    }
    for row in turn.iter().filter(|row| signed(row)) {
        let plain: String = row
            .chars()
            .filter(|c| !c.is_whitespace())
            .collect::<String>()
            .to_lowercase();
        if !is_answer(row)
            || !is_finished_command(row) && NOT_READY_ROW.iter().any(|sign| plain.contains(sign))
        {
            return Err(Refused::Working);
        }
    }
    Ok(())
}

/// A command's row once it ended: "◆ Ran command · <its description> · ✓ · 0.1s · ctrl+o" (√ on Windows; ✗ or ×
/// where it failed).
/// Its description is the model's and may say anything, "Running the tests…" too.
fn is_finished_command(row: &str) -> bool {
    let Some(rest) = ["◆ Ran command · ", "♦ Ran command · "]
        .iter()
        .find_map(|start| row.strip_prefix(start))
    else {
        return false;
    };
    let parts: Vec<&str> = rest.rsplitn(4, " · ").collect();
    matches!(parts.as_slice(), ["ctrl+o", time, "✓" | "√" | "✗" | "×", _]
        if time.strip_suffix('s').is_some_and(|n| !n.is_empty() && n.chars().all(|c| c.is_ascii_digit() || c == '.')))
}

/// [time] as a Windows FILETIME: 100 ns ticks since 1601, as Windows keeps a file's times (exact there).
fn filetime(time: std::time::SystemTime) -> Option<u64> {
    const FROM_1601_TO_1970: u64 = 116_444_736_000_000_000;
    let since = time.duration_since(std::time::UNIX_EPOCH).ok()?;
    u64::try_from(since.as_nanos() / 100)
        .ok()?
        .checked_add(FROM_1601_TO_1970)
}

/// How long the record must have stood still: Muse writes it for up to half a second after a turn's end.
const STILL: Duration = Duration::from_secs(1);

/// Whether the session's record is the very file the caller judged the turn over in: a plain file of [length] bytes,
/// last written at [written] (a FILETIME), and that at least [STILL] before [now]. It only grows, so the same length
/// and last write are the same state; it is not read. Unread where there is no such file.
pub fn record_unchanged(
    record: &Path,
    length: u64,
    written: u64,
    now: std::time::SystemTime,
) -> Result<(), Refused> {
    let meta = fs::symlink_metadata(record).map_err(|_| Refused::Unread)?;
    if !meta.is_file() {
        return Err(Refused::Unread);
    }
    let last = meta.modified().map_err(|_| Refused::Unread)?;
    let ticks = filetime(last).ok_or(Refused::Unread)?;
    let still = now.duration_since(last).is_ok_and(|since| since >= STILL);
    if meta.len() != length || ticks != written || !still {
        return Err(Refused::Working);
    }
    Ok(())
}

/// How many cells [c] takes on a console screen; None where a cell may not show it back as typed. Only scripts
/// whose letters stand whole in one cell are taken: Latin (Vietnamese among them), Greek, Cyrillic, the wide letters
/// of Chinese, Japanese and Korean, and common signs. A combining mark, a joiner, a variation selector, a letter beyond
/// one UTF-16 unit (an emoji), and Thai, Hindi, Hebrew or Arabic, whose marks join letters, are refused.
fn cells_of(c: char) -> Option<usize> {
    let one = matches!(c, ' '..='~' | '\u{a0}'..='\u{2ff}' | '\u{370}'..='\u{3ff}' | '\u{400}'..='\u{4ff}'
        | '\u{1e00}'..='\u{1eff}' | '\u{2010}'..='\u{2027}' | '\u{2030}'..='\u{205e}' | '\u{20a0}'..='\u{20c0}'
        | '\u{2100}'..='\u{218b}' | '\u{2190}'..='\u{21ff}' | '\u{2200}'..='\u{22ff}' | '\u{2500}'..='\u{25ff}'
        | '\u{ff61}'..='\u{ffdc}');
    let two = matches!(c, '\u{1100}'..='\u{115f}' | '\u{2e80}'..='\u{303e}' | '\u{3041}'..='\u{3096}'
        | '\u{30a0}'..='\u{30ff}' | '\u{3105}'..='\u{312f}' | '\u{3131}'..='\u{318e}' | '\u{3190}'..='\u{4dbf}'
        | '\u{4e00}'..='\u{9fff}' | '\u{a960}'..='\u{a97c}' | '\u{ac00}'..='\u{d7a3}' | '\u{f900}'..='\u{faff}'
        | '\u{fe30}'..='\u{fe4f}' | '\u{ff00}'..='\u{ff60}' | '\u{ffe0}'..='\u{ffe6}');
    if one {
        Some(1)
    } else if two {
        Some(2)
    } else {
        None
    }
}

/// Whether Muse's box on [shown] can hold [words] whole and still be read: the box wraps them at words, a row of
/// (width - 2) cells each, and with its rules, the sub-agents under it, its status line and two rows spare it must stay
/// inside the window.
pub fn room_for(shown: &Shown, words: &str) -> Result<(), Refused> {
    let width = shown.columns.saturating_sub(2).max(1);
    let mut rows = 1;
    let mut used = 0;
    for word in words.split(' ') {
        let cells: Vec<usize> = word
            .chars()
            .map(cells_of)
            .collect::<Option<_>>()
            .ok_or(Refused::Unread)?;
        let total: usize = cells.iter().sum();
        if total * 2 <= width {
            if used > 0 && used + 1 + total <= width {
                used += 1 + total;
                continue;
            }
            if used > 0 {
                rows += 1;
            }
            used = total;
            continue;
        }
        // Wider than half a row: counted on rows of its own, however it may be broken; a wide letter never splits
        // over a row's end.
        if used > 0 {
            rows += 1;
            used = 0;
        }
        for cell in cells {
            if used + cell > width {
                rows += 1;
                used = 0;
            }
            used += cell;
        }
        used = width;
    }
    let under: Vec<&str> = shown
        .rows
        .iter()
        .skip(shown.cursor.0 + 2)
        .map(|r| r.trim_end())
        .collect();
    if rows + 3 + 2 + agents_in(&under) <= shown.rows.len() {
        Ok(())
    } else {
        Err(Refused::Long)
    }
}

/// What stands in Muse Code's input box (as 1.5.5 draws it), read off [shown]. The box is the live one only where the
/// cursor is shown on its last row, between two rules, with nothing but its status line under the lower, or that under
/// the sub-agents it lists: a box drawn by an agent's own words, a question or permission (which hide the cursor), a
/// menu or list under the box, an editor or a shell are no box, Unread. A turn under way is Working; Muse's own check
/// after a turn, which a message skips, is none. An empty box is told by the cursor standing right after "❯ " with
/// nothing after it, or with one of [HINTS] after it; other grey words there are a draft or a hint not known, which the
/// letters cannot tell apart, so Unread.
pub fn muse_box(shown: &Shown) -> Result<String, Refused> {
    read_box(shown, ready_above)
}

/// How the caller knows the agent rests: its session's record as it judged the turn over (the path, its length and its
/// last write as a FILETIME), or, for a Muse never prompted, which has none, its welcome alone above the box.
#[derive(Debug, PartialEq, Eq)]
pub enum Rest {
    Record {
        record: PathBuf,
        length: u64,
        written: u64,
    },
    Welcome,
}

/// What stands in the box of a Muse never prompted, read off [shown] as [muse_box] reads it: with no record yet to say it
/// rests, only its welcome may stand above the box, as our screens showed it on Windows.
pub fn fresh_muse_box(shown: &Shown) -> Result<String, Refused> {
    read_box(shown, welcome_above)
}

/// Whose personal rules and skills Muse's welcome says it includes, in its words.
const OTHERS: [&str; 3] = ["Claude Code", "Codex", "Claude Code and Codex"];

/// Whether [line] is what Muse's welcome says under its name when it includes another agent's rules or skills, whole, as
/// 1.5.5 words it: "2 Codex personal skills", "Codex personal rules", "Codex personal rules and 1 skill".
fn says_what_it_includes(line: &str) -> bool {
    let counted = |count: &str, noun: &str| match count {
        "1" => noun == "skill",
        _ => {
            noun == "skills"
                && !count.is_empty()
                && !count.starts_with('0')
                && count.bytes().all(|b| b.is_ascii_digit())
        }
    };
    let included = line
        .strip_prefix("  Including your ")
        .and_then(|rest| rest.strip_suffix(" — manage with /settings."));
    included.is_some_and(|it| {
        OTHERS.iter().any(|whose| {
            let rules = it
                .strip_prefix(whose)
                .and_then(|rest| rest.strip_prefix(" personal rules"))
                .is_some_and(|rest| {
                    rest.is_empty()
                        || rest
                            .strip_prefix(" and ")
                            .and_then(|skills| skills.split_once(' '))
                            .is_some_and(|(count, noun)| counted(count, noun))
                });
            rules
                || it.split_once(' ').is_some_and(|(count, rest)| {
                    rest.strip_prefix(whose)
                        .and_then(|rest| rest.strip_prefix(" personal "))
                        .is_some_and(|noun| counted(count, noun))
                })
        })
    })
}

/// Whether the rows above the box are Muse's welcome alone: its name and version on one row, what it includes under it
/// or not, broken over rows where the window is narrow, the rest empty.
fn welcome_above(rows: &[&str]) -> Result<(), Refused> {
    let blank = |row: &&&str| row.trim().is_empty();
    let mut shown = rows.iter().skip_while(blank);
    let welcome = shown
        .next()
        .and_then(|row| row.strip_prefix("  Muse Code "))
        .is_some_and(|version| {
            !version.is_empty() && version.chars().all(|c| c.is_ascii_digit() || c == '.')
        });
    let mut under: Vec<&str> = shown.skip_while(blank).copied().collect();
    while under.last().is_some_and(|row| row.trim().is_empty()) {
        under.pop();
    }
    // An empty row between them has no such margin, so two halves apart are no line.
    let line = under.split_first().map(|(first, broken)| {
        broken.iter().try_fold(first.to_string(), |line, row| {
            row.strip_prefix("  ").map(|rest| format!("{line} {rest}"))
        })
    });
    if welcome && line.is_none_or(|line| line.is_some_and(|line| says_what_it_includes(&line))) {
        Ok(())
    } else {
        Err(Refused::Working)
    }
}

/// The words in the box the cursor is in, whatever stands above it and under it: None where it is in none.
pub fn box_holds(shown: &Shown) -> Option<String> {
    let rows: Vec<&str> = shown.rows.iter().map(|r| r.trim_end()).collect();
    box_at(shown, &rows).ok().map(|(_, text)| text)
}

/// Where the box's upper rule is on [rows], and the words between it and the lower.
fn box_at(shown: &Shown, rows: &[&str]) -> Result<(usize, String), Refused> {
    let row = shown.cursor.0;
    if !shown.cursor_shown
        || row >= shown.rows.len()
        || shown.columns < LEAST_COLUMNS
        || shown.rows.len() < LEAST_ROWS
    {
        return Err(Refused::Unread);
    }
    // Only the box Muse draws when it waits: its own rules, its typed rows, its status row; anything else on them,
    // a question or a list among them, is not known to be that box.
    let upper = (0..=row)
        .rev()
        .find(|&r| rows[r].starts_with("──"))
        .ok_or(Refused::Unread)?;
    let first = upper + 1;
    if !is_upper_rule(rows[upper]) || first > row || !is_typed_line(rows[first]) {
        return Err(Refused::Unread);
    }
    if rows[first + 1..=row].iter().any(|r| !r.starts_with("  ")) {
        return Err(Refused::Unread);
    }
    // A menu or a file list opens inside the box, under the line being typed: Enter would take its row.
    let lower = row + 1;
    if lower >= rows.len() || !is_plain_rule(rows[lower]) {
        return Err(Refused::Unread);
    }
    let mut text: String = rows[first].chars().skip(2).collect();
    for r in &rows[first + 1..lower] {
        text.push_str(r.strip_prefix("  ").unwrap_or(r));
    }
    Ok((upper, text))
}

fn read_box(shown: &Shown, above: fn(&[&str]) -> Result<(), Refused>) -> Result<String, Refused> {
    let (row, col) = shown.cursor;
    let rows: Vec<&str> = shown.rows.iter().map(|r| r.trim_end()).collect();
    let (upper, text) = box_at(shown, &rows)?;
    let (first, lower) = (upper + 1, row + 1);
    let under = &rows[lower + 1..];
    let under: Vec<&&str> = under[agents_in(under)..]
        .iter()
        .filter(|r| !r.trim().is_empty())
        .collect();
    above(&rows[..upper])?;
    if under.len() != 1
        || !is_status_row(under[0])
        || free_at_right(under[0], shown.columns) < VIM_ROOM
    {
        return Err(Refused::Unread);
    }
    // Grey words with the cursor before them: Muse's own hint in an empty box where they are the hint it is known to
    // show; else a draft, or a hint not known, which the letters cannot tell apart. Had a person typed those very
    // words, our keys would join them: mixed, no Enter.
    if (row, col) == (first, 2) && !text.trim().is_empty() {
        return if HINTS.contains(&text.trim()) {
            Ok(String::new())
        } else {
            Err(Refused::Unread)
        };
    }
    if text.trim().is_empty() && (row, col) != (first, 2) {
        return Err(Refused::Unread);
    }
    Ok(text.trim_end().to_string())
}

/// Whether the box on [shown] holds one space and nothing more: its cursor stands one cell further than in an empty one,
/// and no letter, a hint's neither, stands there.
pub fn one_space(shown: &Shown, above: fn(&[&str]) -> Result<(), Refused>) -> bool {
    let (row, col) = shown.cursor;
    let blank = |r: &String| r.chars().skip(2).all(char::is_whitespace);
    col == 3
        && shown.rows.get(row).is_some_and(blank)
        && read_box(
            &Shown {
                columns: shown.columns,
                rows: shown.rows.clone(),
                cursor: (row, 2),
                cursor_shown: shown.cursor_shown,
            },
            above,
        ) == Ok(String::new())
}

/// The messages typed, one empty file each, named by a hash of the message's id, so that one that comes twice,
/// also to two helpers at once, is typed once. The newest [KEPT] are kept.
pub struct Typed {
    dir: PathBuf,
    progress: Arc<Progress>,
}

/// How far typing went, for the watchdog that ends a helper whose console call hangs: before the first key the
/// message is given back, after Enter it may have gone.
#[derive(Default)]
pub struct Progress {
    /// The message taken and not yet kept.
    taken: Mutex<Option<PathBuf>>,
    /// All of its words were seen in the box.
    whole: AtomicBool,
    entered: AtomicBool,
}

impl Progress {
    /// The answer for a helper cut short now. Before the first key the message is given back, under the same lock
    /// the keys wait for, so that no key goes after it; after Enter it may have gone, and is never typed again.
    pub fn cut_short(&self) -> Refused {
        if let Some(file) = self.taken.lock().unwrap_or_else(|e| e.into_inner()).take() {
            let _ = fs::remove_file(file);
            return Refused::Late;
        }
        if self.entered.load(Ordering::SeqCst) {
            Refused::Unconfirmed
        } else if self.whole.load(Ordering::SeqCst) {
            Refused::Left
        } else {
            Refused::Part
        }
    }
}

/// A message taken to be typed: unless it is [kept](Claimed::keep), it is given back as this ends, and may be
/// typed later.
pub struct Claimed {
    file: Option<PathBuf>,
    progress: Arc<Progress>,
}

/// A message kept: its keys may go.
pub struct Kept {
    file: Option<PathBuf>,
    progress: Arc<Progress>,
}

impl Kept {
    /// All of its words were seen in the box: from here a helper cut short leaves them there whole.
    fn whole(&self) {
        self.progress.whole.store(true, Ordering::SeqCst);
    }

    /// Its words were taken back out of the box: it may be typed later.
    fn give_back(self) {
        if let Some(file) = self.file {
            let _ = fs::remove_file(file);
        }
    }

    /// Enter goes now: from here a helper cut short says it may have gone.
    pub fn entering(&self) {
        self.progress.entered.store(true, Ordering::SeqCst);
    }
}

impl Typed {
    pub fn new(dir: &Path) -> Self {
        Typed {
            dir: dir.to_path_buf(),
            progress: Arc::default(),
        }
    }

    pub fn progress(&self) -> Arc<Progress> {
        Arc::clone(&self.progress)
    }

    /// Takes [id] to type it, or Again where it was typed or is being typed.
    pub fn claim(&self, id: &str) -> Result<Claimed, Refused> {
        fs::create_dir_all(&self.dir).map_err(|_| Refused::Console)?;
        let file = self
            .dir
            .join(format!("{:x}", Sha256::digest(id.as_bytes())));
        match fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&file)
        {
            Ok(_) => {
                self.prune(&file);
                *self
                    .progress
                    .taken
                    .lock()
                    .unwrap_or_else(|e| e.into_inner()) = Some(file.clone());
                Ok(Claimed {
                    file: Some(file),
                    progress: self.progress(),
                })
            }
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => Err(Refused::Again),
            Err(_) => Err(Refused::Console),
        }
    }

    /// One helper at a time for a console, named by [console]: a second one at the same moment is Busy. The lock
    /// is the system's on an open file, so it ends with the helper however that ends: no file is left to go stale.
    pub fn hold(&self, console: &str) -> Result<Held, Refused> {
        fs::create_dir_all(&self.dir).map_err(|_| Refused::Console)?;
        let file = fs::OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(false)
            .open(
                self.dir
                    // At most 256 files, one shared by consoles now and then: at worst one waits as busy.
                    .join(format!(
                        "console-{:02x}",
                        Sha256::digest(console.as_bytes())[0]
                    )),
            )
            .map_err(|_| Refused::Console)?;
        match file.try_lock() {
            Ok(()) => Ok(Held { _file: file }),
            // Another helper types into it now: a turn is about to begin.
            Err(fs::TryLockError::WouldBlock) => Err(Refused::Working),
            Err(fs::TryLockError::Error(_)) => Err(Refused::Console),
        }
    }

    /// The oldest go, past [KEPT].
    fn prune(&self, new: &Path) {
        let Ok(entries) = fs::read_dir(&self.dir) else {
            return;
        };
        let mut all: Vec<(std::time::SystemTime, PathBuf)> = entries
            .flatten()
            .filter(|e| !e.file_name().to_string_lossy().starts_with("console-") && e.path() != new)
            .filter_map(|e| Some((e.metadata().ok()?.modified().ok()?, e.path())))
            .collect();
        if all.len() < KEPT {
            return;
        }
        all.sort();
        for (_, path) in &all[..=all.len() - KEPT] {
            let _ = fs::remove_file(path);
        }
    }
}

/// The one helper that types into a pid now.
pub struct Held {
    _file: fs::File,
}

impl Claimed {
    /// It was typed: it stays, and the same id is never typed again.
    /// Failed where the watchdog gave it back first: then no key may go.
    pub fn keep(mut self) -> Result<Kept, Refused> {
        let mut taken = self
            .progress
            .taken
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        match taken.as_ref() {
            None => {
                self.file = None;
                return Err(Refused::Failed);
            }
            Some(file) if Some(file) == self.file.as_ref() => *taken = None,
            Some(_) => {}
        }
        drop(taken);
        Ok(Kept {
            file: self.file.take(),
            progress: Arc::clone(&self.progress),
        })
    }
}

impl Drop for Claimed {
    fn drop(&mut self) {
        if let Some(file) = self.file.take() {
            let mut taken = self
                .progress
                .taken
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            if taken.as_ref() == Some(&file) {
                *taken = None;
            }
            let _ = fs::remove_file(file);
        }
    }
}

#[cfg(windows)]
pub use windows::type_message;

/// Typing into an agent's console on Windows: the helper leaves its own console, attaches to the agent's, reads the
/// screen with ReadConsoleOutput and gives the keys with WriteConsoleInput.
#[cfg(windows)]
mod windows {
    use std::os::windows::io::{AsRawHandle, FromRawHandle, OwnedHandle};
    use std::path::Path;
    use std::time::Instant;

    use windows_sys::Win32::Foundation::{
        GENERIC_READ, GENERIC_WRITE, HANDLE, INVALID_HANDLE_VALUE,
    };
    use windows_sys::Win32::Security::{
        GetSidSubAuthority, GetSidSubAuthorityCount, GetTokenInformation, TOKEN_MANDATORY_LABEL,
        TOKEN_QUERY, TokenIntegrityLevel,
    };
    use windows_sys::Win32::Storage::FileSystem::{
        CreateFileW, FILE_SHARE_READ, FILE_SHARE_WRITE, GetDriveTypeW, OPEN_EXISTING,
    };
    use windows_sys::Win32::System::Console::{
        AttachConsole, CHAR_INFO, COMMON_LVB_TRAILING_BYTE, CONSOLE_CURSOR_INFO,
        CONSOLE_SCREEN_BUFFER_INFO, COORD, ENABLE_ECHO_INPUT, ENABLE_LINE_INPUT, FreeConsole,
        GetConsoleCursorInfo, GetConsoleMode, GetConsoleProcessList, GetConsoleScreenBufferInfo,
        GetConsoleWindow, GetNumberOfConsoleInputEvents, INPUT_RECORD, INPUT_RECORD_0, KEY_EVENT,
        KEY_EVENT_RECORD, KEY_EVENT_RECORD_0, ReadConsoleOutputW, SHIFT_PRESSED, SMALL_RECT,
        SetConsoleCtrlHandler, WriteConsoleInputW,
    };
    use windows_sys::Win32::System::Threading::{GetCurrentProcess, OpenProcessToken};
    use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
        MAPVK_VK_TO_VSC, MapVirtualKeyW, VK_BACK, VK_PACKET, VK_RETURN, VkKeyScanW,
    };

    use super::{
        Console, Refused, Rest, Seen, Shown, Typed, box_holds, fresh_muse_box, muse_box, one_space,
        ready_above, record_unchanged, room_for, same_process, type_into, welcome_above,
    };

    /// The most processes one console's list is read for: a longer one is refused, never read in part.
    const MOST_ATTACHED: usize = 64;
    /// The largest screen read, in cells a side: a larger one is refused.
    const MOST_CELLS: usize = 1_000;
    /// A key as a console gives it to the program reading it.
    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    pub(super) struct Key {
        pub(super) code: u16,
        pub(super) scan: u16,
        pub(super) shift: bool,
        pub(super) unit: u16,
    }

    /// The key that types [unit] on this keyboard: its key code, scan code and Shift, as a person's press gives them
    /// (Muse ignores a record with the letter alone). A letter no key types, or one that needs Ctrl or Alt, comes as
    /// VK_PACKET, as Windows gives typed Unicode.
    pub(super) fn key_of(unit: u16) -> Key {
        let scan = |code: u16| unsafe { MapVirtualKeyW(u32::from(code), MAPVK_VK_TO_VSC) } as u16;
        let found = unsafe { VkKeyScanW(unit) };
        let [code, state] = found.to_le_bytes();
        if found == -1 || state & !1 != 0 {
            return Key {
                code: VK_PACKET,
                scan: 0,
                shift: false,
                unit,
            };
        }
        let code = u16::from(code);
        Key {
            code,
            scan: scan(code),
            shift: state & 1 != 0,
            unit,
        }
    }

    /// The key of that code, whatever the keyboard: Enter, Backspace.
    pub(super) fn key_by(code: u16, unit: u16) -> Key {
        Key {
            code,
            scan: unsafe { MapVirtualKeyW(u32::from(code), MAPVK_VK_TO_VSC) } as u16,
            shift: false,
            unit,
        }
    }

    /// Types [words] and Enter into the console of the agent [pid] that `ps --json` gave with [start] and [exe], once
    /// for [id], or says why not.
    pub fn type_message(
        pid: u32,
        start: &str,
        exe: &str,
        id: &str,
        rest: &Rest,
        words: &str,
        typed: &Typed,
        until: Instant,
    ) -> Result<(), Refused> {
        // One handle, held to the end: who it is, and whether it still runs, are asked of it alone.
        let (process, synchronize) = crate::ps::open_process(pid).ok_or(Refused::Gone)?;
        let handle = process.as_raw_handle() as HANDLE;
        if !synchronize || crate::ps::process_exited(handle, true) {
            return Err(Refused::Gone);
        }
        let (started, image) = (
            crate::ps::process_started(handle).map(|time| format!("w:{time}")),
            crate::peer::image_name(handle),
        );
        let seen = started.as_deref().map(|start| Seen {
            start,
            image: &image,
        });
        same_process(seen, start, exe)?;
        // The only box this helper knows is Muse's.
        if !image.to_ascii_lowercase().starts_with("muse") {
            return Err(Refused::Console);
        }
        if !ours(handle) {
            return Err(Refused::Console);
        }
        let console = Attached::to(pid)?;
        console.everyone_ours()?;
        let window = console.key();
        let _held = typed.hold(&window)?;
        let mut agent = Agent {
            console,
            process: handle,
            window,
            rest,
        };
        type_into(&mut agent, words, || typed.claim(id), until)
    }

    /// Whether [path] lies on a disk of this computer: no network drive, mapped or not.
    fn on_this_computer(path: &Path) -> bool {
        let Some(root) = path.to_str().and_then(|path| path.get(..3)) else {
            return false;
        };
        let root: Vec<u16> = root.encode_utf16().chain([0]).collect();
        // GetDriveTypeW's answer for a fixed disk (WinBase.h).
        const DRIVE_FIXED: u32 = 3;
        let kind = unsafe { GetDriveTypeW(root.as_ptr()) };
        kind == DRIVE_FIXED
    }

    /// Whether [process] is this account's with no higher integrity than this helper's: never another account's
    /// console, nor one with more rights. What Windows will not tell is no.
    fn ours(process: HANDLE) -> bool {
        let me = unsafe { GetCurrentProcess() };
        match (
            crate::peer::user_of(process),
            crate::peer::user_of(me),
            integrity(process),
            integrity(me),
        ) {
            (Some(user), Some(own), Some(theirs), Some(mine)) => {
                crate::peer::same_sid(&user, &own) && theirs <= mine
            }
            _ => false,
        }
    }

    /// The integrity level of [process]'s token, as its label's last sub-authority.
    fn integrity(process: HANDLE) -> Option<u32> {
        let mut token: HANDLE = std::ptr::null_mut();
        if unsafe { OpenProcessToken(process, TOKEN_QUERY, &mut token) } == 0 {
            return None;
        }
        let token = unsafe { OwnedHandle::from_raw_handle(token as _) };
        let mut size = 0u32;
        let raw = token.as_raw_handle() as HANDLE;
        unsafe {
            GetTokenInformation(raw, TokenIntegrityLevel, std::ptr::null_mut(), 0, &mut size)
        };
        if size == 0 {
            return None;
        }
        let mut words = vec![0u64; (size as usize).div_ceil(8)];
        if unsafe {
            GetTokenInformation(
                raw,
                TokenIntegrityLevel,
                words.as_mut_ptr().cast(),
                size,
                &mut size,
            )
        } == 0
        {
            return None;
        }
        let label = unsafe { &*words.as_ptr().cast::<TOKEN_MANDATORY_LABEL>() };
        let sid = label.Label.Sid;
        let count = unsafe { *GetSidSubAuthorityCount(sid) };
        (count > 0).then(|| unsafe { *GetSidSubAuthority(sid, u32::from(count) - 1) })
    }

    /// This helper attached to the agent's console, with its input and its screen; left when dropped.
    struct Attached {
        input: OwnedHandle,
    }

    /// One of the console's own files, CONIN$ or CONOUT$.
    fn console_file(name: &str) -> Option<OwnedHandle> {
        let name: Vec<u16> = name.encode_utf16().chain([0]).collect();
        let handle = unsafe {
            CreateFileW(
                name.as_ptr(),
                GENERIC_READ | GENERIC_WRITE,
                FILE_SHARE_READ | FILE_SHARE_WRITE,
                std::ptr::null(),
                OPEN_EXISTING,
                0,
                std::ptr::null_mut(),
            )
        };
        (handle != INVALID_HANDLE_VALUE && !handle.is_null())
            .then(|| unsafe { OwnedHandle::from_raw_handle(handle as _) })
    }

    impl Attached {
        fn to(pid: u32) -> Result<Attached, Refused> {
            unsafe { FreeConsole() };
            if unsafe { AttachConsole(pid) } == 0 {
                return Err(Refused::Console);
            }
            // Ctrl+C in that console must not end the helper between the words and Enter.
            unsafe { SetConsoleCtrlHandler(None, 1) };
            match console_file("CONIN$") {
                Some(input) => Ok(Attached { input }),
                None => {
                    unsafe { FreeConsole() };
                    Err(Refused::Console)
                }
            }
        }

        /// Every process of the console this account's with no higher rights: an elevated program may share a normal
        /// agent's console. A list longer than is read is refused.
        fn everyone_ours(&self) -> Result<(), Refused> {
            let list = || {
                let mut pids = [0u32; MOST_ATTACHED];
                let count =
                    unsafe { GetConsoleProcessList(pids.as_mut_ptr(), MOST_ATTACHED as u32) }
                        as usize;
                (count > 0 && count <= MOST_ATTACHED).then(|| pids[..count].to_vec())
            };
            let pids = list().ok_or(Refused::Console)?;
            let count = pids.len();
            let me = std::process::id();
            let mut muses = 0;
            for &pid in pids[..count].iter().filter(|&&pid| pid != me) {
                let Some((process, _)) = crate::ps::open_process(pid) else {
                    // Ended between the list and now: gone from a new list, it shares nothing.
                    if list().is_some_and(|now| !now.contains(&pid)) {
                        continue;
                    }
                    return Err(Refused::Console);
                };
                let process = process.as_raw_handle() as HANDLE;
                if !ours(process) {
                    return Err(Refused::Console);
                }
                if crate::peer::image_name(process)
                    .to_ascii_lowercase()
                    .starts_with("muse")
                {
                    muses += 1;
                }
            }
            // A second Muse in the same console: which box is whose cannot be told.
            if muses > 1 {
                return Err(Refused::Console);
            }
            Ok(())
        }

        /// What names this console for the one-helper-at-a-time hold: its window, real or the pseudo console's.
        fn key(&self) -> String {
            format!("{:x}", unsafe { GetConsoleWindow() } as usize)
        }
    }

    impl Drop for Attached {
        fn drop(&mut self) {
            unsafe { FreeConsole() };
        }
    }

    struct Agent<'a> {
        console: Attached,
        process: HANDLE,
        /// The console's window when it was held.
        window: String,
        /// How the caller knows it rests.
        rest: &'a Rest,
    }

    impl Agent<'_> {
        fn input_handle(&self) -> HANDLE {
            self.console.input.as_raw_handle() as HANDLE
        }

        /// A reader that takes whole lines with echo (cmd and the like, after the agent ended) is no agent's box.
        fn reads_lines(&self) -> bool {
            let mut mode = 0u32;
            let read = unsafe { GetConsoleMode(self.input_handle(), &mut mode) };
            read == 0 || mode & (ENABLE_LINE_INPUT | ENABLE_ECHO_INPUT) != 0
        }

        /// The visible part of the screen in front now: CONOUT$ is opened again for each read, so a program with a
        /// screen of its own that came to the front is what is read.
        fn shown(&self) -> Option<Shown> {
            let output = console_file("CONOUT$")?;
            let out = output.as_raw_handle() as HANDLE;
            let mut info: CONSOLE_SCREEN_BUFFER_INFO = unsafe { std::mem::zeroed() };
            if unsafe { GetConsoleScreenBufferInfo(out, &mut info) } == 0 {
                return None;
            }
            let window = info.srWindow;
            let width = usize::try_from(window.Right - window.Left + 1).ok()?;
            let height = usize::try_from(window.Bottom - window.Top + 1).ok()?;
            if width == 0 || height == 0 || width > MOST_CELLS || height > MOST_CELLS {
                return None;
            }
            let mut cells: Vec<CHAR_INFO> = vec![unsafe { std::mem::zeroed() }; width * height];
            let mut region = SMALL_RECT { ..window };
            let size = COORD {
                X: width as i16,
                Y: height as i16,
            };
            if unsafe {
                ReadConsoleOutputW(
                    out,
                    cells.as_mut_ptr(),
                    size,
                    COORD { X: 0, Y: 0 },
                    &mut region,
                )
            } == 0
            {
                return None;
            }
            let row = usize::try_from(info.dwCursorPosition.Y - window.Top).ok()?;
            let cell = usize::try_from(info.dwCursorPosition.X - window.Left).ok()?;
            if row >= height || cell >= width {
                return None;
            }
            let mut column = cell;
            let rows = cells
                .chunks(width)
                .enumerate()
                .map(|(at, line)| {
                    let mut units = Vec::with_capacity(width);
                    for (x, c) in line.iter().enumerate() {
                        // The second cell of a wide letter holds it again.
                        if c.Attributes & COMMON_LVB_TRAILING_BYTE != 0 {
                            if at == row && x < cell {
                                column -= 1;
                            }
                            continue;
                        }
                        units.push(unsafe { c.Char.UnicodeChar });
                    }
                    String::from_utf16_lossy(&units)
                })
                .collect();
            let mut cursor: CONSOLE_CURSOR_INFO = unsafe { std::mem::zeroed() };
            if unsafe { GetConsoleCursorInfo(out, &mut cursor) } == 0 {
                return None;
            }
            Some(Shown {
                columns: width,
                rows,
                cursor: (row, column),
                cursor_shown: cursor.bVisible != 0,
            })
        }

        fn keys(&self, keys: impl Iterator<Item = Key>) -> bool {
            let records: Vec<INPUT_RECORD> = keys
                .flat_map(|key| {
                    [1, 0].map(|down| INPUT_RECORD {
                        EventType: KEY_EVENT as u16,
                        Event: INPUT_RECORD_0 {
                            KeyEvent: KEY_EVENT_RECORD {
                                bKeyDown: down,
                                wRepeatCount: 1,
                                wVirtualKeyCode: key.code,
                                wVirtualScanCode: key.scan,
                                uChar: KEY_EVENT_RECORD_0 {
                                    UnicodeChar: key.unit,
                                },
                                dwControlKeyState: if key.shift { SHIFT_PRESSED } else { 0 },
                            },
                        },
                    })
                })
                .collect();
            let mut written = 0u32;
            let ok = unsafe {
                WriteConsoleInputW(
                    self.input_handle(),
                    records.as_ptr(),
                    records.len() as u32,
                    &mut written,
                )
            };
            ok != 0 && written as usize == records.len()
        }
    }

    impl Console for Agent<'_> {
        fn input(&mut self) -> Result<String, Refused> {
            if self.reads_lines() {
                return Err(Refused::Unread);
            }
            let shown = self.shown().ok_or(Refused::Unread)?;
            match self.rest {
                Rest::Record { .. } => muse_box(&shown),
                Rest::Welcome => fresh_muse_box(&shown),
            }
        }

        fn held(&mut self) -> Option<String> {
            if self.reads_lines() {
                return None;
            }
            box_holds(&self.shown()?)
        }

        fn write(&mut self, words: &str) -> bool {
            self.keys(words.encode_utf16().map(key_of))
        }

        fn enter(&mut self) -> bool {
            self.keys([key_by(VK_RETURN, 0x0d)].into_iter())
        }

        fn back(&mut self, times: usize) -> bool {
            self.keys(std::iter::repeat_n(key_by(VK_BACK, 0x08), times))
        }

        fn spaced(&mut self) -> bool {
            let above = match self.rest {
                Rest::Record { .. } => ready_above,
                Rest::Welcome => welcome_above,
            };
            !self.reads_lines() && self.shown().is_some_and(|shown| one_space(&shown, above))
        }

        fn waiting(&mut self) -> usize {
            let mut keys = 0u32;
            unsafe { GetNumberOfConsoleInputEvents(self.input_handle(), &mut keys) };
            // Each letter goes down and up.
            keys.div_ceil(2) as usize
        }

        fn alive(&mut self) -> bool {
            // The process last, nearest the key.
            self.console.everyone_ours().is_ok()
                && self.console.key() == self.window
                && !crate::ps::process_exited(self.process, true)
        }

        fn fits(&mut self, words: &str) -> Result<(), Refused> {
            let shown = self.shown().ok_or(Refused::Unread)?;
            room_for(&shown, words)
        }

        /// With no record, the welcome read at each look holds its place: a prompt of the person's shows above the box.
        fn record_still(&mut self) -> Result<(), Refused> {
            let Rest::Record {
                record,
                length,
                written,
            } = self.rest
            else {
                return Ok(());
            };
            if !on_this_computer(record) {
                return Err(Refused::Unread);
            }
            record_unchanged(record, *length, *written, std::time::SystemTime::now())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn clean_takes_out_what_a_terminal_reads_as_keys() {
        assert_eq!(clean("hello\u{1b}[2J world"), "hello world");
        assert_eq!(clean("a\u{1b}]0;title\u{7}b"), "ab");
        assert_eq!(clean("a\u{1b}]8;;http://x\u{1b}\\b"), "ab");
        assert_eq!(clean("run it\u{3}\u{4}\u{7f}\u{9b}now"), "run itnow");
        assert_eq!(clean("one\r\ntwo\tthree\u{2028}four"), "one two three four");
        assert_eq!(clean("  spaced   out  \n"), "spaced out");
        assert_eq!(clean("pay \u{202e}001\u{202c} now"), "pay 001 now");
        // Nothing unseen that could carry hidden words; the joiners of emoji stay.
        assert_eq!(clean("a\u{200b}b\u{2060}c\u{feff}d\u{ad}e"), "abcde");
        assert_eq!(clean("ok\u{e0049}\u{e0067}\u{e006e}"), "ok");
        assert_eq!(clean("ok\u{e0100}"), "ok");
        assert_eq!(clean("👩\u{200d}💻"), "👩\u{200d}💻");
        assert_eq!(clean("Gửi cho Muse nhé"), "Gửi cho Muse nhé");
        assert_eq!(clean("\u{1b}[A\u{1b}[B\r"), "");
    }

    #[test]
    fn words_are_never_cut_and_never_empty() {
        // More than 4 KB, or no UTF-8: wrong use, nothing typed.
        assert_eq!(words_of("é".repeat(2_049).as_bytes()), None);
        assert_eq!(words_of(b"\xff\xfe"), None);
        assert_eq!(
            words_of("é".repeat(2_048).as_bytes()),
            Some(Ok("é".repeat(2_048)))
        );
        assert_eq!(words_of(b"\x1b[2J\r\n"), Some(Err(Refused::Empty)));
        assert_eq!(words_of(b""), Some(Err(Refused::Empty)));
        assert_eq!(
            words_of(b"Look at the tests"),
            Some(Ok("Look at the tests".into()))
        );
    }

    #[test]
    fn types_only_into_that_very_process() {
        let muse = |start, image| Some(Seen { start, image });
        assert_eq!(
            same_process(
                muse("w:133", r"C:\Users\a\.local\bin\muse.exe"),
                "w:133",
                "muse.exe"
            ),
            Ok(())
        );
        assert_eq!(
            same_process(muse("w:133", r"C:\x\MUSE.EXE"), "w:133", "muse.exe"),
            Ok(())
        );
        // The pid was used again, by Muse or by anything.
        assert_eq!(
            same_process(muse("w:134", r"C:\x\muse.exe"), "w:133", "muse.exe"),
            Err(Refused::Gone)
        );
        assert_eq!(
            same_process(
                muse("w:133", r"C:\Windows\System32\cmd.exe"),
                "w:133",
                "muse.exe"
            ),
            Err(Refused::Gone)
        );
        assert_eq!(same_process(None, "w:133", "muse.exe"), Err(Refused::Gone));
        // A start that could not be read is no match, whatever was asked.
        assert_eq!(
            same_process(muse("", r"C:\x\muse.exe"), "", "muse.exe"),
            Err(Refused::Gone)
        );
    }

    #[test]
    fn a_message_is_typed_once_and_given_back_where_it_was_not() {
        let dir = std::env::temp_dir().join(format!("harness-typed-{}", uuid::Uuid::new_v4()));
        let typed = Typed::new(&dir);
        typed.claim("m1").unwrap().keep().unwrap();
        assert_eq!(typed.claim("m1").err(), Some(Refused::Again));
        // Being typed: a second helper at the same time types nothing.
        let first = typed.claim("m2").unwrap();
        assert_eq!(typed.claim("m2").err(), Some(Refused::Again));
        // Not typed after all (the box was not empty): it may be typed later.
        drop(first);
        typed.claim("m2").unwrap().keep().unwrap();
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn keeps_the_newest_two_hundred() {
        let dir = std::env::temp_dir().join(format!("harness-typed-{}", uuid::Uuid::new_v4()));
        let typed = Typed::new(&dir);
        for n in 0..KEPT + 5 {
            typed.claim(&format!("m{n}")).unwrap().keep().unwrap();
        }
        assert_eq!(fs::read_dir(&dir).unwrap().count(), KEPT);
        // The newest is never the one taken out.
        assert_eq!(
            typed.claim(&format!("m{}", KEPT + 4)).err(),
            Some(Refused::Again)
        );
        fs::remove_dir_all(&dir).unwrap();
    }

    /// A console that shows what was written, and what the person types beside it.
    struct Screen {
        box_: Option<String>,
        typed_beside: Option<&'static str>,
        takes: bool,
        entered: bool,
        written: Vec<String>,
        /// How many more times it answers that the process runs.
        lives: usize,
        /// When the words went in, and when the box was looked at after them.
        wrote_at: Option<Instant>,
        looked_after: Vec<Instant>,
        /// What the box shows after Enter: emptied where None (Muse takes an Enter too soon after the words as a
        /// line break, and the words stay).
        after_enter: Option<Result<String, Refused>>,
        /// What stands in the box while a turn runs after Enter, look by look (the last one from then on).
        held_after: Vec<Option<String>>,
        /// What was done, in order: looks, keys, Enter.
        done: Vec<&'static str>,
        /// Whether the screen can show [words] back.
        fits: Result<(), Refused>,
        /// What the session's record answers, call by call (the last one from then on).
        record: Vec<Result<(), Refused>>,
        /// The watchdog's answer had it cut the helper short as Enter went.
        progress: Option<Arc<Progress>>,
        cut_at_enter: Option<Refused>,
        /// Letters of ours the box shows each 25 ms after the keys, as Muse draws them whatever the looks (all at
        /// once where 0), up to [stops_at].
        pace: usize,
        stops_at: Option<usize>,
        /// Our words waiting to be shown.
        coming: Vec<char>,
        /// How long the keys take to go in.
        slow_keys: Duration,
        enter_takes: bool,
        entered_at: Option<Instant>,
        /// When the box first showed all of our words.
        whole_at: Option<Instant>,
        /// What the person types 100 ms after our words stood whole, before Enter.
        typed_late: Option<&'static str>,
        /// What the box showed when the last keys went.
        drawn_before: usize,
        /// The spaces and Backspaces it was given, not shown yet, and how many spaces stand in the box.
        single: Vec<bool>,
        spaces: usize,
        single_at: Option<Instant>,
        /// How long it takes to show one; never where None.
        single_shows: Option<Duration>,
        /// What its box answers once a space went: something else came up at that very moment.
        else_on_space: Option<Refused>,
        /// How long it takes to read a letter, one after the other, and to draw it after that.
        reads: Duration,
        draws: Duration,
        /// When each letter written is read; and the most that ever stood unread as more were written.
        read_at: Vec<Instant>,
        most_waiting: usize,
        /// How many times more came only after all before them were read.
        ran_dry: usize,
        /// How many Backspaces came after the words, and what they leave in the box, if anything.
        backs: usize,
        back_leaves: Option<&'static str>,
        /// The answers that Muse runs that take [stall], counted from 0.
        stalls: std::ops::Range<usize>,
        stall: Duration,
        asked_alive: usize,
        /// The looks after the words, counted from 0, at which its box cannot be read: a question over it, or half drawn.
        hides: std::ops::Range<usize>,
        hidden: bool,
        /// After how many of our writes another's keys stand in its queue, and stay.
        theirs_after: usize,
        /// When it was last looked at, and how old that look was as each key went.
        looked_at: Option<Instant>,
        ages: Vec<(&'static str, Duration)>,
    }
    impl Screen {
        fn key(&mut self, what: &'static str) {
            self.done.push(what);
            let age = self.looked_at.map_or(Duration::MAX, |at| at.elapsed());
            self.ages.push((what, age));
        }
        fn settle(&mut self) {
            if let (Some(at), Some(shows)) = (self.single_at, self.single_shows)
                && at.elapsed() >= shows
            {
                for space in self.single.drain(..) {
                    self.spaces = if space {
                        self.spaces + 1
                    } else {
                        self.spaces.saturating_sub(1)
                    };
                }
            }
        }
    }
    impl Console for Screen {
        fn input(&mut self) -> Result<String, Refused> {
            self.done.push("look");
            self.looked_at = Some(Instant::now());
            self.settle();
            if let (Some(why), true) = (self.else_on_space, self.single_at.is_some()) {
                return Err(why);
            }
            // An empty box with its cursor one cell on is not known to be empty.
            if self.spaces > 0 && self.wrote_at.is_none() {
                return Err(Refused::Unread);
            }
            if self.wrote_at.is_some() {
                self.hidden = self.hides.contains(&self.looked_after.len());
                self.looked_after.push(Instant::now());
                assert!(self.looked_after.len() < 5_000, "looks without end");
            }
            if self.hidden {
                return Err(Refused::Unread);
            }
            if let (true, Some(after)) = (self.entered, &self.after_enter) {
                return after.clone();
            }
            let shown = self.box_.as_ref().map_or(0, |b| b.chars().count());
            let most = self.stops_at.unwrap_or(usize::MAX).saturating_sub(shown);
            let drawn = self.wrote_at.map_or(0, |at| {
                self.drawn_before + (at.elapsed().as_millis() / 25) as usize * self.pace.max(1)
            });
            let more = if self.pace == 0 {
                self.coming.len()
            } else {
                drawn.saturating_sub(shown)
            };
            let drawn = |at: &&Instant| **at + self.draws <= Instant::now();
            let undrawn = self.read_at.len() - self.read_at.iter().filter(drawn).count();
            let more = more
                .min(most)
                .min(self.coming.len().saturating_sub(undrawn));
            if let Some(box_) = &mut self.box_ {
                box_.extend(self.coming.drain(..more));
                if self.coming.is_empty() && self.wrote_at.is_some() && self.whole_at.is_none() {
                    self.whole_at = Some(Instant::now());
                }
            }
            if let (Some(at), Some(theirs), Some(box_)) =
                (self.whole_at, self.typed_late, &mut self.box_)
                && at.elapsed() >= Duration::from_millis(100)
            {
                box_.push_str(theirs);
                self.typed_late = None;
            }
            self.box_.clone().ok_or(Refused::Unread)
        }
        fn held(&mut self) -> Option<String> {
            match &self.after_enter {
                Some(Ok(box_)) => Some(box_.clone()),
                Some(Err(Refused::Working)) if self.held_after.len() > 1 => {
                    self.held_after.remove(0)
                }
                Some(Err(Refused::Working)) => self.held_after[0].clone(),
                _ => None,
            }
        }
        fn back(&mut self, times: usize) -> bool {
            self.done.push("back");
            if self.wrote_at.is_some() {
                self.backs = times;
                self.coming.clear();
                self.stops_at = None;
                self.box_ = Some(self.back_leaves.unwrap_or("").to_string());
                return true;
            }
            self.single.push(false);
            self.single_at = Some(Instant::now());
            true
        }
        fn spaced(&mut self) -> bool {
            self.looked_at = Some(Instant::now());
            self.settle();
            self.spaces == 1 && self.else_on_space.is_none() && self.box_.as_deref() == Some("")
        }
        fn waiting(&mut self) -> usize {
            let now = Instant::now();
            let theirs = if self.written.len() >= self.theirs_after {
                PIECE
            } else {
                0
            };
            theirs + self.read_at.iter().filter(|at| **at > now).count()
        }
        fn write(&mut self, words: &str) -> bool {
            if words == " " && self.wrote_at.is_none() {
                self.key("space");
                self.single.push(true);
                self.single_at = Some(Instant::now());
                return true;
            }
            self.key("keys");
            assert!(!self.hidden, "a key went after a look that saw no box");
            std::thread::sleep(self.slow_keys);
            self.wrote_at = Some(Instant::now());
            self.drawn_before = self.box_.as_ref().map_or(0, |b| b.chars().count());
            self.whole_at = None;
            if !self.written.is_empty() && self.waiting() == 0 {
                self.ran_dry += 1;
            }
            self.written.push(words.into());
            self.coming
                .extend(words.chars().chain(self.typed_beside.unwrap_or("").chars()));
            for _ in words.chars() {
                let from = self
                    .read_at
                    .last()
                    .map_or(Instant::now(), |last| (*last).max(Instant::now()));
                self.read_at.push(from + self.reads);
            }
            self.most_waiting = self.most_waiting.max(self.waiting());
            self.takes
        }
        fn enter(&mut self) -> bool {
            self.key("enter");
            if !self.enter_takes {
                return false;
            }
            self.entered = true;
            self.entered_at = Some(Instant::now());
            self.cut_at_enter = self.progress.as_ref().map(|progress| progress.cut_short());
            if self.after_enter.is_none() {
                self.box_ = Some(String::new());
            }
            true
        }
        fn alive(&mut self) -> bool {
            self.done.push("alive");
            if self.stalls.contains(&self.asked_alive) {
                std::thread::sleep(self.stall);
            }
            self.asked_alive += 1;
            self.lives = self.lives.saturating_sub(1);
            self.lives > 0
        }
        fn fits(&mut self, _words: &str) -> Result<(), Refused> {
            self.fits
        }
        fn record_still(&mut self) -> Result<(), Refused> {
            self.done.push("record");
            if self.record.len() > 1 {
                self.record.remove(0)
            } else {
                self.record[0]
            }
        }
    }
    fn screen(box_: Option<&str>) -> Screen {
        Screen {
            box_: box_.map(str::to_string),
            typed_beside: None,
            takes: true,
            entered: false,
            written: vec![],
            lives: usize::MAX,
            wrote_at: None,
            looked_after: vec![],
            after_enter: None,
            held_after: vec![Some(String::new())],
            done: vec![],
            fits: Ok(()),
            record: vec![Ok(())],
            progress: None,
            cut_at_enter: None,
            pace: 0,
            stops_at: None,
            coming: vec![],
            slow_keys: Duration::ZERO,
            enter_takes: true,
            entered_at: None,
            whole_at: None,
            typed_late: None,
            drawn_before: 0,
            single: vec![],
            spaces: 0,
            single_at: None,
            single_shows: Some(Duration::ZERO),
            else_on_space: None,
            reads: Duration::ZERO,
            draws: Duration::ZERO,
            read_at: vec![],
            most_waiting: 0,
            ran_dry: 0,
            backs: 0,
            back_leaves: None,
            stalls: 0..0,
            stall: Duration::from_millis(900),
            asked_alive: 0,
            hides: 0..0,
            hidden: false,
            theirs_after: usize::MAX,
            looked_at: None,
            ages: vec![],
        }
    }
    fn place() -> (Typed, PathBuf) {
        let dir = std::env::temp_dir().join(format!("harness-typed-{}", uuid::Uuid::new_v4()));
        (Typed::new(&dir), dir)
    }
    fn soon() -> Instant {
        Instant::now() + Duration::from_secs(20) - MARGIN
    }

    #[cfg(windows)]
    #[test]
    fn each_letter_goes_as_the_key_that_types_it() {
        use super::windows::{Key, key_by, key_of};
        let unit = |c: char| c.encode_utf16(&mut [0; 2])[0];
        let a = key_of(unit('a'));
        assert!(
            a.code == 0x41 && a.scan != 0 && !a.shift && a.unit == unit('a'),
            "{a:?}"
        );
        let capital = key_of(unit('A'));
        assert!(capital.code == 0x41 && capital.shift, "{capital:?}");
        assert_eq!(key_of(unit(' ')).code, 0x20);
        // No key types half an emoji: it comes as typed Unicode.
        let half = '😀'.encode_utf16(&mut [0; 2])[0];
        assert_eq!(
            key_of(half),
            Key {
                code: 0xe7,
                scan: 0,
                shift: false,
                unit: half
            }
        );
        let enter = key_by(0x0d, 13);
        assert!(
            enter.code == 0x0d && enter.scan != 0 && enter.unit == 13,
            "{enter:?}"
        );
    }

    #[test]
    fn enter_waits_for_the_agent_to_take_the_words_as_typed_not_pasted() {
        let (typed, dir) = place();
        let mut it = screen(Some(""));
        assert_eq!(
            type_into(&mut it, "run the tests", || typed.claim("m1"), soon()),
            Ok(())
        );
        assert!(it.entered_at.unwrap() >= it.whole_at.unwrap() + SETTLE);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn words_still_in_the_box_after_enter_were_not_sent() {
        let (typed, dir) = place();
        let mut it = Screen {
            after_enter: Some(Ok("run the tests".into())),
            ..screen(Some(""))
        };
        assert_eq!(
            type_into(&mut it, "run the tests", || typed.claim("m1"), soon()),
            Err(Refused::Left)
        );
        assert!(it.entered);
        assert_eq!(typed.claim("m1").err(), Some(Refused::Again));
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_turn_after_enter_with_our_words_still_in_the_box_is_not_sent() {
        let (typed, dir) = place();
        // As recorded: another's turn, and the words in the box under it.
        let running = muse("windows-draft-while-running");
        let words = "a draft during the turn";
        assert_eq!(muse_box(&running), Err(Refused::Working));
        assert_eq!(box_holds(&running).as_deref(), Some(words));
        assert_eq!(
            box_holds(&muse("windows-turn-running")).as_deref(),
            Some("")
        );
        assert_eq!(box_holds(&muse("windows-sandbox-question")), None);
        let held = |all: &[Option<&str>]| all.iter().map(|one| one.map(str::to_string)).collect();
        for (id, after, answer) in [
            ("whole", held(&[Some(words)]), Err(Refused::Left)),
            (
                "wrapped",
                held(&[Some("a draft during  the turn")]),
                Err(Refused::Left),
            ),
            (
                "with more",
                held(&[Some("a draft during the turn, and more")]),
                Err(Refused::Mixed),
            ),
            ("untold", held(&[None]), Err(Refused::Unconfirmed)),
            // Drawn only then: the turn shows before the box empties.
            (
                "gone later",
                held(&[Some(words), None, Some(words), Some("")]),
                Ok(()),
            ),
            // The person's own next words, typed since.
            ("others", held(&[Some("something else")]), Ok(())),
        ] {
            let mut it = Screen {
                after_enter: Some(Err(Refused::Working)),
                held_after: after,
                ..screen(Some(""))
            };
            let result = type_into(&mut it, words, || typed.claim(id), soon());
            assert_eq!(result, answer, "{id}");
            assert_eq!(typed.claim(id).err(), Some(Refused::Again), "{id}");
        }
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_message_is_taken_before_the_last_look_and_the_keys_follow_it() {
        let (typed, dir) = place();
        // The claim's disk work comes before the console is touched, never between the look and the keys.
        let mut it = screen(Some(""));
        let done = std::rc::Rc::new(std::cell::Cell::new(0));
        let seen = std::rc::Rc::clone(&done);
        let result = type_into(
            &mut it,
            "run the tests",
            || {
                seen.set(1);
                typed.claim("m1")
            },
            soon(),
        );
        assert_eq!(result, Ok(()));
        assert_eq!(done.get(), 1);
        let keys = it.done.iter().position(|d| *d == "keys").unwrap();
        let enter = it.done.iter().position(|d| *d == "enter").unwrap();
        // The record first, then the process nearest the key; both again after the space and before Enter.
        assert_eq!(
            &it.done[..=keys],
            &[
                "look", "record", "alive", "space", "record", "alive", "keys"
            ]
        );
        assert_eq!(&it.done[enter - 2..=enter], &["record", "alive", "enter"]);
        // Refused after the claim, the message is given back.
        let mut busy = screen(Some("half a draft"));
        assert_eq!(
            type_into(&mut busy, "run the tests", || typed.claim("m3"), soon()),
            Err(Refused::Busy)
        );
        assert!(typed.claim("m3").is_ok());
        // A message typed before is answered so before the screen is looked at.
        let mut again = screen(Some("half a draft"));
        assert_eq!(
            type_into(&mut again, "run the tests", || typed.claim("m1"), soon()),
            Err(Refused::Again)
        );
        assert!(again.done.is_empty());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn after_enter_only_an_empty_box_or_a_turn_is_sent() {
        let (typed, dir) = place();
        let mut turn = Screen {
            after_enter: Some(Err(Refused::Working)),
            ..screen(Some(""))
        };
        assert_eq!(
            type_into(&mut turn, "run the tests", || typed.claim("m1"), soon()),
            Ok(())
        );
        // Other words, or a screen that cannot be read: it may have gone; never typed again, and said so.
        for after in [Ok("something else".to_string()), Err(Refused::Unread)] {
            let mut it = Screen {
                after_enter: Some(after.clone()),
                ..screen(Some(""))
            };
            let id = format!("{after:?}");
            assert_eq!(
                type_into(&mut it, "run the tests", || typed.claim(&id), soon()),
                Err(Refused::Unconfirmed)
            );
            assert_eq!(typed.claim(&id).err(), Some(Refused::Again));
        }
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn words_the_screen_cannot_show_back_are_refused_before_any_key() {
        let (typed, dir) = place();
        let mut it = Screen {
            fits: Err(Refused::Unread),
            ..screen(Some(""))
        };
        assert_eq!(
            type_into(&mut it, "run the tests", || typed.claim("m1"), soon()),
            Err(Refused::Unread)
        );
        assert!(it.written.is_empty());
        assert!(typed.claim("m1").is_ok());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_helper_cut_short_gives_back_what_it_never_began_and_never_says_failed_after_enter() {
        let (typed, dir) = place();
        // Cut short with the message taken and no key gone: given back, and no key may follow.
        let claimed = typed.claim("m1").unwrap();
        assert_eq!(typed.progress().cut_short(), Refused::Late);
        assert_eq!(claimed.keep().err(), Some(Refused::Failed));
        assert!(typed.claim("m1").is_ok());
        // Cut short after the keys: part of the words may stand in the box, or all of them; the id stays taken.
        let kept = typed.claim("m2").unwrap().keep().unwrap();
        assert_eq!(typed.progress().cut_short(), Refused::Part);
        kept.whole();
        assert_eq!(typed.progress().cut_short(), Refused::Left);
        assert_eq!(typed.claim("m2").err(), Some(Refused::Again));
        // Cut short once Enter went: it may have gone.
        kept.entering();
        assert_eq!(typed.progress().cut_short(), Refused::Unconfirmed);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_record_moved_since_the_caller_read_it_is_a_turn_and_is_asked_right_before_the_keys() {
        let (typed, dir) = place();
        let mut moved = Screen {
            record: vec![Err(Refused::Working)],
            ..screen(Some(""))
        };
        assert_eq!(
            type_into(&mut moved, "run the tests", || typed.claim("m1"), soon()),
            Err(Refused::Working)
        );
        assert!(moved.written.is_empty());
        assert!(typed.claim("m1").is_ok());
        let mut it = screen(Some(""));
        assert_eq!(
            type_into(&mut it, "run the tests", || typed.claim("m2"), soon()),
            Ok(())
        );
        assert!(it.done.contains(&"keys"));
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn the_record_is_still_only_as_the_caller_read_it_and_a_second_old() {
        let dir = std::env::temp_dir().join(format!("harness-record-{}", uuid::Uuid::new_v4()));
        fs::create_dir_all(&dir).unwrap();
        let record = dir.join("session.jsonl");
        fs::write(&record, "{\"made\":\"up\"}\n").unwrap();
        let written = fs::metadata(&record).unwrap().modified().unwrap();
        let ms = filetime(written).unwrap();
        let later = |by: u64| written + Duration::from_millis(by);
        assert_eq!(record_unchanged(&record, 14, ms, later(1_500)), Ok(()));
        // Written less than a second ago: it may still grow.
        assert_eq!(
            record_unchanged(&record, 14, ms, later(500)),
            Err(Refused::Working)
        );
        // Another length, or another last write (rewritten at the same length).
        assert_eq!(
            record_unchanged(&record, 13, ms, later(1_500)),
            Err(Refused::Working)
        );
        assert_eq!(
            record_unchanged(&record, 14, ms - 1, later(1_500)),
            Err(Refused::Working)
        );
        // None, a folder, a link: nothing to read.
        assert_eq!(
            record_unchanged(&dir.join("none.jsonl"), 14, ms, later(1_500)),
            Err(Refused::Unread)
        );
        assert_eq!(
            record_unchanged(&dir, 0, ms, later(1_500)),
            Err(Refused::Unread)
        );
        #[cfg(unix)]
        {
            let link = dir.join("link.jsonl");
            std::os::unix::fs::symlink(&record, &link).unwrap();
            assert_eq!(
                record_unchanged(&link, 14, ms, later(1_500)),
                Err(Refused::Unread)
            );
        }
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn long_words_go_whole_as_long_as_the_box_goes_on_filling() {
        let (typed, dir) = place();
        // A letter a look: about three seconds for these.
        let words = "a".repeat(120);
        let mut it = Screen {
            pace: 1,
            ..screen(Some(""))
        };
        assert_eq!(
            type_into(&mut it, &words, || typed.claim("m1"), soon()),
            Ok(())
        );
        assert!(it.entered);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn words_that_stop_showing_are_taken_back_out_of_a_box_that_surely_is_muses() {
        let (typed, dir) = place();
        let words = "run the tests now";
        let stops = || Screen {
            pace: 1,
            stops_at: Some(10),
            ..screen(Some(""))
        };
        let mut it = stops();
        let began = Instant::now();
        assert_eq!(
            type_into(&mut it, words, || typed.claim("m1"), soon()),
            Err(Refused::Late)
        );
        // Ended by the standstill, long before the time kept for the whole runs out.
        assert!(!it.entered && began.elapsed() < Duration::from_secs(10));
        // Each letter written and the space before them; nothing is left, and the message may come again.
        let written = it.written.concat().chars().count();
        assert!(written > 10 && it.backs == written + 1);
        assert!(typed.claim("m1").is_ok());
        // Not at rest any more, or not emptied by it: said so, and never typed again.
        let mut turn = Screen {
            record: vec![Ok(()), Ok(()), Ok(()), Err(Refused::Working)],
            ..stops()
        };
        let mut stays = Screen {
            back_leaves: Some("ru"),
            ..stops()
        };
        for (it, backs, id) in [(&mut turn, false, "m2"), (&mut stays, true, "m3")] {
            assert_eq!(
                type_into(it, words, || typed.claim(id), soon()),
                Err(Refused::Part)
            );
            assert!((it.backs > 0) == backs && !it.entered);
            assert_eq!(typed.claim(id).err(), Some(Refused::Again));
        }
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn words_never_shown_are_not_told_as_left() {
        let (typed, dir) = place();
        let mut it = Screen {
            pace: 1,
            stops_at: Some(0),
            ..screen(Some(""))
        };
        assert_eq!(
            type_into(&mut it, "run the tests", || typed.claim("m1"), soon()),
            Err(Refused::Failed)
        );
        assert!(!it.entered);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn words_too_long_for_the_time_or_the_box_are_refused_before_any_key() {
        let (typed, dir) = place();
        let mut it = screen(Some(""));
        assert_eq!(
            type_into(&mut it, &"a ".repeat(1_000), || typed.claim("m1"), soon()),
            Err(Refused::Long)
        );
        let mut small = Screen {
            fits: Err(Refused::Long),
            ..screen(Some(""))
        };
        assert_eq!(
            type_into(&mut small, "run the tests", || typed.claim("m1"), soon()),
            Err(Refused::Long)
        );
        assert!(it.written.is_empty() && small.written.is_empty());
        assert!(typed.claim("m1").is_ok());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn an_enter_the_console_refused_leaves_the_words_in_the_box() {
        let (typed, dir) = place();
        let mut it = Screen {
            enter_takes: false,
            ..screen(Some(""))
        };
        assert_eq!(
            type_into(&mut it, "run the tests", || typed.claim("m1"), soon()),
            Err(Refused::Left)
        );
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_person_typing_in_the_wait_before_enter_keeps_it_back() {
        let (typed, dir) = place();
        let mut it = Screen {
            typed_late: Some("x"),
            ..screen(Some(""))
        };
        assert_eq!(
            type_into(&mut it, "run the tests", || typed.claim("m1"), soon()),
            Err(Refused::Mixed)
        );
        assert!(!it.entered);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn long_words_go_in_pieces_each_after_the_last_shows_and_the_record_and_muse_hold() {
        let (typed, dir) = place();
        let words = vec!["abcdefghi"; 15].join(" ");
        let mut it = screen(Some(""));
        assert_eq!(
            type_into(&mut it, &words, || typed.claim("m1"), soon()),
            Ok(())
        );
        assert_eq!(it.written.concat(), words);
        assert!(
            it.written.len() > 1
                && it
                    .written
                    .iter()
                    .all(|piece| piece.chars().count() <= PIECE)
        );
        // Before each piece: the record, then Muse.
        let keys: Vec<usize> = (0..it.done.len())
            .filter(|&at| it.done[at] == "keys")
            .collect();
        for at in keys {
            assert_eq!(&it.done[at - 2..at], &["record", "alive"]);
        }
        // A turn begun after the first piece: nothing more goes, no Enter.
        let mut moved = Screen {
            record: vec![Ok(()), Ok(()), Err(Refused::Working)],
            ..screen(Some(""))
        };
        assert_eq!(
            type_into(&mut moved, &words, || typed.claim("m2"), soon()),
            Err(Refused::Part)
        );
        assert!(moved.written.len() == 1 && !moved.entered);
        fs::remove_dir_all(&dir).unwrap();
    }

    // Something may come up in Muse between a look and a key, and no record need tell of it.
    #[test]
    fn no_key_goes_on_a_look_that_grew_old_while_muse_was_asked_after() {
        // Muse asked after before the space, each piece and Enter: slow once, it is looked at again and all goes.
        let words = vec!["abcdefghi"; 3].join(" ");
        let (typed, dir) = place();
        let mut quick = screen(Some(""));
        let result = type_into(&mut quick, &words, || typed.claim("quick"), soon());
        assert_eq!(result, Ok(()));
        assert!(quick.written.len() > 1 && quick.asked_alive == quick.written.len() + 2);
        std::thread::scope(|all| {
            for slow in 0..quick.asked_alive {
                // As each helper: a watch of its own.
                let (typed, words) = (Typed::new(&dir), &words);
                all.spawn(move || {
                    let mut it = Screen {
                        stalls: slow..slow + 1,
                        ..screen(Some(""))
                    };
                    let id = slow.to_string();
                    let result = type_into(&mut it, words, || typed.claim(&id), soon());
                    assert_eq!(result, Ok(()), "{slow}");
                    assert_eq!(it.written.concat(), *words, "{slow}");
                    let old = it.ages.iter().find(|(_, age)| *age >= it.stall);
                    assert_eq!(old, None, "{slow}");
                });
            }
            // Slow from then on: nothing more goes. Before the first letter the message may come again.
            for (from, written, why) in [
                (0, 0, Refused::Late),
                (1, 0, Refused::Late),
                (2, 1, Refused::Part),
                (quick.asked_alive - 1, quick.written.len(), Refused::Left),
            ] {
                let (typed, words) = (Typed::new(&dir), &words);
                all.spawn(move || {
                    let mut it = Screen {
                        stalls: from..usize::MAX,
                        ..screen(Some(""))
                    };
                    let id = format!("from {from}");
                    let result = type_into(&mut it, words, || typed.claim(&id), soon());
                    assert_eq!(result, Err(why), "{from}");
                    assert_eq!((it.written.len(), it.entered), (written, false), "{from}");
                    assert_eq!(typed.claim(&id).is_ok(), why == Refused::Late, "{from}");
                });
            }
        });
        fs::remove_dir_all(&dir).unwrap();
    }

    // The words go only once Muse is seen to read.
    #[test]
    fn a_space_goes_first_and_the_words_only_once_it_shows_with_the_record_and_muse_asked_again() {
        let (typed, dir) = place();
        let mut it = Screen {
            single_shows: Some(Duration::from_millis(120)),
            ..screen(Some(""))
        };
        assert_eq!(
            type_into(&mut it, "run the tests", || typed.claim("m1"), soon()),
            Ok(())
        );
        let at = |what| it.done.iter().position(|d| *d == what).unwrap();
        assert!(at("space") < at("keys"));
        assert_eq!(&it.done[at("keys") - 2..at("keys")], &["record", "alive"]);
        assert_eq!(it.written.concat(), "run the tests");
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn once_something_else_comes_up_as_the_space_goes_nothing_more_does_and_the_message_may_come_again()
     {
        let (typed, dir) = place();
        for why in [Refused::Working, Refused::Unread] {
            let mut it = Screen {
                else_on_space: Some(why),
                ..screen(Some(""))
            };
            assert_eq!(
                type_into(&mut it, "run the tests", || typed.claim("m1"), soon()),
                Err(why)
            );
            assert!(it.written.is_empty() && !it.done.contains(&"back") && !it.entered);
        }
        // A turn begun meanwhile, told by the record alone.
        let mut moved = Screen {
            record: vec![Ok(()), Err(Refused::Working)],
            ..screen(Some(""))
        };
        assert_eq!(
            type_into(&mut moved, "run the tests", || typed.claim("m1"), soon()),
            Err(Refused::Working)
        );
        assert!(moved.written.is_empty());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_space_not_shown_in_time_is_taken_back_and_the_message_may_come_again() {
        let (typed, dir) = place();
        let mut it = Screen {
            single_shows: None,
            ..screen(Some(""))
        };
        assert_eq!(
            type_into(&mut it, "run the tests", || typed.claim("m1"), soon()),
            Err(Refused::Late)
        );
        assert!(it.written.is_empty());
        assert_eq!(it.done.iter().filter(|d| **d == "back").count(), 1);
        // A box that holds a space of an earlier try is emptied first.
        let mut left = Screen {
            spaces: 1,
            ..screen(Some(""))
        };
        assert_eq!(
            type_into(&mut left, "run the tests", || typed.claim("m1"), soon()),
            Ok(())
        );
        let singles: Vec<_> = left
            .done
            .iter()
            .filter(|d| ["space", "back"].contains(d))
            .collect();
        assert_eq!(singles, [&"back", &"space"]);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn no_more_letters_wait_than_muse_reads_in_a_tenth_of_a_second() {
        let (typed, dir) = place();
        let words = "y".repeat(90);
        let sizes = |reads: u64, id: &str| {
            let mut it = Screen {
                reads: Duration::from_millis(reads),
                ..screen(Some(""))
            };
            assert_eq!(
                type_into(&mut it, &words, || typed.claim(id), soon()),
                Ok(())
            );
            assert_eq!(it.written.concat(), words);
            it.written
                .iter()
                .map(|w| w.chars().count())
                .collect::<Vec<_>>()
        };
        // At rest: few at first, whole pieces soon.
        let fast = sizes(0, "m1");
        assert!(
            fast[0] == 4 && fast.len() <= 5 && fast.iter().any(|&n| n > 16),
            "{fast:?}"
        );
        // 30 ms a letter, as with every core busy: never more than would wait 0.12 s.
        let slow = sizes(30, "m2");
        assert!(slow.iter().all(|&n| n <= 4), "{slow:?}");
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn muses_speed_is_told_by_what_it_reads_while_some_wait() {
        let from = Instant::now();
        let at = |ms: u64| from + Duration::from_millis(ms);
        // Nothing read yet.
        assert_eq!(Speed::default().within(IN_LINE), FEW);
        // One letter each 36 ms, the next written as it goes: three in a tenth of a second, however long it goes on.
        let mut slow = Speed::default();
        slow.wrote(3, at(0));
        for letter in 1..50 {
            slow.asked(2, at(36 * letter));
            assert_eq!(slow.within(IN_LINE), 3, "{letter}");
            slow.wrote(1, at(36 * letter));
        }
        // The time with nothing to read is not Muse's: a second later, four letters in 4 ms.
        let mut fast = Speed::default();
        fast.wrote(1, at(0));
        fast.asked(0, at(1));
        fast.wrote(4, at(1_001));
        fast.asked(0, at(1_005));
        assert!(fast.within(IN_LINE) >= PIECE);
        // Quick, then slow: soon few again.
        fast.wrote(3, at(1_005));
        for letter in 1..6 {
            fast.asked(2, at(1_005 + 36 * letter));
            fast.wrote(1, at(1_005 + 36 * letter));
        }
        assert!(fast.within(IN_LINE) <= 4);
    }

    #[test]
    fn the_next_letters_go_while_a_slow_muse_still_reads() {
        let (typed, dir) = place();
        // 36 ms a letter, each drawn 30 ms later, as measured.
        let mut it = Screen {
            reads: Duration::from_millis(36),
            draws: Duration::from_millis(30),
            ..screen(Some(""))
        };
        let words = "y".repeat(60);
        assert_eq!(
            type_into(&mut it, &words, || typed.claim("m1"), soon()),
            Ok(())
        );
        // More goes while some still wait: before, never. Counted, not timed, as a busy computer stretches each pause.
        assert!(
            it.ran_dry * 3 <= it.written.len() * 2,
            "{} of {}",
            it.ran_dry,
            it.written.len()
        );
        // And no more on their way than it reads in a tenth of a second, the first four aside.
        assert!(it.most_waiting <= FEW, "{}", it.most_waiting);
        fs::remove_dir_all(&dir).unwrap();
    }

    // A question may have come up: what a look before it saw counts no more.
    #[test]
    fn no_letter_goes_after_a_look_that_saw_no_box_until_one_sees_it_again() {
        let (_, dir) = place();
        std::thread::scope(|all| {
            for look in 0..20 {
                for stays in [false, true] {
                    let typed = Typed::new(&dir);
                    all.spawn(move || {
                        let mut it = Screen {
                            reads: Duration::from_millis(36),
                            draws: Duration::from_millis(30),
                            hides: look..if stays { usize::MAX } else { look + 1 },
                            ..screen(Some(""))
                        };
                        let id = format!("{look} {stays}");
                        let result =
                            type_into(&mut it, &"y".repeat(40), || typed.claim(&id), soon());
                        let wanted = match it.box_.as_deref() {
                            _ if !stays => Ok(()),
                            // None of ours was ever seen.
                            Some("") => Err(Refused::Failed),
                            _ => Err(Refused::Part),
                        };
                        assert_eq!((result, it.entered), (wanted, !stays), "{id}");
                    });
                }
            }
        });
        fs::remove_dir_all(&dir).unwrap();
    }

    // The person's own keys, which Muse does not read: waited for as long as for ours, and not in one breath.
    #[test]
    fn anothers_keys_that_stay_in_the_queue_end_it() {
        let (typed, dir) = place();
        for (after, why) in [(0, Refused::Late), (1, Refused::Part)] {
            let mut it = Screen {
                theirs_after: after,
                ..screen(Some(""))
            };
            let id = format!("m{after}");
            let result = type_into(&mut it, "run the tests", || typed.claim(&id), soon());
            assert_eq!((result, it.written.len()), (Err(why), after));
            // With nothing of ours there the message may come again.
            assert_eq!(typed.claim(&id).is_ok(), after == 0);
        }
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_muse_killed_while_the_words_go_in_is_gone_not_left() {
        let (typed, dir) = place();
        // The box stops filling as Muse ends.
        let mut stopped = Screen {
            pace: 1,
            stops_at: Some(5),
            lives: 4,
            ..screen(Some(""))
        };
        assert_eq!(
            type_into(&mut stopped, "run the tests", || typed.claim("m1"), soon()),
            Err(Refused::Gone)
        );
        // Its screen shows something else.
        let mut other = Screen {
            typed_beside: Some("x"),
            lives: 3,
            ..screen(Some(""))
        };
        assert_eq!(
            type_into(&mut other, "run the tests", || typed.claim("m2"), soon()),
            Err(Refused::Gone)
        );
        // A turn begun meanwhile, or Enter refused, with Muse still there: left.
        for mut alive in [
            Screen {
                record: vec![Ok(()), Ok(()), Ok(()), Err(Refused::Working)],
                ..screen(Some(""))
            },
            Screen {
                enter_takes: false,
                ..screen(Some(""))
            },
        ] {
            assert_eq!(
                type_into(
                    &mut alive,
                    "run the tests",
                    || typed.claim(&uuid::Uuid::new_v4().to_string()),
                    soon()
                ),
                Err(Refused::Left)
            );
        }
        // Ended between the record and Enter.
        let mut late = Screen {
            lives: 4,
            enter_takes: false,
            ..screen(Some(""))
        };
        assert_eq!(
            type_into(&mut late, "run the tests", || typed.claim("m3"), soon()),
            Err(Refused::Gone)
        );
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_record_moved_after_the_words_keeps_enter_back() {
        let (typed, dir) = place();
        let mut it = Screen {
            record: vec![Ok(()), Ok(()), Ok(()), Err(Refused::Working)],
            ..screen(Some(""))
        };
        assert_eq!(
            type_into(&mut it, "run the tests", || typed.claim("m1"), soon()),
            Err(Refused::Left)
        );
        assert!(!it.written.is_empty() && !it.entered);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn no_record_to_read_is_unread() {
        let (typed, dir) = place();
        let mut it = Screen {
            record: vec![Err(Refused::Unread)],
            ..screen(Some(""))
        };
        assert_eq!(
            type_into(&mut it, "run the tests", || typed.claim("m1"), soon()),
            Err(Refused::Unread)
        );
        assert!(it.written.is_empty());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn enter_goes_only_once_it_is_marked_as_going() {
        let (typed, dir) = place();
        let mut it = Screen {
            progress: Some(typed.progress()),
            ..screen(Some(""))
        };
        assert_eq!(
            type_into(&mut it, "run the tests", || typed.claim("m1"), soon()),
            Ok(())
        );
        assert_eq!(it.cut_at_enter, Some(Refused::Unconfirmed));
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn no_enter_once_the_deadline_has_passed() {
        let (typed, dir) = place();
        // Keys slow to go in: the time kept for after Enter has begun by the time the words stand whole.
        let mut it = Screen {
            slow_keys: Duration::from_millis(1_200),
            ..screen(Some(""))
        };
        // Taken before the clock starts: the disk of a busy computer is none of it.
        let claimed = typed.claim("m1");
        let until = Instant::now() + AFTER_ENTER + SETTLE + FIRST + Duration::from_millis(800);
        assert_eq!(
            type_into(&mut it, "run the tests", || claimed, until),
            Err(Refused::Left)
        );
        assert!(!it.written.is_empty() && !it.entered);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn types_the_words_and_enter_into_an_empty_box() {
        let (typed, dir) = place();
        let mut it = screen(Some(""));
        assert_eq!(
            type_into(&mut it, "run the tests", || typed.claim("m1"), soon()),
            Ok(())
        );
        assert_eq!(
            (it.written.concat().as_str(), it.entered),
            ("run the tests", true)
        );
        // The same message again: nothing.
        let mut again = screen(Some(""));
        assert_eq!(
            type_into(&mut again, "run the tests", || typed.claim("m1"), soon()),
            Err(Refused::Again)
        );
        assert!(again.written.is_empty());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn types_nothing_where_the_box_holds_something_or_cannot_be_read_and_the_message_may_come_again()
     {
        let (typed, dir) = place();
        let mut draft = screen(Some("half a sente"));
        assert_eq!(
            type_into(&mut draft, "hello", || typed.claim("m1"), soon()),
            Err(Refused::Busy)
        );
        let mut unread = screen(None);
        assert_eq!(
            type_into(&mut unread, "hello", || typed.claim("m1"), soon()),
            Err(Refused::Unread)
        );
        assert!(draft.written.is_empty() && unread.written.is_empty());
        // Neither took the message.
        assert!(typed.claim("m1").is_ok());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn no_enter_where_the_person_typed_at_that_moment_and_the_message_is_not_typed_again() {
        let (typed, dir) = place();
        let mut it = Screen {
            typed_beside: Some("x"),
            ..screen(Some(""))
        };
        assert_eq!(
            type_into(&mut it, "hello", || typed.claim("m1"), soon()),
            Err(Refused::Mixed)
        );
        assert!(!it.entered);
        assert_eq!(typed.claim("m1").err(), Some(Refused::Again));
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn a_write_the_console_refused_counts_as_typed() {
        let (typed, dir) = place();
        let mut it = Screen {
            takes: false,
            ..screen(Some(""))
        };
        assert_eq!(
            type_into(&mut it, "hello", || typed.claim("m1"), soon()),
            Err(Refused::Failed)
        );
        assert!(!it.entered);
        assert_eq!(typed.claim("m1").err(), Some(Refused::Again));
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn nothing_is_written_after_the_deadline() {
        let (typed, dir) = place();
        let mut it = screen(Some(""));
        assert_eq!(
            type_into(&mut it, "hello", || typed.claim("m1"), Instant::now()),
            Err(Refused::Unread)
        );
        assert!(it.written.is_empty() && !it.entered);
        assert!(typed.claim("m1").is_ok());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn one_helper_at_a_time_for_a_pid() {
        let (typed, dir) = place();
        let held = typed.hold("console 42").unwrap();
        assert_eq!(typed.hold("console 42").err(), Some(Refused::Working));
        assert!(typed.hold("console 43").is_ok());
        drop(held);
        // Free once dropped. A child another test forks shares the lock until it starts its program, so the test
        // waits for that, bounded; the helper itself starts no child.
        let until = Instant::now() + Duration::from_secs(5);
        while typed.hold("console 42").is_err() && Instant::now() < until {
            std::thread::sleep(Duration::from_millis(10));
        }
        assert!(typed.hold("console 42").is_ok());
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn nothing_goes_once_the_process_has_ended_before_the_words_or_before_enter() {
        let (typed, dir) = place();
        // Ended after the first look: its box still stands on the screen.
        let mut before = Screen {
            lives: 1,
            ..screen(Some(""))
        };
        assert_eq!(
            type_into(&mut before, "hello", || typed.claim("m1"), soon()),
            Err(Refused::Gone)
        );
        assert!(before.written.is_empty());
        assert!(typed.claim("m1").is_ok());
        // Muse ended after the first letters: gone, and no Enter.
        let mut after = Screen {
            lives: 3,
            ..screen(Some(""))
        };
        assert_eq!(
            type_into(&mut after, "hello", || typed.claim("m2"), soon()),
            Err(Refused::Gone)
        );
        assert!(!after.entered);
        assert_eq!(typed.claim("m2").err(), Some(Refused::Again));
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn words_that_begin_with_a_sign_of_the_agent_are_never_typed() {
        let (typed, dir) = place();
        for words in [
            "/clear",
            "!rm -rf build",
            "@notes.md read it",
            "#todo",
            "? help",
            "look at @notes.md",
            "see\t@x",
        ] {
            let mut it = screen(Some(""));
            assert_eq!(
                type_into(&mut it, words, || typed.claim(words), soon()),
                Err(Refused::Command)
            );
            assert!(it.written.is_empty());
        }
        let mut it = screen(Some(""));
        assert_eq!(
            type_into(
                &mut it,
                "mail a@b.c the notes",
                || typed.claim("plain"),
                soon()
            ),
            Ok(())
        );
        let mut it = screen(Some(""));
        assert_eq!(
            type_into(
                &mut it,
                "and/or #12 ok? wow!",
                || typed.claim("plain2"),
                soon()
            ),
            Ok(())
        );
        fs::remove_dir_all(&dir).unwrap();
    }

    /// A screen Muse Code 1.5.5 drew, with made-up words, and what a reader of its box must answer
    /// (tests/muse-screens). The CLI's reader, for macOS and Linux, is asked the same files.
    #[derive(serde::Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Recorded {
        columns: usize,
        rows: Vec<String>,
        cursor: Cursor,
        #[serde(rename = "box")]
        in_box: Answer,
        /// The answer for a Muse never prompted, where it is asked.
        fresh: Option<Answer>,
        #[serde(default)]
        changed: Vec<Changed>,
    }

    /// The screen with some of it changed, and the answers then.
    #[derive(serde::Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Changed {
        why: String,
        #[serde(default)]
        rows: std::collections::BTreeMap<usize, String>,
        columns: Option<usize>,
        cursor: Option<Cursor>,
        #[serde(rename = "box")]
        in_box: Option<Answer>,
        fresh: Option<Answer>,
    }

    #[derive(Clone, Copy, serde::Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Cursor {
        row: usize,
        column: usize,
        shown: bool,
    }

    #[derive(serde::Deserialize)]
    #[serde(rename_all = "lowercase")]
    enum Answer {
        Text(String),
        Refused(String),
    }

    impl Answer {
        fn wanted(&self) -> Result<String, Refused> {
            match self {
                Answer::Text(text) => Ok(text.clone()),
                Answer::Refused(why) if why == "working" => Err(Refused::Working),
                Answer::Refused(why) if why == "unread" => Err(Refused::Unread),
                Answer::Refused(why) => panic!("no such answer: {why}"),
            }
        }
    }

    fn screens() -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/muse-screens")
    }

    fn recorded(file: &Path) -> Recorded {
        serde_json::from_slice(&fs::read(file).unwrap())
            .unwrap_or_else(|error| panic!("{}: {error}", file.display()))
    }

    fn shown(rows: Vec<String>, columns: usize, cursor: Cursor) -> Shown {
        Shown {
            columns,
            rows,
            cursor: (cursor.row, cursor.column),
            cursor_shown: cursor.shown,
        }
    }

    fn muse(name: &str) -> Shown {
        let screen = recorded(&screens().join(format!("{name}.json")));
        shown(screen.rows, screen.columns, screen.cursor)
    }

    #[test]
    fn one_space_is_told_by_the_cursor_in_a_box_at_rest_with_nothing_else_in_it() {
        let at = |name: &str, on: usize| {
            let it = recorded(&screens().join(format!("{name}.json")));
            let cursor = Cursor {
                column: it.cursor.column + on,
                ..it.cursor
            };
            shown(it.rows, it.columns, cursor)
        };
        assert!(one_space(&at("windows-idle-empty", 1), ready_above));
        assert!(one_space(&at("windows-fresh", 1), welcome_above));
        // None, two, a hint still there, a draft, a turn, a question.
        for (name, on) in [
            ("windows-idle-empty", 0),
            ("windows-idle-empty", 2),
            ("windows-hint-after-turn", 1),
            ("windows-draft-idle", 0),
            ("windows-turn-running", 1),
            ("windows-sandbox-question", 3),
        ] {
            assert!(!one_space(&at(name, on), ready_above), "{name} {on}");
        }
    }

    #[test]
    fn every_recorded_screen_is_answered_as_its_file_says() {
        let mut asked = 0;
        for file in fs::read_dir(screens()).unwrap() {
            let file = file.unwrap().path();
            let name = file.file_stem().unwrap().to_string_lossy().into_owned();
            let screen = recorded(&file);
            let mut ask = |shown: &Shown, plain: Option<&Answer>, fresh: Option<&Answer>, why| {
                if let Some(answer) = plain {
                    assert_eq!(muse_box(shown), answer.wanted(), "{name}: {why}");
                    asked += 1;
                }
                if let Some(answer) = fresh {
                    assert_eq!(
                        fresh_muse_box(shown),
                        answer.wanted(),
                        "{name}, fresh: {why}"
                    );
                    asked += 1;
                }
            };
            let whole = shown(screen.rows.clone(), screen.columns, screen.cursor);
            ask(
                &whole,
                Some(&screen.in_box),
                screen.fresh.as_ref(),
                "as recorded",
            );
            for changed in &screen.changed {
                assert!(
                    changed.in_box.is_some() || changed.fresh.is_some(),
                    "{name}: a change with no answer: {}",
                    changed.why
                );
                let mut rows = screen.rows.clone();
                for (&at, row) in &changed.rows {
                    rows[at] = row.clone();
                }
                ask(
                    &shown(
                        rows,
                        changed.columns.unwrap_or(screen.columns),
                        changed.cursor.unwrap_or(screen.cursor),
                    ),
                    changed.in_box.as_ref(),
                    changed.fresh.as_ref(),
                    &changed.why,
                );
            }
        }
        assert!(asked > 125, "{asked}");
    }

    #[test]
    fn words_go_only_where_the_box_can_show_them_back_whole() {
        let shown = muse("idle-after-turn");
        let fits = |shown: &Shown, words: &str| room_for(shown, words) == Ok(());
        let long = |shown: &Shown, words: &str| room_for(shown, words) == Err(Refused::Long);
        assert!(fits(&shown, "please tidy the notes"));
        assert!(fits(&shown, "xin chào, ghi chú đã gọn"));
        // 30 rows of 100: the rules, the status line and two spare leave 25 rows of 98 cells.
        assert!(fits(&shown, &"a".repeat(25 * 98)));
        assert!(long(&shown, &"a".repeat(25 * 98 + 1)));
        // Wide letters take two cells.
        assert!(fits(&shown, &"漢".repeat(25 * 49)));
        assert!(long(&shown, &"漢".repeat(25 * 49 + 1)));
        // The box wraps at words: 60 by 15 leaves 10 rows of 58, four words of twelve letters a row (by cells
        // alone, 41 of them would seem to fit).
        let mut small = muse("idle-after-turn");
        small.columns = 60;
        small.rows.truncate(15);
        let words = |count: usize| vec!["abcdefghijkl"; count].join(" ");
        assert!(fits(&small, &words(40)));
        assert!(long(&small, &words(41)));
        // The rows of two sub-agents and the one above them take from it: 44 rows of 120 leave 36 of 118.
        let agents = muse("subagents-two-running");
        assert!(fits(&agents, &"a".repeat(36 * 118)));
        assert!(long(&agents, &"a".repeat(36 * 118 + 1)));
        // A wide letter never splits over a row's end: 61 columns hold 29 of them a row, not 29 and a half.
        let mut odd = muse("idle-after-turn");
        odd.columns = 61;
        odd.rows.truncate(15);
        assert!(fits(&odd, &"漢".repeat(10 * 29)));
        assert!(long(&odd, &"漢".repeat(10 * 29 + 1)));
        // A word wider than half a row is counted on rows of its own, whatever stands before and after it.
        let half = "b".repeat(30);
        assert!(fits(&small, &vec![half.as_str(); 10].join(" ")));
        assert!(long(
            &small,
            &format!("a {}", vec![half.as_str(); 10].join(" "))
        ));
        assert!(long(
            &small,
            &format!("{} a", vec![half.as_str(); 10].join(" "))
        ));
        // Scripts whose letters a cell may not show back as typed.
        for words in ["สวัสดี", "नमस्ते", "שָׁלוֹם", "か\u{3099}"] {
            assert_eq!(room_for(&shown, words), Err(Refused::Unread), "{words:?}");
        }
        assert!(fits(&shown, "Привет, γειά, 你好, 안녕"));
        // What a cell cannot show back as it is.
        for words in ["a 😀", "e\u{0301}", "👩\u{200d}💻", "\u{2764}\u{fe0f}"] {
            assert_eq!(room_for(&shown, words), Err(Refused::Unread), "{words:?}");
        }
    }

    #[test]
    fn our_words_wrapped_over_the_box_are_ours_and_one_more_letter_is_not() {
        assert!(same_words(
            "tidy the notes and then the",
            "tidy the notes and then the"
        ));
        assert!(same_words(
            "tidy the notes andthen the",
            "tidy the notes and then the"
        ));
        assert!(!same_words(
            "tidy the notes and then thex",
            "tidy the notes and then the"
        ));
    }

    #[test]
    fn answers_in_one_json_line() {
        assert_eq!(answer(Ok(())), r#"{"typed":true}"#);
        assert_eq!(
            answer(Err(Refused::Busy)),
            r#"{"typed":false,"why":"busy"}"#
        );
    }
}
