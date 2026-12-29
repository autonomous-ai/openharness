#include "page_keyboard.h"

#include <commctrl.h>
#include <flutter/standard_method_codec.h>
#include <flutter_windows.h>

#include <set>
#include <string>
#include <utility>

#include "page_keys.h"

// page_keys.h names its virtual keys by number so its test builds without
// windows.h: they must be windows.h's.
static_assert(
    page_keys::vk::kBack == VK_BACK && page_keys::vk::kTab == VK_TAB &&
        page_keys::vk::kReturn == VK_RETURN &&
        page_keys::vk::kEscape == VK_ESCAPE &&
        page_keys::vk::kSpace == VK_SPACE &&
        page_keys::vk::kPrior == VK_PRIOR && page_keys::vk::kNext == VK_NEXT &&
        page_keys::vk::kEnd == VK_END && page_keys::vk::kHome == VK_HOME &&
        page_keys::vk::kLeft == VK_LEFT && page_keys::vk::kUp == VK_UP &&
        page_keys::vk::kRight == VK_RIGHT && page_keys::vk::kDown == VK_DOWN &&
        page_keys::vk::kInsert == VK_INSERT &&
        page_keys::vk::kDelete == VK_DELETE && page_keys::vk::kF1 == VK_F1 &&
        page_keys::vk::kF24 == VK_F24 && page_keys::vk::kOem1 == VK_OEM_1 &&
        page_keys::vk::kOemPlus == VK_OEM_PLUS &&
        page_keys::vk::kOemComma == VK_OEM_COMMA &&
        page_keys::vk::kOemMinus == VK_OEM_MINUS &&
        page_keys::vk::kOemPeriod == VK_OEM_PERIOD &&
        page_keys::vk::kOem2 == VK_OEM_2 && page_keys::vk::kOem3 == VK_OEM_3 &&
        page_keys::vk::kOem4 == VK_OEM_4 && page_keys::vk::kOem5 == VK_OEM_5 &&
        page_keys::vk::kOem6 == VK_OEM_6 && page_keys::vk::kOem7 == VK_OEM_7,
    "page_keys.h's virtual keys are windows.h's");

namespace {

constexpr UINT_PTR kSubclassId = 0x6414;
// Bounds: far more than a window has pages, a window tree is deep, or a
// keymap binds.
constexpr int kMostChildren = 256;
constexpr int kMostDepth = 64;
constexpr size_t kMostStrokes = 1024;

bool Down(int key) { return (::GetAsyncKeyState(key) & 0x8000) != 0; }

bool Pressed() {
  return Down(VK_LBUTTON) || Down(VK_RBUTTON) || Down(VK_MBUTTON) ||
         Down(VK_XBUTTON1) || Down(VK_XBUTTON2);
}

// The modifiers held now. A page's key reaches the window a moment after it
// went down, through WebView2; the modifiers are held still.
page_keys::Modifiers HeldModifiers() {
  page_keys::Modifiers mods;
  mods.left_ctrl = Down(VK_LCONTROL);
  mods.right_ctrl = Down(VK_RCONTROL);
  mods.left_alt = Down(VK_LMENU);
  mods.right_alt = Down(VK_RMENU);
  mods.shift = Down(VK_SHIFT);
  mods.win = Down(VK_LWIN) || Down(VK_RWIN);
  return mods;
}

std::set<std::string> Strokes(const flutter::EncodableMap& args,
                              const char* name) {
  std::set<std::string> strokes;
  const auto found = args.find(flutter::EncodableValue(name));
  if (found == args.end()) return strokes;
  const auto* list = std::get_if<flutter::EncodableList>(&found->second);
  if (list == nullptr) return strokes;
  for (size_t i = 0; i < list->size() && i < kMostStrokes; i++) {
    if (const auto* stroke = std::get_if<std::string>(&(*list)[i])) {
      strokes.insert(*stroke);
    }
  }
  return strokes;
}

bool Number(const flutter::EncodableMap& args, const char* name,
            double* value) {
  const auto found = args.find(flutter::EncodableValue(name));
  if (found == args.end()) return false;
  if (const auto* number = std::get_if<double>(&found->second)) {
    *value = *number;
    return true;
  }
  if (const auto* number = std::get_if<int32_t>(&found->second)) {
    *value = *number;
    return true;
  }
  if (const auto* number = std::get_if<int64_t>(&found->second)) {
    *value = static_cast<double>(*number);
    return true;
  }
  return false;
}

}  // namespace

