#ifndef RUNNER_PAGE_KEYS_H_
#define RUNNER_PAGE_KEYS_H_

// The pure half of a web page's keyboard on Linux (#6414): the stroke text Dart's keymap reads, whether
// Harness takes a stroke from a page, and which page a rectangle from Dart names. It has no GTK in it, so a
// test builds it on any computer (integration_test/linux_runner_native).

#include <cmath>
#include <cstdint>
#include <deque>
#include <set>
#include <string>
#include <vector>

namespace page_keys {

// The strokes Dart sends with pageKeys. Empty until Dart has sent them: until then the runner cannot tell a
// Harness key from the page's, so the page gets every key.
struct PageKeys {
  std::set<std::string> ahead;
  std::set<std::string> prefixes;
};

enum class Action {
  kPass,  // The page gets the key.
  kTake,  // Harness's: the page never sees it.
  // Harness's, and it starts a sequence: the rest of it, plain letters too, goes to Flutter's own keymap.
  kTakeAndLeave,
};

inline Action Decide(const PageKeys& keys, bool in_page, const std::string& stroke) {
  if (!in_page || stroke.empty() || keys.ahead.count(stroke) == 0) return Action::kPass;
  return keys.prefixes.count(stroke) != 0 ? Action::kTakeAndLeave : Action::kTake;
}

// What the window keeps of the keys held down, by keycode.
struct KeyState {
  // Presses Harness took from a page: their repeats and releases are Harness's too.
  std::set<uint16_t> taken;
  // Presses that went to Flutter: a page that has the keys by their release never saw them.
  std::set<uint16_t> not_page;
};

enum class Step {
  kPass,          // The key goes on to the widget with the focus.
  kEat,           // Nobody gets it.
  kSend,          // Harness's: pageKey, and the page never sees it.
  kSendRepeat,    // A held Harness key repeating: pageKey as a repeat.
  kSendAndLeave,  // A sequence's first stroke: pageKey, and Flutter gets the rest of it.
};

// A key press, with the focus in a page or not. Until Dart has sent pageKeys none is Harness's.
inline Step OnPress(KeyState& state, const PageKeys& keys, bool in_page, uint16_t keycode,
                    const std::string& stroke) {
  if (state.taken.count(keycode) != 0) {
    return Decide(keys, true, stroke) == Action::kPass ? Step::kEat : Step::kSendRepeat;
  }
  if (!in_page) {
    state.not_page.insert(keycode);
    return Step::kPass;
  }
  state.not_page.erase(keycode);
  const Action action = Decide(keys, true, stroke);
  if (action == Action::kPass) return Step::kPass;
  state.taken.insert(keycode);
  return action == Action::kTake ? Step::kSend : Step::kSendAndLeave;
}

// Whether a key's release is eaten: Harness took its press, or the page that has the keys now never saw it (a
// key let go after a pane key or a menu gave the page the keys).
inline bool OnRelease(KeyState& state, bool in_page, uint16_t keycode) {
  if (state.taken.erase(keycode) != 0) return true;
  return state.not_page.erase(keycode) != 0 && in_page;
}

// A key the window let through to a page.
struct PassedKey {
  uint32_t time;
  uint16_t keycode;
  bool press;
  const void* page;
};

// The keys the window let through to a page lately. A key the page leaves, WebKit sends through GTK again
// (PageClientImpl::doneWithKeyEvent) and marks itself to pass on the next key it gets: that one must reach it,
// or once the keys have moved on (a sequence's first stroke, a picker) the page drops the next letter it is
// given, and the key itself would go where the keys are now (a terminal). A busy page answers all its keys at
// once when its script ends, so they are kept by age.
class PassedKeys {
 public:
  // A page busy longer than this is hung; its keys going nowhere then is the lesser harm.
  static constexpr uint32_t kKeptMs = 60000;
  static constexpr int32_t kKeptAge = static_cast<int32_t>(kKeptMs);
  // Bounds the memory: far more keys than a person types in kKeptMs.
  static constexpr size_t kMost = 4096;

  void Add(const PassedKey& key) {
    // A key made with no time (GDK_CURRENT_TIME) cannot be told from another.
    if (key.time == 0) return;
    keys_.push_back(key);
    // X time is milliseconds that wrap: the signed difference is right across the wrap, and a key older than the
    // first kept clears none.
    while (keys_.size() > kMost || static_cast<int32_t>(key.time - keys_.front().time) > kKeptAge) {
      keys_.pop_front();
    }
  }

