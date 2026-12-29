// The Linux runner's half of a web page's keyboard (#6414) that needs no window: the stroke text, which keys
// Harness takes from a page, and which page a rectangle names. The rest is on the X11 rig.

#include <cstdio>
#include <cstdlib>
#include <string>

#include "page_keys.h"

// my_application.cc checks the header's keysyms against GDK's in every Linux build.

static int failures = 0;

static void Expect(bool ok, const char* what) {
  if (!ok) {
    std::fprintf(stderr, "FAIL: %s\n", what);
    failures++;
  }
}

static void ExpectText(const std::string& got, const std::string& want, const char* what) {
  if (got != want) {
    std::fprintf(stderr, "FAIL: %s: got \"%s\", want \"%s\"\n", what, got.c_str(), want.c_str());
    failures++;
  }
}

using page_keys::Step;

static void TestKeys() {
  page_keys::KeyState state;
  page_keys::PageKeys none;
  Expect(page_keys::OnPress(state, none, true, 113, "alt+left") == Step::kPass,
         "until Dart has sent pageKeys the page gets every key");
  Expect(!page_keys::OnRelease(state, true, 113), "and its release");

  page_keys::PageKeys keys{{"alt+left", "ctrl+tab", "ctrl+k"}, {"ctrl+k"}};
  // Once: a key in ahead is Harness's, and the page sees neither it nor its release.
  Expect(page_keys::OnPress(state, keys, true, 113, "alt+left") == Step::kSend, "Harness's key");
  Expect(page_keys::OnPress(state, keys, true, 113, "alt+left") == Step::kSendRepeat,
         "a held Harness key repeats as a repeat");
  Expect(page_keys::OnRelease(state, true, 113), "its release is not the page's");
  Expect(!page_keys::OnRelease(state, true, 113), "a second release is");
  Expect(page_keys::OnPress(state, keys, true, 45, "ctrl+k") == Step::kSendAndLeave,
         "a prefix also gives Flutter the rest of the sequence");
  Expect(page_keys::OnPress(state, keys, false, 45, "k") == Step::kEat,
         "Ctrl let go while the prefix is held: no stroke of Harness's, and not the page's");
  Expect(page_keys::OnRelease(state, false, 45), "the prefix's release");
  for (const char* page_key : {"ctrl+c", "ctrl+d", "ctrl+r", "ctrl+l", "ctrl+z", "ctrl+a", "p", ""}) {
    Expect(page_keys::OnPress(state, keys, true, 54, page_key) == Step::kPass, page_key);
    Expect(!page_keys::OnRelease(state, true, 54), page_key);
  }
  Expect(page_keys::OnPress(state, keys, false, 113, "alt+left") == Step::kPass,
         "outside a page, Flutter's own keymap has the key");
  // The page has the keys back before that key's release: it never saw the press, so not the release either.
  Expect(page_keys::OnRelease(state, true, 113), "a release whose press the page never saw");
  Expect(page_keys::OnPress(state, keys, false, 38, "a") == Step::kPass, "a in Flutter");
  Expect(!page_keys::OnRelease(state, false, 38), "its release is Flutter's");
}

static page_keys::FocusMove Move() { return page_keys::FocusMove{}; }

static void TestAcceptFocus() {
  page_keys::FocusMove move = Move();
  move.to_view = true;
  Expect(page_keys::AcceptFocus(move), "Flutter's view, with Flutter holding the keys");
  move.holder_in_page = true;
  Expect(!page_keys::AcceptFocus(move),
         "Flutter's view while a page holds the keys: Tab, an arrow or a key WebKit left moved it");
  move.pressed = true;
  Expect(page_keys::AcceptFocus(move), "a press on Flutter's view");
  move.pressed = false;
  move.granted = true;
  Expect(page_keys::AcceptFocus(move), "releasePage, a sequence's hand-off or the recovery from nobody");

  move = Move();
  move.holder_in_page = true;
  move.to_holder = true;
  Expect(page_keys::AcceptFocus(move), "the plugin's grab of the page that has the keys, or its prompt");
  move = Move();
  move.holder_in_page = true;
  Expect(!page_keys::AcceptFocus(move), "another page's script or the plugin's grab");
  move.pressed = true;
  Expect(page_keys::AcceptFocus(move), "a press on another page");
  move.pressed = false;
  move.granted = true;
  Expect(page_keys::AcceptFocus(move), "focusPage");

  move = Move();
  move.holder_in_page = true;
  move.within_holder_page = true;
  Expect(page_keys::AcceptFocus(move), "a move inside the page that has the keys: Tab to a prompt's buttons");

  move = Move();
  move.to_lost_page = true;
  Expect(page_keys::AcceptFocus(move),
         "WebKit's own grab of the page whose prompt just closed, before the runner gives the keys anywhere");
}