HarnessPageKeyboard::HarnessPageKeyboard(flutter::BinaryMessenger* messenger,
                                         HWND window, HWND view)
    : window_(window),
      view_(view),
      page_key_message_(::RegisterWindowMessageW(L"HarnessPageKey")),
      page_focused_message_(::RegisterWindowMessageW(L"HarnessPageFocused")),
      focus_page_message_(::RegisterWindowMessageW(L"HarnessFocusPage")),
      to_view_message_(::RegisterWindowMessageW(L"HarnessPageToView")) {
  channel_ = std::make_unique<flutter::MethodChannel<flutter::EncodableValue>>(
      messenger, "harness/page_keyboard",
      &flutter::StandardMethodCodec::GetInstance());
  // Holds this: the destructor removes the handler before this goes.
  channel_->SetMethodCallHandler([this](const auto& call, auto result) {
    const auto* args = std::get_if<flutter::EncodableMap>(call.arguments());
    const std::string& method = call.method_name();
    if (method == "pageKeys" && args != nullptr) {
      keys_ = {Strokes(*args, "ahead"), Strokes(*args, "prefixes")};
      result->Success();
    } else if (method == "focusPage" && args != nullptr) {
      result->Success(flutter::EncodableValue(FocusPage(*args)));
    } else if (method == "releasePage") {
      // As macOS and Linux: nothing or false is a plain release, true one for
      // Dart's ask.
      const flutter::EncodableValue* value = call.arguments();
      const bool none = value == nullptr || value->IsNull();
      const bool* for_ask = none ? nullptr : std::get_if<bool>(value);
      if (none || for_ask != nullptr) {
        result->Success(flutter::EncodableValue(
            ReleasePage(for_ask != nullptr && *for_ask)));
      } else {
        result->Error("INVALID_ARGUMENT", "expected true or none");
      }
    } else {
      result->NotImplemented();
    }
  });
  subclassed_ = ::SetWindowSubclass(view_, ViewProc, kSubclassId,
                                    reinterpret_cast<DWORD_PTR>(this)) != FALSE;
}

HarnessPageKeyboard::~HarnessPageKeyboard() {
  channel_->SetMethodCallHandler(nullptr);
  if (subclassed_) {
    ::RemoveWindowSubclass(view_, ViewProc, kSubclassId);
  }
}

std::optional<LRESULT> HarnessPageKeyboard::HandleMessage(UINT message,
                                                          WPARAM wparam,
                                                          LPARAM lparam) {
  if (message == 0) return std::nullopt;
  if (message == page_key_message_) return OnPageKey(wparam, lparam);
  if (message == page_focused_message_) {
    OnPageFocused();
    return 0;
  }
  return std::nullopt;
}

bool HarnessPageKeyboard::OnActivate(WPARAM wparam) {
  if (LOWORD(wparam) == WA_INACTIVE) {
    // A held key's release goes to another app.
    held_ = {};
    return holder_ != nullptr;
  }
  const bool shown = holder_ != nullptr && ::IsWindow(holder_) &&
                     ::IsWindowVisible(holder_);
  switch (page_keys::OnActivate(holder_ != nullptr, shown)) {
    case page_keys::Activate::kView:
      return false;
    case page_keys::Activate::kPage:
      if (GiveTo(holder_)) return true;
      break;
    case page_keys::Activate::kReleased:
      break;
  }
  holder_ = nullptr;
  channel_->InvokeMethod("pageReleased", nullptr);
  return false;
}

LRESULT CALLBACK HarnessPageKeyboard::ViewProc(HWND view, UINT message,
                                               WPARAM wparam, LPARAM lparam,
                                               UINT_PTR id, DWORD_PTR data) {
  auto* keyboard = reinterpret_cast<HarnessPageKeyboard*>(data);
  if (message == WM_NCDESTROY) {
    ::RemoveWindowSubclass(view, ViewProc, id);
    keyboard->subclassed_ = false;
  } else if (const std::optional<LRESULT> answer =
                 keyboard->OnViewMessage(message, wparam)) {
    return *answer;
  }
  return ::DefSubclassProc(view, message, wparam, lparam);
}