  // The page a key went to; null for a key the window never let through. A key's time, keycode and direction
  // name it: X gives each press and release its own time. A known limit: on GTK3 Wayland GDK makes a held key's
  // repeats itself with its last event's time, so each repeat is its press again, and the repeats of a key held
  // in a page go on to that page after the keys move. It is not used up: an input method may put the key
  // back with the same time before WebKit sends it back (IBus with its snooper off), and every copy belongs to
  // the page. A count of copies would depend on which input method runs; age alone forgets the key.
  const void* Find(uint32_t time, uint16_t keycode, bool press) const {
    for (const PassedKey& key : keys_) {
      if (key.time == time && key.keycode == keycode && key.press == press) return key.page;
    }
    return nullptr;
  }

 private:
  std::deque<PassedKey> keys_;
};

// Where a key WebKit sends back goes.
enum class Resend {
  kOnward,  // Its page has the keys: GTK takes it there and on up.
  kToPage,  // The keys moved on, or its page is hidden under a picker: to the page all the same.
  kDrop,    // Its page went. Never where the keys are now: a terminal would type it.
};

inline Resend ResendTo(bool focus_in_its_page, bool page_alive) {
  if (focus_in_its_page) return Resend::kOnward;
  return page_alive ? Resend::kToPage : Resend::kDrop;
}

// Where the keys go when GTK leaves them with nobody, from the page that had them or not, and whether it is
// still shown.
struct Recovery {
  bool to_page;   // Back to that page: its prompt or field went, and Dart still has it focused.
  bool released;  // Flutter's view, and Dart is told (pageReleased): the page went or is hidden.
};

inline Recovery RecoverFromNobody(bool had_page, bool page_shown) {
  if (had_page && page_shown) return {true, false};
  return {false, had_page};
}

// Whether a refused move is kept on its page for focusPage: a widget below a page (a prompt that opened while
// another place had the keys), not the page itself, and not inside the page that has the keys (taken there).
inline bool RemembersRefused(bool below_page, bool in_holder_page) { return below_page && !in_holder_page; }

// Whether focusPage gives the widget a page kept the keys, rather than the page: only while it is still below the
// page, shown, focusable and sensitive.
inline bool TakesPageFocus(bool below_page, bool shown, bool focusable, bool sensitive) {
  return below_page && shown && focusable && sensitive;
}

// Whether focusPage moves the keys: not when the page asked for has them already. A grab there would take them
// from a field inside it, a page's own prompt, to the web view.
inline bool FocusPageGrabs(const void* holder_page, const void* page) { return holder_page != page; }

// Whether releasePage gives Flutter's view the keys from the page that has them. For Dart's ask (true: its focus
// left a page while it asked for it) only from the page its last focusPage gave them to: a page a press took since
// keeps them. A refused ask and any press on a page forget the page asked for.
inline bool ReleasesPage(const void* holder_page, bool for_ask, const void* asked_page) {
  return holder_page != nullptr && (!for_ask || holder_page == asked_page);
}

// A move of GTK's focus, as window_set_focus_cb sees it.
struct FocusMove {
  bool to_view = false;         // To Flutter's view.
  bool to_holder = false;       // To what has the keys, or into it (a page's own prompt).
  bool granted = false;         // focusPage, releasePage, a sequence's hand-off, the recovery from nobody.
  bool pressed = false;         // A press in it.
  bool holder_in_page = false;  // A page has the keys now.
  // Into the page that has the keys, below it: Tab to a prompt's buttons. Not the page itself, which the plugin
  // grabs at each new size and would take them from its prompt.
  bool within_holder_page = false;
  // Into the page that had the keys when GTK left them with nobody, before the runner says where they go: WebKit
  // takes them back for its web view as its prompt closes, in the same dispatch, before recover_cb runs.
  bool to_lost_page = false;
};

// The keyboard goes where the person presses or Dart asks, and nowhere else. While a page has it, even
// Flutter's view must be asked for: GtkWindow's Tab and arrow moves, and the keys WebKit leaves, would put it
// there without telling Dart, and the letters typed next would reach nothing.
inline bool AcceptFocus(const FocusMove& move) {
  if (move.granted || move.pressed || move.to_holder || move.within_holder_page || move.to_lost_page) return true;
  return move.to_view && !move.holder_in_page;
}

// Whether Dart is told (pageKeyboard) that the keys went into a page: a move into another page Dart did not ask for,
// a press. focusPage's grant is answered by its reply; told as well, Dart would take it as a press and put the frame
// back on a page its focus had left while it asked (a held pane key's next move), and the releasePage it sent for
// that move would then give the keys to Flutter's view. The page that had the keys before its prompt closed is
// still Dart's.
inline bool TellsDart(const FocusMove& move, bool to_other_page) {
  return to_other_page && !move.granted && !move.to_lost_page;
}

// Keyvals are X keysyms, named here so this file needs no GDK. my_application.cc checks each against GDK's
// GDK_KEY_* at compile time, so every Linux build does.
namespace keysym {
constexpr uint32_t kLeft = 0xff51, kUp = 0xff52, kRight = 0xff53, kDown = 0xff54, kHome = 0xff50,
                   kEnd = 0xff57, kPageUp = 0xff55, kPageDown = 0xff56, kInsert = 0xff63, kDelete = 0xffff,
                   kBackSpace = 0xff08, kTab = 0xff09, kIsoLeftTab = 0xfe20, kReturn = 0xff0d,
                   kKpEnter = 0xff8d, kEscape = 0xff1b, kSpace = 0x20, kF1 = 0xffbe, kF24 = 0xffd5;
}  // namespace keysym

struct NamedKey {
  uint32_t keyval;
  const char* name;
};

// The keys a binding names by word (KeyStroke._named in keymap.dart), by the event's keyval.
inline const char* NamedKeyFor(uint32_t keyval) {
  static const NamedKey kNamed[] = {
      {keysym::kLeft, "left"},
      {keysym::kUp, "up"},
      {keysym::kRight, "right"},
      {keysym::kDown, "down"},
      {keysym::kHome, "home"},
      {keysym::kEnd, "end"},
      {keysym::kPageUp, "pageup"},
      {keysym::kPageDown, "pagedown"},
      {keysym::kInsert, "insert"},
      {keysym::kDelete, "delete"},
      {keysym::kBackSpace, "backspace"},
      {keysym::kTab, "tab"},
      {keysym::kIsoLeftTab, "tab"},  // Tab with Shift held.
      {keysym::kReturn, "enter"},
      {keysym::kKpEnter, "enter"},  // Flutter reads both as Enter.
      {keysym::kEscape, "escape"},
      {keysym::kSpace, "space"},
  };
  for (const NamedKey& key : kNamed) {
    if (key.keyval == keyval) return key.name;
  }
  return nullptr;
}

// A symbol, by the character typed: Flutter's key for it, as Dart names it (keymap_keyboard.dart, _logicalKeys).
inline const char* SymbolKeyFor(uint32_t keyval) {
  static const NamedKey kSymbols[] = {
      {',', "comma"},       {'.', "period"},      {'/', "slash"},
      {'\\', "backslash"},  {';', "semicolon"},   {'\'', "quote"},
      {'`', "backquote"},   {'[', "bracketleft"}, {']', "bracketright"},
      {'-', "minus"},       {'=', "equal"},
  };
  for (const NamedKey& key : kSymbols) {
    if (key.keyval == keyval) return key.name;
  }
  return nullptr;
}

// A shifted symbol with Shift held: Dart reads it as the key under it on a US keyboard (_shiftedKeys there).
inline const char* ShiftedSymbolKeyFor(uint32_t keyval) {
  static const NamedKey kShifted[] = {
      {'{', "bracketleft"}, {'}', "bracketright"}, {'|', "backslash"}, {':', "semicolon"},
      {'<', "comma"},       {'>', "period"},       {'?', "slash"},     {'~', "backquote"},
      {'_', "minus"},       {'+', "equal"},        {'!', "1"},         {'@', "2"},
      {'#', "3"},           {'$', "4"},            {'%', "5"},         {'^', "6"},
      {'&', "7"},           {'*', "8"},            {'(', "9"},         {')', "0"},
  };
  for (const NamedKey& key : kShifted) {
    if (key.keyval == keyval) return key.name;
  }
  return nullptr;
}

// The key a US keyboard has at an X keycode, for a layout with no Latin there (Russian, Greek): Flutter's
// derived layout reads such a key as the US one, so Ctrl and the key under P is Ctrl+P on both.
inline std::string UsKeyAt(uint16_t keycode) {
  static const char* const kUs[] = {
      // 10-21: the digit row.
      "1", "2", "3", "4", "5", "6", "7", "8", "9", "0", "minus", "equal",
      // 22-23: BackSpace and Tab, named by keyval.
      nullptr, nullptr,
      // 24-35
      "q", "w", "e", "r", "t", "y", "u", "i", "o", "p", "bracketleft", "bracketright",
      // 36-37: Return and Control.
      nullptr, nullptr,
      // 38-49
      "a", "s", "d", "f", "g", "h", "j", "k", "l", "semicolon", "quote", "backquote",
      // 50: Shift.
      nullptr,
      // 51-61
      "backslash", "z", "x", "c", "v", "b", "n", "m", "comma", "period", "slash",
  };
  if (keycode < 10 || keycode >= 10 + sizeof(kUs) / sizeof(kUs[0])) return "";
  const char* name = kUs[keycode - 10];
  return name != nullptr ? name : "";
}

// One of the keymap's entries for a keycode.
struct Entry {
  int group;
  int level;
  uint32_t keyval;
};

// A keycode's keyval at a group and level, from the keymap's own entries; 0 when the key has no such level. GDK's
// lookup of a level a key does not have answers another key's: Ctrl's level 1 is a.
inline uint32_t LevelKeyval(const std::vector<Entry>& entries, int group, int level) {
  for (const Entry& entry : entries) {
    if (entry.group == group && entry.level == level) return entry.keyval;
  }
  return 0;
}

// Whether a keyval is a character Flutter counts as Latin (its is_eascii): below 256.
inline bool IsLatin(uint32_t keyval) { return keyval != 0 && keyval < 0x100; }

// The key's name as Dart's KeyStroke has it, or "" for a key no binding can name (a modifier alone).
// keyval is the event's; level0 and level1 are the keycode's keyvals in the event's group without and with
// Shift. Flutter's derived layout on Linux (fl_keyboard_manager.cc, guarantee_layout): a level that gives a
// letter or a digit is that key; a key with no Latin on either level is the US key at its place; any other key
// is the character it types. A German Z is z, an AZERTY 1 is 1, a Russian З is p, a Russian Shift on the ./,
// key is Shift+comma.
inline std::string KeyName(uint32_t keyval, uint32_t level0, uint32_t level1, uint16_t keycode,
                           bool shift) {
  if (const char* named = NamedKeyFor(keyval)) return named;
  if (keyval >= keysym::kF1 && keyval <= keysym::kF24) return "f" + std::to_string(keyval - keysym::kF1 + 1);
  for (uint32_t clue : {level0, level1}) {
    if (clue >= 'A' && clue <= 'Z') clue += 'a' - 'A';
    if ((clue >= 'a' && clue <= 'z') || (clue >= '0' && clue <= '9')) {
      return std::string(1, static_cast<char>(clue));
    }
  }
  if (IsLatin(level0) || IsLatin(level1)) {
    const char* symbol = SymbolKeyFor(keyval);
    if (symbol == nullptr && shift) symbol = ShiftedSymbolKeyFor(keyval);
    return symbol != nullptr ? symbol : "";
  }
  return UsKeyAt(keycode);
}

// KeyStroke.toString(): ctrl, alt, cmd, shift, then the key. Super is Meta, Harness's cmd, as
// super_as_meta_cb makes it for Flutter.
inline std::string StrokeText(const std::string& key, bool ctrl, bool alt, bool super, bool shift) {
  if (key.empty()) return "";
  std::string text;
  if (ctrl) text += "ctrl+";
  if (alt) text += "alt+";
  if (super) text += "cmd+";
  if (shift) text += "shift+";
  return text + key;
}

struct Rect {
  double x, y, width, height;
};

// The native frame and Flutter's layout round differently (the plugin cuts its frame to whole pixels): the
// same slack as Dart's NativeWebViewHost._slack.
constexpr double kSlack = 2.0;

// The page drawn nearest the rectangle Dart sent, by its farthest edge, within the slack; -1 for none.
inline int NearestPage(const std::vector<Rect>& pages, const Rect& wanted) {
  int nearest = -1;
  double best = kSlack;
  for (size_t i = 0; i < pages.size(); i++) {
    const Rect& page = pages[i];
    const double off = std::fmax(
        std::fmax(std::fabs(page.x - wanted.x), std::fabs(page.y - wanted.y)),
        std::fmax(std::fabs(page.x + page.width - (wanted.x + wanted.width)),
                  std::fabs(page.y + page.height - (wanted.y + wanted.height))));
    if (off <= best && (nearest < 0 || off < best)) {
      nearest = static_cast<int>(i);
      best = off;
    }
  }
  return nearest;
}

}  // namespace page_keys

#endif  // RUNNER_PAGE_KEYS_H_