// Dart hears of a move into another page only when it did not ask for it (a press): focusPage's own grant answers
// it, and told again it would put the frame back on a page Dart's focus had left by then (a held pane key's next
// move), while the releasePage Dart sent for that move took the keys away.
static void TestTellsDart() {
  page_keys::FocusMove move = Move();
  move.pressed = true;
  Expect(page_keys::TellsDart(move, true), "a press on another page");
  Expect(!page_keys::TellsDart(move, false), "a press inside the page that has the keys");
  move = Move();
  move.granted = true;
  Expect(!page_keys::TellsDart(move, true), "focusPage's grant: Dart asked");
  move = Move();
  move.to_lost_page = true;
  Expect(!page_keys::TellsDart(move, true), "WebKit's grab of the page whose prompt closed: Dart has it still");
}

// KeyName(keyval, level0, level1, keycode, shift).
static void TestKeyName() {
  ExpectText(page_keys::KeyName('p', 'p', 'P', 33, false), "p", "QWERTY p");
  ExpectText(page_keys::KeyName('P', 'p', 'P', 33, true), "p", "Shift+P");
  // Russian З: no Latin on the key, so the US key at its place, as Flutter's derived layout.
  ExpectText(page_keys::KeyName(0x6da, 0x6da, 0x6fa, 33, false), "p", "Russian З is p");
  ExpectText(page_keys::KeyName(0x6c6, 0x6c6, 0x6e6, 38, false), "a", "Russian Ф is a");
  // German: Z where the US keyboard has Y.
  ExpectText(page_keys::KeyName('z', 'z', 'Z', 29, false), "z", "German z");
  // AZERTY: the digit is the shifted level.
  ExpectText(page_keys::KeyName('&', '&', '1', 10, false), "1", "AZERTY 1");
  ExpectText(page_keys::KeyName(0xfe20, 0xff09, 0xfe20, 23, true), "tab", "Shift+Tab");
  ExpectText(page_keys::KeyName(0xff51, 0xff51, 0xff51, 113, false), "left", "Left");
  ExpectText(page_keys::KeyName(0xff8d, 0xff8d, 0xff8d, 104, false), "enter", "keypad Enter");
  ExpectText(page_keys::KeyName(0xffc2, 0xffc2, 0xffc2, 71, false), "f5", "F5");
  ExpectText(page_keys::KeyName(0xffd5, 0xffd5, 0xffd5, 202, false), "f24", "F24");
  ExpectText(page_keys::KeyName('[', '[', '{', 34, false), "bracketleft", "[");
  ExpectText(page_keys::KeyName(0xffe3, 0xffe3, 0xffe3, 37, false), "", "Ctrl alone");
  ExpectText(page_keys::KeyName(0xffeb, 0xffeb, 0xffeb, 133, false), "", "Super alone");
  ExpectText(page_keys::KeyName(0xdf, 0xdf, '?', 20, false), "", "German ß: no key a binding names");
  // A symbol is named as Dart names Flutter's key for it: the character typed, and with Shift the key under a
  // US shifted symbol (keymap_keyboard.dart, _shiftedKeys).
  ExpectText(page_keys::KeyName('<', ',', '<', 59, true), "comma", "US Shift+comma");
  ExpectText(page_keys::KeyName('.', '.', ',', 61, false), "period", "Russian ./, key");
  ExpectText(page_keys::KeyName(',', '.', ',', 61, true), "comma", "Russian Shift on the ./, key");
  ExpectText(page_keys::KeyName(';', ',', ';', 59, true), "semicolon", "German Shift+comma is ;");
  ExpectText(page_keys::KeyName('<', '<', '>', 94, false), "", "German < key: Dart names none");
  ExpectText(page_keys::KeyName('\'', '\'', '"', 48, false), "quote", "'");
  ExpectText(page_keys::KeyName('"', '\'', '"', 48, true), "", "Shift+': Dart names none");
}