std::optional<LRESULT> HarnessPageKeyboard::OnViewMessage(UINT message,
                                                          WPARAM wparam) {
  if (message != 0 && message == to_view_message_) {
    if (holder_ == nullptr && PageOf(::GetFocus()) != nullptr) {
      ::SetFocus(view_);
    }
    return 0;
  }
  switch (message) {
    case WM_KILLFOCUS: {
      const HWND page = PageOf(reinterpret_cast<HWND>(wparam));
      if (page == nullptr) return std::nullopt;
      const bool granted = page == grant_;
      if (page_keys::AcceptIntoPage(false, Pressed(), granted)) {
        Took(page, granted);
      } else {
        // Never inside WM_KILLFOCUS: Flutter's view takes the keys back next.
        ::PostMessageW(view_, to_view_message_, 0, 0);
      }
      // Flutter's view stays focused to the engine either way: a blur would
      // make Dart's next focus request take the keys back from the page.
      return 0;
    }
    case WM_LBUTTONDOWN:
    case WM_RBUTTONDOWN:
    case WM_MBUTTONDOWN:
    case WM_XBUTTONDOWN:
    case WM_POINTERDOWN:
      // A press on Flutter's view takes the keys back; it takes no focus by
      // itself.
      if (holder_ != nullptr || PageOf(::GetFocus()) != nullptr) {
        holder_ = nullptr;
        grant_ = nullptr;
        asked_ = nullptr;
        ::SetFocus(view_);
      }
      return std::nullopt;
  }
  return std::nullopt;
}

HWND HarnessPageKeyboard::PageOf(HWND window) const {
  HWND child = window;
  for (int depth = 0; child != nullptr && depth < kMostDepth; depth++) {
    const HWND parent = ::GetAncestor(child, GA_PARENT);
    // The plugin parents each page on the window, or on Flutter's view if it
    // registered before the view had the window for a parent.
    if (parent == window_ || parent == view_) {
      return child == view_ ? nullptr : child;
    }
    child = parent;
  }
  return nullptr;
}

std::vector<HWND> HarnessPageKeyboard::Pages() const {
  std::vector<HWND> pages;
  for (const HWND parent : {window_, view_}) {
    int seen = 0;
    for (HWND child = ::GetWindow(parent, GW_CHILD);
         child != nullptr && seen < kMostChildren;
         child = ::GetWindow(child, GW_HWNDNEXT), seen++) {
      if (child != view_ && ::IsWindowVisible(child)) pages.push_back(child);
    }
  }
  return pages;
}

page_keys::Rect HarnessPageKeyboard::RectOf(HWND page) const {
  RECT frame{};
  ::GetWindowRect(page, &frame);
  ::MapWindowPoints(HWND_DESKTOP, view_, reinterpret_cast<POINT*>(&frame), 2);
  return page_keys::LogicalRect(frame.left, frame.top, frame.right,
                                frame.bottom,
                                ::FlutterDesktopGetDpiForHWND(view_));
}

LRESULT HarnessPageKeyboard::OnPageKey(WPARAM wparam, LPARAM lparam) {
  const auto vk = static_cast<uint32_t>(wparam);
  const page_keys::KeyMessage key =
      page_keys::KeyMessageOf(static_cast<uint32_t>(lparam));
  if (key.up) return page_keys::OnRelease(held_, vk) ? 1 : 0;
  const std::string stroke = page_keys::StrokeText(
      vk, key.scancode, key.extended, HeldModifiers());
  const page_keys::Step step =
      page_keys::OnPress(held_, keys_, vk, key.was_down, stroke);
  if (step == page_keys::Step::kPass) return 0;
  if (step == page_keys::Step::kEat) return 1;
  flutter::EncodableMap args{
      {flutter::EncodableValue("stroke"), flutter::EncodableValue(stroke)}};
  // A held key repeats its press: Dart runs a repeat only for a repeatable
  // command, as from a terminal.
  if (step == page_keys::Step::kSendRepeat) {
    args[flutter::EncodableValue("repeat")] = flutter::EncodableValue(true);
  }
  channel_->InvokeMethod(
      "pageKey", std::make_unique<flutter::EncodableValue>(std::move(args)));
  // The rest of a sequence is plain keys, the page's by the rule: Flutter's
  // keymap reads them, and Dart gives the page the keys back once it is over.
  // Posted, not inside WebView2's own event.
  if (step == page_keys::Step::kSendAndLeave) {
    holder_ = nullptr;
    ::PostMessageW(view_, to_view_message_, 0, 0);
  }
  return 1;
}

