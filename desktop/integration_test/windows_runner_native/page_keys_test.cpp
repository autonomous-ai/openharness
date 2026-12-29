// The Windows runner's half of a web page's keyboard (#6414) that needs no
// window: the stroke text, which keys Harness takes from a page, which focus
// moves into a page it accepts, and which page a rectangle names. Built on any
// computer by test/windows_runner_page_keys_test.dart and by windows-desktop
// CI's CTest; the rest needs a window on Windows.

#include <cstdio>
#include <cstdlib>
#include <string>
#include <vector>

#include "page_keys.h"

// page_keyboard.cpp checks the header's virtual keys against windows.h in
// every Windows build.

namespace {

int failures = 0;

void Expect(bool ok, const char* what) {
  if (!ok) {
    std::fprintf(stderr, "FAIL: %s\n", what);
    failures++;
  }
}

void ExpectText(const std::string& got, const std::string& want,
                const char* what) {
  if (got != want) {
    std::fprintf(stderr, "FAIL: %s: got \"%s\", want \"%s\"\n", what,
                 got.c_str(), want.c_str());
    failures++;
  }
}

using page_keys::Step;

constexpr uint32_t kLeft = 0x25;
constexpr uint32_t kK = 'K';
constexpr uint32_t kP = 'P';

void TestKeys() {
  page_keys::KeyState state;
  page_keys::PageKeys none;
  Expect(page_keys::OnPress(state, none, kLeft, false, "alt+left") ==
             Step::kPass,
         "until Dart has sent pageKeys the page gets every key");
  Expect(!page_keys::OnRelease(state, kLeft), "and its release");

  page_keys::PageKeys keys{{"alt+left", "ctrl+tab", "ctrl+k", "ctrl+p"},
                           {"ctrl+k"}};
  // Once: a key in ahead is Harness's, and the page sees neither it nor its
  // release.
  Expect(page_keys::OnPress(state, keys, kLeft, false, "alt+left") ==
             Step::kSend,
         "Harness's key");
  Expect(page_keys::OnPress(state, keys, kLeft, true, "alt+left") ==
             Step::kSendRepeat,
         "a held Harness key repeats as a repeat");
  Expect(page_keys::OnRelease(state, kLeft), "its release is not the page's");
  Expect(!page_keys::OnRelease(state, kLeft), "a second release is");
  Expect(page_keys::OnPress(state, keys, kK, false, "ctrl+k") ==
             Step::kSendAndLeave,
         "a prefix also gives Flutter the rest of the sequence");
  Expect(page_keys::OnPress(state, keys, kK, true, "k") == Step::kEat,
         "Ctrl let go while a taken key is held: its repeats are nobody's");
  Expect(page_keys::OnRelease(state, kK), "the prefix's release");
  for (const char* page_key :
       {"ctrl+c", "ctrl+v", "ctrl+shift+z", "ctrl+left", "f5", "p", ""}) {
    Expect(page_keys::OnPress(state, keys, 'C', false, page_key) ==
               Step::kPass,
           page_key);
    Expect(!page_keys::OnRelease(state, 'C'), page_key);
  }

  // Windows tells a key's release only while Ctrl or Alt is held: a taken key
  // let go after its modifier leaves no release. Its next press is a press,
  // not a repeat, or the second Ctrl+P would open nothing.
  Expect(page_keys::OnPress(state, keys, kP, false, "ctrl+p") == Step::kSend,
         "Ctrl+P");
  Expect(page_keys::OnPress(state, keys, kP, false, "ctrl+p") == Step::kSend,
         "Ctrl+P again, its release unseen");
  Expect(page_keys::OnRelease(state, kP), "its release");

  // A key held down as the keys moved into the page (Alt+Right held onto it):
  // its repeats are Harness's, as repeats, and never the page's.
  Expect(page_keys::OnPress(state, keys, kLeft, true, "alt+left") ==
             Step::kSendRepeat,
         "a held Harness key whose press the page never saw");
  Expect(page_keys::OnRelease(state, kLeft), "and its release");
  Expect(page_keys::OnPress(state, keys, 'A', true, "a") == Step::kPass,
         "a held letter whose press the page never saw");

  // The window lost the keyboard: a held key's release went elsewhere.
  page_keys::OnPress(state, keys, kLeft, false, "alt+left");
  state = {};
  Expect(!page_keys::OnRelease(state, kLeft), "nothing held after a reset");
}

void TestKeyMessage() {
  // WM_KEYDOWN's lParam: repeat count, scan code, extended, previous state,
  // transition.
  page_keys::KeyMessage key = page_keys::KeyMessageOf(0x014B0001u);
  Expect(key.scancode == 0x4B && key.extended && !key.was_down && !key.up,
         "an extended press");
  key = page_keys::KeyMessageOf(0x40190001u);
  Expect(key.scancode == 0x19 && !key.extended && key.was_down && !key.up,
         "a repeat");
  key = page_keys::KeyMessageOf(0xC0190001u);
  Expect(key.up && key.was_down, "a release");
}

void TestKeyName() {
  // Flutter's logical key on Windows (keyboard_key_embedder_handler.cc,
  // GetLogicalKey): the virtual key, except the keypad by its scan code.
  ExpectText(page_keys::KeyName('A', 0x1E, false), "a", "A");
  ExpectText(page_keys::KeyName('Z', 0x2C, false), "z", "Z");
  ExpectText(page_keys::KeyName('0', 0x0B, false), "0", "0");
  ExpectText(page_keys::KeyName('9', 0x0A, false), "9", "9");
  ExpectText(page_keys::KeyName(kLeft, 0x4B, true), "left", "the arrow key");
  ExpectText(page_keys::KeyName(kLeft, 0x4B, false), "",
             "the keypad's 4 with Num Lock off is numpad4 to Flutter");
  ExpectText(page_keys::KeyName(0x24, 0x47, true), "home", "Home");
  ExpectText(page_keys::KeyName(0x21, 0x49, true), "pageup", "Page Up");
  ExpectText(page_keys::KeyName(0x22, 0x51, true), "pagedown", "Page Down");
  ExpectText(page_keys::KeyName(0x2E, 0x53, true), "delete", "Delete");
  ExpectText(page_keys::KeyName(0x2E, 0x53, false), "",
             "the keypad's Del is numpadDecimal");
  ExpectText(page_keys::KeyName(0x2D, 0x52, true), "insert", "Insert");
  ExpectText(page_keys::KeyName(0x08, 0x0E, false), "backspace", "Backspace");
  ExpectText(page_keys::KeyName(0x09, 0x0F, false), "tab", "Tab");
  ExpectText(page_keys::KeyName(0x0D, 0x1C, false), "enter", "Enter");
  ExpectText(page_keys::KeyName(0x0D, 0x1C, true), "enter",
             "the keypad's Enter");
  ExpectText(page_keys::KeyName(0x1B, 0x01, false), "escape", "Esc");
  ExpectText(page_keys::KeyName(0x20, 0x39, false), "space", "Space");
  ExpectText(page_keys::KeyName(0x70, 0x3B, false), "f1", "F1");
  ExpectText(page_keys::KeyName(0x7B, 0x58, false), "f12", "F12");
  ExpectText(page_keys::KeyName(0x87, 0x76, false), "f24", "F24");
  ExpectText(page_keys::KeyName(0xBA, 0x27, false), "semicolon", "OEM_1");
  ExpectText(page_keys::KeyName(0xBB, 0x0D, false), "equal", "OEM_PLUS");
  ExpectText(page_keys::KeyName(0xBC, 0x33, false), "comma", "OEM_COMMA");
  ExpectText(page_keys::KeyName(0xBD, 0x0C, false), "minus", "OEM_MINUS");
  ExpectText(page_keys::KeyName(0xBE, 0x34, false), "period", "OEM_PERIOD");
  ExpectText(page_keys::KeyName(0xBF, 0x35, false), "slash", "OEM_2");
  ExpectText(page_keys::KeyName(0xC0, 0x29, false), "backquote", "OEM_3");
  ExpectText(page_keys::KeyName(0xDB, 0x1A, false), "bracketleft", "OEM_4");
  ExpectText(page_keys::KeyName(0xDC, 0x2B, false), "backslash", "OEM_5");
  ExpectText(page_keys::KeyName(0xDD, 0x1B, false), "bracketright", "OEM_6");
  ExpectText(page_keys::KeyName(0xDE, 0x28, false), "quote", "OEM_7");
  ExpectText(page_keys::KeyName(0x6F, 0x35, true), "",
             "the keypad's / is numpadDivide");
  ExpectText(page_keys::KeyName(0x67, 0x47, false), "", "the keypad's 7");
  ExpectText(page_keys::KeyName(0xE2, 0x56, false), "",
             "OEM_102, which no binding names");
  for (uint32_t modifier : {0x10u, 0x11u, 0x12u, 0x5Bu, 0xA0u, 0xA2u, 0xA5u}) {
    ExpectText(page_keys::KeyName(modifier, 0, false), "", "a modifier alone");
  }
}

page_keys::Modifiers Mods(const char* held) {
  page_keys::Modifiers mods;
  const std::string text = held;
  mods.left_ctrl = text.find("lctrl") != std::string::npos;
  mods.right_ctrl = text.find("rctrl") != std::string::npos;
  mods.left_alt = text.find("lalt") != std::string::npos;
  mods.right_alt = text.find("ralt") != std::string::npos;
  mods.shift = text.find("shift") != std::string::npos;
  mods.win = text.find("win") != std::string::npos;
  return mods;
}

void TestStrokeText() {
  ExpectText(page_keys::StrokeText(kLeft, 0x4B, true, Mods("lalt")),
             "alt+left", "Alt+Left");
  ExpectText(page_keys::StrokeText(0x09, 0x0F, false, Mods("rctrl shift")),
             "ctrl+shift+tab", "Ctrl+Shift+Tab, either Ctrl");
  ExpectText(page_keys::StrokeText('P', 0x19, false, Mods("lctrl shift")),
             "ctrl+shift+p", "Ctrl+Shift+P");
  ExpectText(
      page_keys::StrokeText('K', 0x25, false, Mods("lctrl lalt shift win")),
      "ctrl+alt+cmd+shift+k", "KeyStroke.toString()'s order, Win as cmd");
  ExpectText(page_keys::StrokeText('H', 0x23, false, Mods("ralt")), "alt+h",
             "Right Alt on a layout without AltGr is Alt");
  ExpectText(page_keys::StrokeText('Q', 0x10, false, Mods("lctrl ralt")), "",
             "AltGr (Right Alt with the Left Ctrl Windows adds) types a "
             "character: the page's");
  ExpectText(page_keys::StrokeText('7', 0x08, false, Mods("lctrl ralt shift")),
             "", "AltGr with Shift");
  ExpectText(page_keys::StrokeText(0x11, 0x1D, false, Mods("lctrl")), "",
             "Ctrl alone");
  ExpectText(page_keys::StrokeText('A', 0x1E, false, Mods("")), "a",
             "a plain letter");
}

void TestIntoPage() {
  Expect(!page_keys::AcceptIntoPage(false, false, false),
         "a page's own move from Flutter's view is refused");
  Expect(page_keys::AcceptIntoPage(false, true, false), "a press");
  Expect(page_keys::AcceptIntoPage(false, false, true),
         "focusPage or the window coming back");
  Expect(page_keys::AcceptIntoPage(true, false, false),
         "from the page that has the keys into another");
}

void TestTellsDart() {
  Expect(page_keys::TellsDart(true, false), "a press into another page");
  Expect(!page_keys::TellsDart(false, false),
         "a press inside the page that has the keys");
  Expect(!page_keys::TellsDart(true, true),
         "focusPage's grant: Dart asked, and its reply says so");
}

void TestReleasesPage() {
  int page = 0, other = 0;
  Expect(page_keys::ReleasesPage(&page, false, nullptr),
         "a plain release frees whatever page has the keys");
  Expect(!page_keys::ReleasesPage(nullptr, false, nullptr),
         "Flutter's view has them: nothing to free");
  Expect(page_keys::ReleasesPage(&page, true, &page),
         "a release for the ask frees the page asked for");
  Expect(!page_keys::ReleasesPage(&other, true, &page),
         "a page a press took since keeps the keys");
  Expect(!page_keys::ReleasesPage(&page, true, nullptr),
         "a refused ask, or a press since, asked for no page: it frees none");
  Expect(!page_keys::ReleasesPage(nullptr, true, &page),
         "Flutter's view has them: nothing to free");
}

void TestOnActivate() {
  Expect(page_keys::OnActivate(false, false) == page_keys::Activate::kView,
         "no page has the keys: Flutter's view, as before");
  Expect(page_keys::OnActivate(true, true) == page_keys::Activate::kPage,
         "another app and back: the page that had them");
  Expect(page_keys::OnActivate(true, false) == page_keys::Activate::kReleased,
         "that page went or is hidden: Flutter's view, and Dart is told");
}

void TestFocusPageMoves() {
  int a = 0, b = 0;
  Expect(!page_keys::FocusPageMoves(&a, &a),
         "the page that has the keys keeps them where they are (its field)");
  Expect(page_keys::FocusPageMoves(nullptr, &a), "from Flutter's view");
  Expect(page_keys::FocusPageMoves(&b, &a), "from another page");
}

void TestLogicalRect() {
  page_keys::Rect rect = page_keys::LogicalRect(150, 75, 750, 375, 144);
  Expect(rect.x == 100 && rect.y == 50 && rect.width == 400 &&
             rect.height == 200,
         "150% scale: physical pixels over dpi / 96");
  rect = page_keys::LogicalRect(10, 20, 110, 220, 96);
  Expect(rect.x == 10 && rect.y == 20 && rect.width == 100 &&
             rect.height == 200,
         "100% scale");
  rect = page_keys::LogicalRect(10, 20, 110, 220, 0);
  Expect(rect.x == 10 && rect.width == 100,
         "a dpi of 0 (a window that went) reads as 96");
}

void TestNearestPage() {
  const std::vector<page_keys::Rect> pages = {{0, 0, 400, 300},
                                              {400, 0, 400, 300}};
  Expect(page_keys::NearestPage(pages, {400, 0, 400, 300}) == 1,
         "the page at the rect");
  Expect(page_keys::NearestPage(pages, {401.5, 0.5, 399, 299}) == 1,
         "within the slack (the plugin cuts to whole pixels)");
  Expect(page_keys::NearestPage(pages, {405, 0, 400, 300}) == -1,
         "no page there");
  Expect(page_keys::NearestPage({}, {0, 0, 400, 300}) == -1, "no pages");
}

}  // namespace

int main() {
  TestKeys();
  TestKeyMessage();
  TestKeyName();
  TestStrokeText();
  TestIntoPage();
  TestTellsDart();
  TestReleasesPage();
  TestOnActivate();
  TestFocusPageMoves();
  TestLogicalRect();
  TestNearestPage();
  if (failures != 0) {
    std::fprintf(stderr, "%d failed\n", failures);
    return EXIT_FAILURE;
  }
  std::printf("page_keys_test passed\n");
  return EXIT_SUCCESS;
}