// The keymap's own entries for a keycode: GDK's lookup of a level a key does not have gives another key's.
static void TestLevelKeyval() {
  const std::vector<page_keys::Entry> control = {{0, 0, 0xffe3}};
  Expect(page_keys::LevelKeyval(control, 0, 0) == 0xffe3, "Ctrl's one level");
  Expect(page_keys::LevelKeyval(control, 0, 1) == 0, "Ctrl has no Shift level: no letter for Alt+Shift then Ctrl");
  const std::vector<page_keys::Entry> russian_a = {{0, 0, 'a'}, {0, 1, 'A'}, {1, 0, 0x6c6}, {1, 1, 0x6e6}};
  Expect(page_keys::LevelKeyval(russian_a, 1, 1) == 0x6e6, "the event's group and level");
  Expect(page_keys::LevelKeyval(russian_a, 2, 0) == 0, "a group the key has not");
}

static void TestStrokeText() {
  ExpectText(page_keys::StrokeText("p", true, true, true, true), "ctrl+alt+cmd+shift+p",
             "KeyStroke.toString()'s order");
  ExpectText(page_keys::StrokeText("left", false, true, false, false), "alt+left", "Alt+Left");
  ExpectText(page_keys::StrokeText("", true, false, false, false), "", "a modifier alone");
}

// A refused move to a widget below a page (a prompt that opened while another place had the keys) is kept for
// focusPage; the page itself, and a move inside the page that has the keys (taken, not refused), are not.
static void TestRemembersRefused() {
  Expect(page_keys::RemembersRefused(true, false), "a prompt opened while the terminal had the keys");
  Expect(!page_keys::RemembersRefused(false, false), "the page itself: the plugin's grab, a script's");
  Expect(!page_keys::RemembersRefused(true, true), "inside the page that has the keys");
}

// focusPage gives the remembered widget the keys only while it can take them; else the page.
static void TestTakesPageFocus() {
  Expect(page_keys::TakesPageFocus(true, true, true, true), "a prompt's field, shown");
  Expect(!page_keys::TakesPageFocus(false, true, true, true), "no longer below the page");
  Expect(!page_keys::TakesPageFocus(true, false, true, true), "hidden");
  Expect(!page_keys::TakesPageFocus(true, true, false, true), "not focusable");
  Expect(!page_keys::TakesPageFocus(true, true, true, false), "not sensitive");
}

static void TestFocusPage() {
  int page = 0, other = 0;
  Expect(!page_keys::FocusPageGrabs(&page, &page),
         "the page that has the keys already: a prompt in it keeps them, and nothing moves");
  Expect(page_keys::FocusPageGrabs(&other, &page), "another page has them");
  Expect(page_keys::FocusPageGrabs(nullptr, &page), "Flutter has them");
}

// releasePage gives Flutter's view the keys from a page. For Dart's ask (true) only from the page its last focusPage
// gave them to: one a press took since keeps them, and a refused ask or a press forgets the page asked for.
static void TestReleasesPage() {
  int page = 0, other = 0;
  Expect(page_keys::ReleasesPage(&page, false, nullptr), "a plain release frees whatever page has the keys");
  Expect(!page_keys::ReleasesPage(nullptr, false, nullptr), "Flutter has them: nothing to free");
  Expect(page_keys::ReleasesPage(&page, true, &page), "a release for the ask frees the page asked for");
  Expect(!page_keys::ReleasesPage(&other, true, &page), "a page a press took since keeps the keys");
  Expect(!page_keys::ReleasesPage(&page, true, nullptr),
         "a refused ask, or a press since, asked for no page: its release frees none");
  Expect(!page_keys::ReleasesPage(nullptr, true, &page), "Flutter has them: nothing to free");
}

static void TestNearestPage() {
  const std::vector<page_keys::Rect> pages = {{0, 30, 400, 600}, {404, 30, 400, 600}};
  Expect(page_keys::NearestPage(pages, {404, 30, 400, 600}) == 1, "the page at the rect");
  Expect(page_keys::NearestPage(pages, {405.5, 31, 399, 599}) == 1, "within the slack");
  Expect(page_keys::NearestPage(pages, {407, 30, 400, 600}) == -1, "3 px off is no page");
  Expect(page_keys::NearestPage({}, {0, 30, 400, 600}) == -1, "no page shown");
  const std::vector<page_keys::Rect> close = {{0, 0, 100, 100}, {1, 0, 100, 100}};
  Expect(page_keys::NearestPage(close, {1, 0, 100, 100}) == 1, "the nearest of two");
}

