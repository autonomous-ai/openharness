#ifndef RUNNER_PAGE_KEYS_H_
#define RUNNER_PAGE_KEYS_H_

// The pure half of a web page's keyboard on Windows (#6414): the stroke text
// Dart's keymap reads, whether Harness takes a stroke from a page, which focus
// moves into a page the runner accepts, and which page a rectangle from Dart
// names. It has no windows.h in it, so a test builds it on any computer
// (integration_test/windows_runner_native).

#include <cmath>
#include <cstdint>
#include <set>
#include <string>
#include <vector>

namespace page_keys {

// The strokes Dart sends with pageKeys. Empty until Dart has sent them: until
// then the runner cannot tell a Harness key from the page's, so the page gets
// every key.
struct PageKeys {
  std::set<std::string> ahead;
  std::set<std::string> prefixes;
};

// The keys Harness took from a page and holds down, by virtual key: their
// repeats and releases are Harness's too.
struct KeyState {
  std::set<uint32_t> taken;
};

enum class Step {
  kPass,          // The page gets the key.
  kEat,           // Nobody gets it.
  kSend,          // Harness's: pageKey, and the page never sees it.
  kSendRepeat,    // A held Harness key repeating: pageKey as a repeat.
  kSendAndLeave,  // A sequence's first stroke: pageKey, and Flutter gets the
                  // rest of it.
};

// A key press a page is about to see. [was_down] is the message's previous key
// state: Windows tells a release only while Ctrl or Alt is held, so a taken
// key let go after its modifier leaves no release, and only this tells its
// next press from a repeat.
inline Step OnPress(KeyState& state, const PageKeys& keys, uint32_t vk,
                    bool was_down, const std::string& stroke) {
  const bool harness = !stroke.empty() && keys.ahead.count(stroke) != 0;
  const bool held = state.taken.count(vk) != 0;
  if (!was_down) state.taken.erase(vk);
  if (!harness) return was_down && held ? Step::kEat : Step::kPass;
  state.taken.insert(vk);
  // A key held as the keys moved into the page (Alt+Right held onto it)
  // repeats here: Dart runs a repeat only for a repeatable command.
  if (was_down) return Step::kSendRepeat;
  return keys.prefixes.count(stroke) != 0 ? Step::kSendAndLeave : Step::kSend;
}

// Whether a key's release is eaten: Harness took its press.
inline bool OnRelease(KeyState& state, uint32_t vk) {
  return state.taken.erase(vk) != 0;
}

// What a key message's lParam says (WM_KEYDOWN, WM_SYSKEYDOWN and their ups;
// WebView2 hands it on as KeyEventLParam).
struct KeyMessage {
  uint32_t scancode;
  bool extended;
  bool was_down;
  bool up;
};

inline KeyMessage KeyMessageOf(uint32_t lparam) {
  return {(lparam >> 16) & 0xff, ((lparam >> 24) & 1) != 0,
          ((lparam >> 30) & 1) != 0, ((lparam >> 31) & 1) != 0};
}

// Virtual keys, named here so this file needs no windows.h. page_keyboard.cpp
// checks each against windows.h's VK_* at compile time, so every Windows build
// does. Letters and digits are their own characters, as Windows defines them.
namespace vk {
constexpr uint32_t kBack = 0x08, kTab = 0x09, kReturn = 0x0D, kEscape = 0x1B,
                   kSpace = 0x20, kPrior = 0x21, kNext = 0x22, kEnd = 0x23,
                   kHome = 0x24, kLeft = 0x25, kUp = 0x26, kRight = 0x27,
                   kDown = 0x28, kInsert = 0x2D, kDelete = 0x2E, kF1 = 0x70,
                   kF24 = 0x87, kOem1 = 0xBA, kOemPlus = 0xBB,
                   kOemComma = 0xBC, kOemMinus = 0xBD, kOemPeriod = 0xBE,
                   kOem2 = 0xBF, kOem3 = 0xC0, kOem4 = 0xDB, kOem5 = 0xDC,
                   kOem6 = 0xDD, kOem7 = 0xDE;
}  // namespace vk

struct NamedKey {
  uint32_t vk;
  const char* name;
};

// Whether Flutter reads a key by its scan code as the keypad's
// (scanCodeToLogicalMap_ in the engine's flutter_key_map.g.cc): with Num Lock
// off the keypad's 4 is VK_LEFT, and Flutter calls it numpad4, which no
// binding names.
inline bool IsKeypad(uint32_t scancode, bool extended) {
  if (extended) return scancode == 0x35;  // The keypad's /.
  return scancode == 0x37 || (scancode >= 0x47 && scancode <= 0x53) ||
         scancode == 0x59;
}

// The key's name as Dart's KeyStroke has it, or "" for a key no binding can
// name (a modifier alone, the keypad). Flutter's logical key on Windows is the
// virtual key, whatever the layout (GetLogicalKey in the engine's
// keyboard_key_embedder_handler.cc): the keys a binding names by word, the
// punctuation keys by their US names, letters and digits as themselves.
inline std::string KeyName(uint32_t key, uint32_t scancode, bool extended) {
  if (IsKeypad(scancode, extended)) return "";
  static const NamedKey kNamed[] = {
      {vk::kLeft, "left"},         {vk::kUp, "up"},
      {vk::kRight, "right"},       {vk::kDown, "down"},
      {vk::kHome, "home"},         {vk::kEnd, "end"},
      {vk::kPrior, "pageup"},      {vk::kNext, "pagedown"},
      {vk::kInsert, "insert"},     {vk::kDelete, "delete"},
      {vk::kBack, "backspace"},    {vk::kTab, "tab"},
      {vk::kReturn, "enter"},      {vk::kEscape, "escape"},
      {vk::kSpace, "space"},       {vk::kOem1, "semicolon"},
      {vk::kOemPlus, "equal"},     {vk::kOemComma, "comma"},
      {vk::kOemMinus, "minus"},    {vk::kOemPeriod, "period"},
      {vk::kOem2, "slash"},        {vk::kOem3, "backquote"},
      {vk::kOem4, "bracketleft"},  {vk::kOem5, "backslash"},
      {vk::kOem6, "bracketright"}, {vk::kOem7, "quote"},
  };
  for (const NamedKey& named : kNamed) {
    if (named.vk == key) return named.name;
  }
  if (key >= vk::kF1 && key <= vk::kF24) {
    return "f" + std::to_string(key - vk::kF1 + 1);
  }
  if (key >= 'A' && key <= 'Z') {
    return std::string(1, static_cast<char>(key - 'A' + 'a'));
  }
  if (key >= '0' && key <= '9') return std::string(1, static_cast<char>(key));
  return "";
}

// The modifiers held, each side apart.
struct Modifiers {
  bool left_ctrl = false;
  bool right_ctrl = false;
  bool left_alt = false;
  bool right_alt = false;
  bool shift = false;
  bool win = false;
};

// KeyStroke.toString(): ctrl, alt, cmd, shift, then the key. Win is Meta,
// Harness's cmd, as Flutter reads it. AltGr, which Windows sends as Right Alt
// with a Left Ctrl of its own, types a character, so it is the page's: "".
inline std::string StrokeText(uint32_t key, uint32_t scancode, bool extended,
                              const Modifiers& mods) {
  if (mods.right_alt && mods.left_ctrl) return "";
  const std::string name = KeyName(key, scancode, extended);
  if (name.empty()) return "";
  std::string text;
  if (mods.left_ctrl || mods.right_ctrl) text += "ctrl+";
  if (mods.left_alt || mods.right_alt) text += "alt+";
  if (mods.win) text += "cmd+";
  if (mods.shift) text += "shift+";
  return text + name;
}

// Whether the keyboard may go into a page: from the page that has it (a press
// in another page; a page's script cannot reach another's), at a press, or when
// the runner gives it (focusPage, the window coming back). Anything else (a
// page's own script, WebView2's own move) is refused, as on macOS and Linux.
inline bool AcceptIntoPage(bool from_page, bool pressed, bool granted) {
  return from_page || pressed || granted;
}

// Whether Dart is told (pageKeyboard) that the keys went into a page: a press
// into another page, never focusPage's grant. That is answered by its reply;
// told as well, Dart would take it as a press and put the frame back on a page
// its focus had left while it asked (a held pane key's next move), and the
// releasePage it sent for that move would then give the keys to Flutter's view.
inline bool TellsDart(bool to_other_page, bool granted) {
  return to_other_page && !granted;
}

// Whether releasePage gives Flutter's view the keys from the page that has
// them. For Dart's ask (true: its focus left a page while it asked for it)
// only from the page its last focusPage gave them to: a page a press took
// since keeps them. A refused ask and any press into a page forget the page
// asked for.
inline bool ReleasesPage(const void* holder, bool for_ask,
                         const void* asked) {
  return holder != nullptr && (!for_ask || holder == asked);
}

// Whether focusPage moves the keys: not when the page asked for has them
// already, which would take them from the field inside it they are in.
inline bool FocusPageMoves(const void* holder, const void* page) {
  return holder != page;
}

// Where the keyboard goes as the window becomes active again.
enum class Activate {
  kView,      // Flutter's view, as before.
  kPage,      // The page that had the keys.
  kReleased,  // Flutter's view, and Dart is told (pageReleased): that page
              // went or is hidden.
};

inline Activate OnActivate(bool had_page, bool page_shown) {
  if (!had_page) return Activate::kView;
  return page_shown ? Activate::kPage : Activate::kReleased;
}

struct Rect {
  double x, y, width, height;
};

// A window's frame in Flutter's view, from physical pixels in the view's
// client area: Flutter's pixel ratio on Windows is dpi / 96.
inline Rect LogicalRect(long left, long top, long right, long bottom,
                        unsigned dpi) {
  const double scale = (dpi == 0 ? 96u : dpi) / 96.0;
  return {left / scale, top / scale, (right - left) / scale,
          (bottom - top) / scale};
}

// The native frame and Flutter's layout round differently (the plugin cuts its
// frame to whole pixels): the same slack as Dart's NativeWebViewHost._slack.
constexpr double kSlack = 2.0;

// The page drawn nearest the rectangle Dart sent, by its farthest edge, within
// the slack; -1 for none.
inline int NearestPage(const std::vector<Rect>& pages, const Rect& wanted) {
  int nearest = -1;
  double best = kSlack;
  for (size_t i = 0; i < pages.size(); i++) {
    const Rect& page = pages[i];
    const double off = std::fmax(
        std::fmax(std::fabs(page.x - wanted.x), std::fabs(page.y - wanted.y)),
        std::fmax(
            std::fabs(page.x + page.width - (wanted.x + wanted.width)),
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