void HarnessPageKeyboard::OnPageFocused() {
  // Where the keys are now, not where WebView2 saw them go: a press on
  // Flutter's view may have taken them back since.
  const HWND page = PageOf(::GetFocus());
  if (page == nullptr) return;
  const bool granted = page == grant_;
  if (page == holder_) {
    if (granted) grant_ = nullptr;
    return;
  }
  // From the page that has the keys into another, or past a WM_KILLFOCUS that
  // named no window.
  if (!page_keys::AcceptIntoPage(holder_ != nullptr, Pressed(), granted)) {
    // Posted, not inside WebView2's own event.
    ::PostMessageW(view_, to_view_message_, 0, 0);
    return;
  }
  Took(page, granted);
}

void HarnessPageKeyboard::Took(HWND page, bool granted) {
  if (granted) {
    grant_ = nullptr;
    // WebView2 moved the keys after focusPage answered: still Dart's ask.
    asked_ = page;
  } else {
    // A press: a release for an earlier ask is not this page's.
    asked_ = nullptr;
  }
  if (page_keys::TellsDart(page != holder_, granted)) TellPageKeyboard(page);
  holder_ = page;
}

bool HarnessPageKeyboard::GiveTo(HWND page) {
  RECT frame{};
  ::GetWindowRect(page, &frame);
  POINT centre{frame.left + (frame.right - frame.left) / 2,
               frame.top + (frame.bottom - frame.top) / 2};
  ::ScreenToClient(::GetParent(page), &centre);
  grant_ = page;
  // The plugin's top-level window delegate answers it, through
  // FlutterWindow::MessageHandler; WebView2 may move the focus later.
  if (focus_page_message_ == 0 ||
      ::SendMessageW(window_, focus_page_message_, 0,
                     MAKELPARAM(centre.x, centre.y)) == 0) {
    grant_ = nullptr;
    return false;
  }
  return true;
}

bool HarnessPageKeyboard::FocusPage(const flutter::EncodableMap& args) {
  // A refused ask asks for no page: its release frees none.
  asked_ = nullptr;
  page_keys::Rect wanted{};
  if (!Number(args, "x", &wanted.x) || !Number(args, "y", &wanted.y) ||
      !Number(args, "width", &wanted.width) ||
      !Number(args, "height", &wanted.height)) {
    return false;
  }
  const std::vector<HWND> pages = Pages();
  std::vector<page_keys::Rect> rects;
  for (const HWND page : pages) rects.push_back(RectOf(page));
  const int nearest = page_keys::NearestPage(rects, wanted);
  if (nearest < 0) return false;
  const HWND page = pages[nearest];
  if (!page_keys::FocusPageMoves(PageOf(::GetFocus()), page)) {
    holder_ = page;
    asked_ = page;
    return true;
  }
  // Not yet when WebView2 moves it later: Dart asks again a frame on.
  if (!GiveTo(page) || PageOf(::GetFocus()) != page) return false;
  asked_ = page;
  return true;
}

bool HarnessPageKeyboard::ReleasePage(bool for_ask) {
  const bool frees = page_keys::ReleasesPage(holder_, for_ask, asked_);
  // A grant still on its way is the ask's own.
  grant_ = nullptr;
  if (for_ask && !frees) return false;
  holder_ = nullptr;
  asked_ = nullptr;
  if (PageOf(::GetFocus()) != nullptr) ::SetFocus(view_);
  return frees;
}

void HarnessPageKeyboard::TellPageKeyboard(HWND page) {
  const page_keys::Rect rect = RectOf(page);
  channel_->InvokeMethod(
      "pageKeyboard",
      std::make_unique<flutter::EncodableValue>(flutter::EncodableMap{
          {flutter::EncodableValue("x"), flutter::EncodableValue(rect.x)},
          {flutter::EncodableValue("y"), flutter::EncodableValue(rect.y)},
          {flutter::EncodableValue("width"),
           flutter::EncodableValue(rect.width)},
          {flutter::EncodableValue("height"),
           flutter::EncodableValue(rect.height)},
      }));
}