// WebKit sends a key its page left back through GTK, and passes on the next key it gets.
static void TestPassedKeys() {
  int page = 0, other = 0;
  page_keys::PassedKeys passed;
  passed.Add({100, 37, true, &page});
  passed.Add({101, 56, true, &other});
  Expect(passed.Find(100, 37, false) == nullptr, "its release is another key");
  Expect(passed.Find(102, 37, true) == nullptr, "a later press of the same key is another key");
  Expect(passed.Find(100, 37, true) == &page, "the press the window passed to the page, sent back");
  // Each copy of a key goes to its page: an input method's (IBus with its snooper off puts the key back with
  // the same time), then WebKit's own sending back.
  Expect(passed.Find(100, 37, true) == &page, "known again: an input method's copy came first");
  Expect(passed.Find(101, 56, true) == &other, "each key with its own page");

  // A page busy for 2 s: 11 letters, each pressed and let go, all sent back once it is done.
  page_keys::PassedKeys busy;
  for (uint32_t key = 0; key < 22; key++) {
    busy.Add({5000 + key * 40, static_cast<uint16_t>(24 + key / 2), key % 2 == 0, &page});
  }
  for (uint32_t key = 0; key < 22; key++) {
    Expect(busy.Find(5000 + key * 40, static_cast<uint16_t>(24 + key / 2), key % 2 == 0) == &page,
           "every key a busy page queued is known when it comes back");
  }
  // Kept by age: a key a minute older than the newest is forgotten, across the X clock's wrap too.
  page_keys::PassedKeys aged;
  aged.Add({0xfffff000u, 38, true, &page});
  aged.Add({0xfffff000u + page_keys::PassedKeys::kKeptMs, 39, true, &page});
  Expect(aged.Find(0xfffff000u, 38, true) == &page, "a minute old is kept");
  aged.Add({0xfffff000u + page_keys::PassedKeys::kKeptMs + 1, 40, true, &page});
  Expect(aged.Find(0xfffff000u, 38, true) == nullptr, "older than a minute is forgotten");
  // A key made with no time (GDK_CURRENT_TIME, an input method's) cannot be told from another, and clears none.
  page_keys::PassedKeys timeless;
  // Past 2^31 ms of X time, a key with no time looks far newer than the one kept.
  timeless.Add({0x90000000u, 38, true, &page});
  timeless.Add({0, 39, true, &page});
  Expect(timeless.Find(0x90000000u, 38, true) == &page, "a key with no time clears none");
  Expect(timeless.Find(0, 39, true) == nullptr, "a key with no time is not kept");
  page_keys::PassedKeys many;
  for (uint32_t key = 0; key <= page_keys::PassedKeys::kMost; key++) many.Add({key, 38, true, &page});
  Expect(many.Find(0, 38, true) == nullptr, "at most kMost are kept");
  Expect(many.Find(page_keys::PassedKeys::kMost, 38, true) == &page, "the latest is kept");
}

// Where a key WebKit sends back goes: on to the page that has the keys, to its page when they moved on, shown or
// hidden (a picker over it), and nowhere once its page went.
static void TestResendTo() {
  Expect(page_keys::ResendTo(true, true) == page_keys::Resend::kOnward, "its page has the keys");
  Expect(page_keys::ResendTo(false, true) == page_keys::Resend::kToPage, "the keys moved on, or the page is hidden");
  Expect(page_keys::ResendTo(false, false) == page_keys::Resend::kDrop, "its page went: never Flutter's view");
}

static void TestRecoverFromNobody() {
  page_keys::Recovery recovery = page_keys::RecoverFromNobody(true, true);
  Expect(recovery.to_page && !recovery.released,
         "a page's prompt closed: the keys go back to the page, which Dart still has focused");
  recovery = page_keys::RecoverFromNobody(true, false);
  Expect(!recovery.to_page && recovery.released, "the page went or is hidden: Flutter's view, and Dart is told");
  recovery = page_keys::RecoverFromNobody(false, false);
  Expect(!recovery.to_page && !recovery.released, "Flutter's own widget went: Flutter's view, nothing to tell");
}

int main() {
  TestKeys();
  TestAcceptFocus();
  TestTellsDart();
  TestFocusPage();
  TestReleasesPage();
  TestRemembersRefused();
  TestTakesPageFocus();
  TestPassedKeys();
  TestRecoverFromNobody();
  TestResendTo();
  TestKeyName();
  TestLevelKeyval();
  TestStrokeText();
  TestNearestPage();
  if (failures != 0) {
    std::fprintf(stderr, "%d failed\n", failures);
    return EXIT_FAILURE;
  }
  std::printf("page_keys_test passed\n");
  return EXIT_SUCCESS;
}
