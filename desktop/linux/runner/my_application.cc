#include "my_application.h"

#include <flutter_linux/flutter_linux.h>
#include <gtk/gtk.h>
#ifdef GDK_WINDOWING_X11
#include <gdk/gdkx.h>
#endif

#include <set>
#include <string>
#include <vector>

#include "flutter/generated_plugin_registrant.h"
#include "method_responses.h"
#include "page_keys.h"

// page_keys.h names its keysyms by number so its test builds without GDK: they must be GDK's.
static_assert(page_keys::keysym::kLeft == GDK_KEY_Left && page_keys::keysym::kUp == GDK_KEY_Up &&
              page_keys::keysym::kRight == GDK_KEY_Right && page_keys::keysym::kDown == GDK_KEY_Down &&
              page_keys::keysym::kHome == GDK_KEY_Home && page_keys::keysym::kEnd == GDK_KEY_End &&
              page_keys::keysym::kPageUp == GDK_KEY_Page_Up &&
              page_keys::keysym::kPageDown == GDK_KEY_Page_Down &&
              page_keys::keysym::kInsert == GDK_KEY_Insert && page_keys::keysym::kDelete == GDK_KEY_Delete &&
              page_keys::keysym::kBackSpace == GDK_KEY_BackSpace && page_keys::keysym::kTab == GDK_KEY_Tab &&
              page_keys::keysym::kIsoLeftTab == GDK_KEY_ISO_Left_Tab &&
              page_keys::keysym::kReturn == GDK_KEY_Return &&
              page_keys::keysym::kKpEnter == GDK_KEY_KP_Enter &&
              page_keys::keysym::kEscape == GDK_KEY_Escape && page_keys::keysym::kSpace == GDK_KEY_space &&
              page_keys::keysym::kF1 == GDK_KEY_F1 && page_keys::keysym::kF24 == GDK_KEY_F24,
              "page_keys.h's keysyms are GDK's");

struct _MyApplication {
  GtkApplication parent_instance;
  char** dart_entrypoint_arguments;
  FlMethodChannel* community_channel;
  FlValue* pending_links;
  gboolean links_ready;
};

G_DEFINE_TYPE(MyApplication, my_application, GTK_TYPE_APPLICATION)

// Buffer cold-start links until Dart has installed its receiver.
static void community_method_call_cb(FlMethodChannel* channel,
                                    FlMethodCall* call, gpointer user_data) {
  MyApplication* self = MY_APPLICATION(user_data);
  if (g_strcmp0(fl_method_call_get_name(call), "ready") != 0) {
    g_autoptr(FlMethodResponse) response = FL_METHOD_RESPONSE(fl_method_not_implemented_response_new());
    fl_method_call_respond(call, response, nullptr);
    return;
  }
  self->links_ready = TRUE;
  g_autoptr(FlMethodResponse) response = FL_METHOD_RESPONSE(fl_method_success_response_new(self->pending_links));
  fl_method_call_respond(call, response, nullptr);
  fl_value_unref(self->pending_links);
  self->pending_links = fl_value_new_list();
}

// Called when first Flutter frame received.
static void first_frame_cb(MyApplication* self, FlView* view) {
  gtk_widget_show(gtk_widget_get_toplevel(GTK_WIDGET(view)));
}

// Reads a native image off the GTK clipboard, as PNG bytes.
static FlMethodResponse* read_clipboard_image_png() {
  GtkClipboard* clipboard = gtk_clipboard_get(GDK_SELECTION_CLIPBOARD);
  GdkPixbuf* pixbuf = gtk_clipboard_wait_for_image(clipboard);
  if (pixbuf == nullptr) {
    // No image on the clipboard (the normal case for a plain-text paste) — the Dart side falls
    // back to today's text-paste behaviour.
    return success_response(fl_value_new_null());
  }

  gchar* buffer = nullptr;
  gsize buffer_size = 0;
  g_autoptr(GError) error = nullptr;
  FlMethodResponse* response;
  if (gdk_pixbuf_save_to_buffer(pixbuf, &buffer, &buffer_size, "png", &error, nullptr)) {
    g_autoptr(FlValue) bytes = fl_value_new_uint8_list(
        reinterpret_cast<const uint8_t*>(buffer), buffer_size);
    response = FL_METHOD_RESPONSE(fl_method_success_response_new(bytes));
    g_free(buffer);
  } else {
    response = FL_METHOD_RESPONSE(fl_method_error_response_new(
        "ENCODE_FAILED",
        error != nullptr ? error->message : "failed to encode the clipboard image as PNG",
        nullptr));
  }
  g_object_unref(pixbuf);
  return response;
}

// Writes PNG bytes onto the GTK clipboard, replacing whatever was there — the LOCAL half of
// native image drag-drop (`_dropImage` in pane_grid.dart): when the pane's machine is this same
// computer, the app puts the dropped image on ITS OWN clipboard directly instead of sending it
// over the terminal wire, then forwards a Ctrl+V so the engine reads it exactly as it already
// does for an ordinary local clipboard paste. GTK's clipboard API works in terms of a decoded
// GdkPixbuf, not raw encoded bytes, unlike the read side above (which can hand back raw PNG bytes
// directly) — hence decoding through a loader here.
static FlMethodResponse* write_clipboard_image_png(FlValue* args) {
  if (args == nullptr || fl_value_get_type(args) != FL_VALUE_TYPE_UINT8_LIST) {
    return FL_METHOD_RESPONSE(fl_method_error_response_new(
        "INVALID_ARGUMENT", "expected PNG bytes", nullptr));
  }
  const uint8_t* bytes = fl_value_get_uint8_list(args);
  size_t length = fl_value_get_length(args);

  g_autoptr(GdkPixbufLoader) loader = gdk_pixbuf_loader_new();
  gdk_pixbuf_loader_write(loader, bytes, length, nullptr);
  gdk_pixbuf_loader_close(loader, nullptr);
  GdkPixbuf* pixbuf = gdk_pixbuf_loader_get_pixbuf(loader);
  if (pixbuf == nullptr) {
    return success_response(fl_value_new_bool(FALSE));
  }

  GtkClipboard* clipboard = gtk_clipboard_get(GDK_SELECTION_CLIPBOARD);
  gtk_clipboard_set_image(clipboard, pixbuf);
  return success_response(fl_value_new_bool(TRUE));
}

// The files the GTK clipboard holds, as paths in the order they were copied — what a file
// manager's Copy puts there (Nautilus, Dolphin, Thunar and the rest all offer `text/uri-list`).
// An empty list when the clipboard holds none. A URI that is not a local file — a remote mount
// with no path here — is left out.
static FlMethodResponse* read_clipboard_file_paths() {
  GtkClipboard* clipboard = gtk_clipboard_get(GDK_SELECTION_CLIPBOARD);
  g_autoptr(FlValue) paths = fl_value_new_list();
  g_auto(GStrv) uris = gtk_clipboard_wait_for_uris(clipboard);
  if (uris != nullptr) {
    for (gchar** uri = uris; *uri != nullptr; uri++) {
      g_autofree gchar* path = g_filename_from_uri(*uri, nullptr, nullptr);
      if (path != nullptr) {
        fl_value_append_take(paths, fl_value_new_string(path));
      }
    }
  }
  return FL_METHOD_RESPONSE(fl_method_success_response_new(paths));
}

// Dart calls into this channel to read/write a native image on the GTK clipboard. Flutter's own
// `Clipboard` API only ever sees text/plain — see terminal_panel.dart's `_paste()` — so a real
// image (a screenshot, "Copy Image" from a browser, ...) needs this native round trip instead.
// It also answers for the FILES a clipboard holds (`readFilePaths`), which that API cannot see
// either. Mirrors macOS's `harness/clipboard_image` channel (MainFlutterWindow.swift).
static void clipboard_image_method_call_cb(FlMethodChannel* channel,
                                            FlMethodCall* method_call,
                                            gpointer user_data) {
  g_autoptr(FlMethodResponse) response = nullptr;
  const gchar* method = fl_method_call_get_name(method_call);
  if (g_strcmp0(method, "readImagePng") == 0) {
    response = read_clipboard_image_png();
  } else if (g_strcmp0(method, "writeImagePng") == 0) {
    response = write_clipboard_image_png(fl_method_call_get_args(method_call));
  } else if (g_strcmp0(method, "readFilePaths") == 0) {
    response = read_clipboard_file_paths();
  } else {
    response = FL_METHOD_RESPONSE(fl_method_not_implemented_response_new());
  }
  fl_method_call_respond(method_call, response, nullptr);
}

// The app's command key is Meta — ⌘ on a Mac. A PC keyboard's logo key reaches
// GTK as Super, which Flutter's Linux embedder maps to its own `superKey`
// rather than to meta, so HardwareKeyboard.isMetaPressed never saw it and no
// ⌘ shortcut could fire. Rewrite the key and its modifier bit before FlView's
// own handler (the class default, which runs after this) reads the event.
static gboolean super_as_meta_cb(GtkWidget* widget, GdkEventKey* event,
                                 gpointer user_data) {
  if (event->keyval == GDK_KEY_Super_L) {
    event->keyval = GDK_KEY_Meta_L;
  } else if (event->keyval == GDK_KEY_Super_R) {
    event->keyval = GDK_KEY_Meta_R;
  }
  if (event->state & GDK_SUPER_MASK) {
    event->state = static_cast<GdkModifierType>(event->state | GDK_META_MASK);
  }
  return FALSE;
}

// Held for the app's lifetime (same scope as the window itself), never unreffed — there is no
// natural teardown point before process exit, the same reason `fl_register_plugins` below registers
// its plugins on `view` with no matching cleanup in this function.
static void install_clipboard_image_channel(FlView* view) {
  FlMethodChannel* channel = fl_method_channel_new(
      fl_engine_get_binary_messenger(fl_view_get_engine(view)), "harness/clipboard_image",
      FL_METHOD_CODEC(fl_standard_method_codec_new()));
  fl_method_channel_set_method_call_handler(
      channel, clipboard_image_method_call_cb, nullptr, nullptr);
}

// True under a tiling compositor (Hyprland — Omarchy's — sway, niri, river,
// i3). Windows there carry no title bar: the compositor places them and a key
// closes them, so a GTK header bar is a strip of chrome no other app has.
static gboolean is_tiling_session() {
  const gchar* sockets[] = {"HYPRLAND_INSTANCE_SIGNATURE", "SWAYSOCK",
                            "NIRI_SOCKET", "I3SOCK"};
  for (const gchar* name : sockets) {
    const gchar* value = g_getenv(name);
    if (value != nullptr && value[0] != '\0') return TRUE;
  }
  const gchar* desktop = g_getenv("XDG_CURRENT_DESKTOP");
  if (desktop == nullptr) return FALSE;
  g_auto(GStrv) names = g_strsplit(desktop, ":", -1);
  for (gchar** name = names; *name != nullptr; name++) {
    if (g_ascii_strcasecmp(*name, "Hyprland") == 0 ||
        g_ascii_strcasecmp(*name, "sway") == 0 ||
        g_ascii_strcasecmp(*name, "niri") == 0 ||
        g_ascii_strcasecmp(*name, "river") == 0 ||
        g_ascii_strcasecmp(*name, "i3") == 0) {
      return TRUE;
    }
  }
  return FALSE;
}

// The viewer plugin cuts each viewer's rectangle out of the input shape of FlView's parent window:
// the app's own, where X then gives the mouse to whatever is behind Tim (#6245). A viewer lies
// above FlView and gets its mouse without a hole, so the plugin is given a window to cut that is
// never shown. FlView is realized by now and stays in the app's window.
static void keep_input_shape_whole(GtkWidget* view) {
  GdkWindowAttr attributes = {};
  attributes.window_type = GDK_WINDOW_CHILD;
  attributes.wclass = GDK_INPUT_ONLY;
  attributes.width = attributes.height = 1;
  GdkWindow* unseen = gdk_window_new(gtk_widget_get_window(view), &attributes, 0);
  if (unseen == nullptr) {
    g_warning("No window to keep the app's input shape whole: a viewer may let clicks through.");
    return;
  }
  gtk_widget_set_parent_window(view, unseen);
}

// Whether the press being handled right now is in this widget, not only somewhere in the window.
static gboolean is_pressed(GtkWidget* widget) {
  g_autoptr(GdkEvent) event = gtk_get_current_event();
  const GdkEventType type = event != nullptr ? gdk_event_get_event_type(event) : GDK_NOTHING;
  if (type != GDK_BUTTON_PRESS && type != GDK_TOUCH_BEGIN) return FALSE;
  GtkWidget* pressed = gtk_get_event_widget(event);
  return pressed != nullptr &&
         (pressed == widget || gtk_widget_is_ancestor(pressed, widget));
}

// A web page's keyboard (#6414), on the channel harness/page_keyboard, as on macOS. Held for the app's
// lifetime, as its window is.
struct PageKeyboard {
  GtkWindow* window;
  GtkWidget* view;
  FlMethodChannel* channel;
  // The widget that has the keyboard, and the page it is in (null for Flutter's). Never one that has gone:
  // a widget that goes leaves the focus to nobody first (recover_cb).
  GtkWidget* holder;
  GtkWidget* holder_page;
  // What the runner itself gives the keyboard to (a page for focusPage or the recovery from nobody; Flutter's view
  // for releasePage, a sequence's hand-off or that recovery), only while it does.
  GtkWidget* grant;
  page_keys::PageKeys keys;
  page_keys::KeyState held;
  page_keys::PassedKeys passed;
  // Whether a page had the keys when GTK left them with nobody, and that page (a weak pointer: null once it
  // went), until recover_cb says where they go.
  bool lost_page;
  GtkWidget* lost_from;
  guint recovery;
  // The page Dart's last focusPage gave the keys to (a weak pointer: null once it went), for releasePage's release
  // of that ask. A refused ask and any press on a page forget it.
  GtkWidget* asked_page;
};

// Gives the keyboard to a widget the runner chose, past window_set_focus_cb's refusals. set-focus runs again for
// each grab it makes, so the grant lasts this one grab only.
// A page's prompt keeps its text as the person left it: a plain grab of its field would select all of it, and
// the next letter would replace it.
static void grab_focus(GtkWidget* widget) {
  if (GTK_IS_ENTRY(widget)) {
    gtk_entry_grab_focus_without_selecting(GTK_ENTRY(widget));
  } else {
    gtk_widget_grab_focus(widget);
  }
}

static void grant_focus(PageKeyboard* keyboard, GtkWidget* widget) {
  keyboard->grant = widget;
  grab_focus(widget);
  keyboard->grant = nullptr;
}

static const gchar kKeyboard[] = "page-keyboard";

static PageKeyboard* keyboard_of(gpointer view) {
  return static_cast<PageKeyboard*>(g_object_get_data(G_OBJECT(view), kKeyboard));
}

// The plugin tags each of its web views with this (webview_all_linux, linux_webview.cc). Reading the tag
// keeps WebKit out of the runner's links (optional_webview.cc).
static const gchar kPageTag[] = "webview_all_linux_instance";

// The page a widget is or is in, or null.
static GtkWidget* page_of(GtkWidget* widget) {
  for (GtkWidget* w = widget; w != nullptr; w = gtk_widget_get_parent(w)) {
    if (g_object_get_data(G_OBJECT(w), kPageTag) != nullptr) return w;
  }
  return nullptr;
}

// The page, if it is still one of the overlay's; null when it went. The pointer is compared before it is used,
// as the page may have gone.
static GtkWidget* overlay_page(PageKeyboard* keyboard, const void* page) {
  if (page == nullptr) return nullptr;
  g_autoptr(GList) children =
      gtk_container_get_children(GTK_CONTAINER(gtk_widget_get_parent(keyboard->view)));
  for (GList* child = children; child != nullptr; child = child->next) {
    if (child->data == page) return GTK_WIDGET(child->data);
  }
  return nullptr;
}

static const gchar kPageFocus[] = "harness-page-focus";

// The widget below a page that last had the keys or was refused them (its prompt's field or button), kept on the
// page as a weak reference: focusPage gives it back, or the keys would go to the web view behind the prompt and
// reach nothing.
static void remember_page_focus(GtkWidget* page, GtkWidget* widget) {
  GWeakRef* focus = g_new0(GWeakRef, 1);
  g_weak_ref_init(focus, widget);
  g_object_set_data_full(G_OBJECT(page), kPageFocus, focus, [](gpointer data) {
    g_weak_ref_clear(static_cast<GWeakRef*>(data));
    g_free(data);
  });
}

// What in a page focusPage gives the keys to: the widget below it that last had them or was refused them, while
// it is still there, shown and able to take them, or else the page.
static GtkWidget* page_focus_target(GtkWidget* page) {
  auto* focus = static_cast<GWeakRef*>(g_object_get_data(G_OBJECT(page), kPageFocus));
  g_autoptr(GObject) inner = focus != nullptr ? static_cast<GObject*>(g_weak_ref_get(focus)) : nullptr;
  if (inner == nullptr) return page;
  GtkWidget* widget = GTK_WIDGET(inner);
  // The page holds a reference to it while it is below the page.
  return page_keys::TakesPageFocus(gtk_widget_is_ancestor(widget, page), gtk_widget_get_mapped(widget),
                                   gtk_widget_get_can_focus(widget), gtk_widget_is_sensitive(widget))
             ? widget
             : page;
}

// Keeps a page in one of the keyboard's weak pointers: it reads null once the page went.
static void set_weak_page(GtkWidget** slot, GtkWidget* page) {
  if (*slot != nullptr) g_object_remove_weak_pointer(G_OBJECT(*slot), reinterpret_cast<gpointer*>(slot));
  *slot = page;
  if (page != nullptr) g_object_add_weak_pointer(G_OBJECT(page), reinterpret_cast<gpointer*>(slot));
}

// A page's frame in Flutter's view: GTK's logical pixels are Flutter's on Linux, whose pixel ratio is GTK's
// scale factor, and FlView lies at the overlay's origin.
static page_keys::Rect page_rect(PageKeyboard* keyboard, GtkWidget* page) {
  gint x = 0, y = 0;
  gtk_widget_translate_coordinates(page, keyboard->view, 0, 0, &x, &y);
  return {static_cast<double>(x), static_cast<double>(y),
          static_cast<double>(gtk_widget_get_allocated_width(page)),
          static_cast<double>(gtk_widget_get_allocated_height(page))};
}

// Tells Dart the keyboard went into a page, so its pane takes the frame and Flutter's focus.
static void tell_page_keyboard(PageKeyboard* keyboard, GtkWidget* page) {
  const page_keys::Rect rect = page_rect(keyboard, page);
  g_autoptr(FlValue) frame = fl_value_new_map();
  fl_value_set_string_take(frame, "x", fl_value_new_float(rect.x));
  fl_value_set_string_take(frame, "y", fl_value_new_float(rect.y));
  fl_value_set_string_take(frame, "width", fl_value_new_float(rect.width));
  fl_value_set_string_take(frame, "height", fl_value_new_float(rect.height));
  fl_method_channel_invoke_method(keyboard->channel, "pageKeyboard", frame, nullptr, nullptr, nullptr);
}

// Gives the keys GTK left with nobody to the page that had them, if it is still shown (its prompt closed): Dart
// has it focused still. Otherwise to Flutter's view, and Dart's focus leaves the page, or the keys would stay
// with Flutter's view while Dart thinks the page has them.
static gboolean recover_cb(gpointer user_data) {
  GtkWidget* view = GTK_WIDGET(user_data);
  PageKeyboard* keyboard = keyboard_of(view);
  keyboard->recovery = 0;
  const bool lost_page = keyboard->lost_page;
  GtkWidget* lost_from = keyboard->lost_from;
  keyboard->lost_page = false;
  set_weak_page(&keyboard->lost_from, nullptr);
  // Gone with its window (compared, not cast: the window may be freed at shutdown), or someone took the keys
  // since: WebKit, for the page whose prompt closed.
  if (gtk_widget_in_destruction(view) ||
      static_cast<gpointer>(gtk_widget_get_toplevel(view)) != static_cast<gpointer>(keyboard->window) ||
      gtk_window_get_focus(keyboard->window) != nullptr) {
    return G_SOURCE_REMOVE;
  }
  GtkWidget* page = lost_from != nullptr && gtk_widget_get_mapped(lost_from) ? lost_from : nullptr;
  const page_keys::Recovery recovery = page_keys::RecoverFromNobody(lost_page, page != nullptr);
  if (recovery.to_page) {
    // Dart has it already: nothing to tell.
    keyboard->holder_page = page;
    grant_focus(keyboard, page);
    return G_SOURCE_REMOVE;
  }
  grant_focus(keyboard, view);
  if (recovery.released) {
    fl_method_channel_invoke_method(keyboard->channel, "pageReleased", nullptr, nullptr, nullptr, nullptr);
  }
  return G_SOURCE_REMOVE;
}

// The keyboard is a viewer's only once the person presses in it or Dart gives it one (focusPage), and stays
// there until they press elsewhere, Dart takes it back or it goes. The plugin takes it for every viewer again
// at each showing and each new window size, a page's script may ask for it, and a viewer that is hidden leaves
// it with nobody. A page's own prompt, inside the viewer that has the keyboard, may take it.
static void window_set_focus_cb(GtkWindow* window, GtkWidget* widget, gpointer user_data) {
  // GTK would keep a pointer to a view that is going away.
  if (gtk_widget_in_destruction(GTK_WIDGET(window))) return;
  PageKeyboard* keyboard = keyboard_of(user_data);
  GtkWidget* view = keyboard->view;
  if (widget == nullptr) {
    // A page that had the keys lost them by itself: its prompt closed, or it is hiding or going. GTK leaves them
    // with nobody before a widget hides or goes, so where they go is decided once that is done, before the next
    // event.
    if (keyboard->holder_page != nullptr) {
      keyboard->lost_page = true;
      set_weak_page(&keyboard->lost_from, keyboard->holder_page);
    }
    keyboard->holder = nullptr;
    keyboard->holder_page = nullptr;
    if (keyboard->recovery == 0) {
      keyboard->recovery = g_idle_add_full(G_PRIORITY_HIGH, recover_cb, g_object_ref(view), g_object_unref);
    }
    return;
  }
  GtkWidget* holder = keyboard->holder;
  page_keys::FocusMove move;
  move.to_view = widget == view;
  move.to_holder =
      widget == holder || (holder != nullptr && gtk_widget_is_ancestor(widget, holder));
  move.granted = widget == keyboard->grant;
  move.pressed = is_pressed(widget);
  move.holder_in_page = keyboard->holder_page != nullptr;
  GtkWidget* page = page_of(widget);
  move.within_holder_page = page != nullptr && page == keyboard->holder_page && widget != page;
  move.to_lost_page = page != nullptr && page == keyboard->lost_from;
  if (page_keys::AcceptFocus(move)) {
    if (page != nullptr) {
      if (widget != page) {
        remember_page_focus(page, widget);
      } else {
        // The page itself, given the keys: whatever below it had them has let go.
        g_object_set_data(G_OBJECT(page), kPageFocus, nullptr);
      }
    }
    if (page != nullptr && page_keys::TellsDart(move, page != keyboard->holder_page)) {
      tell_page_keyboard(keyboard, page);
    }
    keyboard->holder = widget;
    keyboard->holder_page = page;
    return;
  }
  // A prompt that opened while its page had not the keys is the page's to give back (focusPage).
  const bool below_page = page != nullptr && widget != page;
  if (page_keys::RemembersRefused(below_page, page != nullptr && page == keyboard->holder_page)) {
    remember_page_focus(page, widget);
  }
  // Back to what has them (the plugin's grab of the page at each new size, a zoom, leaves its prompt the keys).
  grab_focus(holder != nullptr ? holder : view);
}

// FlView takes no focus at a press by itself: after one in a viewer the keyboard would stay there.
static void view_pressed_cb(GtkGestureMultiPress*, gint, gdouble, gdouble, gpointer user_data) {
  gtk_widget_grab_focus(GTK_WIDGET(user_data));
}

// A press on a page, the one that has the keys too, is the person's choice: a release for an earlier ask of Dart's
// is not this page's.
static void window_pressed_cb(GtkGestureMultiPress*, gint, gdouble, gdouble, gpointer user_data) {
  g_autoptr(GdkEvent) event = gtk_get_current_event();
  GtkWidget* pressed = event != nullptr ? gtk_get_event_widget(event) : nullptr;
  if (pressed != nullptr && page_of(pressed) != nullptr) {
    set_weak_page(&keyboard_of(user_data)->asked_page, nullptr);
  }
}

// Harness's keys go to Harness first from a page, as Dart lists them (pageKeys). The window sees a key before
// the widget with the focus does, so a page never sees one taken here, nor its release.
static gboolean window_key_cb(GtkWidget* window, GdkEventKey* event, gpointer user_data) {
  PageKeyboard* keyboard = keyboard_of(user_data);
  const guint16 keycode = event->hardware_keycode;
  const bool press = event->type == GDK_KEY_PRESS;
  if (const void* passed_to = keyboard->passed.Find(event->time, keycode, press)) {
    // A key the page left, which WebKit sends again for its window to have, and it passes on the next key it
    // gets (PassedKeys). A page hidden under a picker is still realized, and takes it.
    GtkWidget* page = overlay_page(keyboard, passed_to);
    if (page != nullptr && !gtk_widget_get_realized(page)) page = nullptr;
    const bool focus_in_it = page_of(gtk_window_get_focus(GTK_WINDOW(window))) == passed_to;
    switch (page_keys::ResendTo(focus_in_it, page != nullptr)) {
      case page_keys::Resend::kOnward:
        return FALSE;
      case page_keys::Resend::kToPage:
        gtk_widget_event(page, reinterpret_cast<GdkEvent*>(event));
        return TRUE;
      case page_keys::Resend::kDrop:
        return TRUE;
    }
  }
  const bool in_page = keyboard->holder_page != nullptr;
  // A key the page gets is kept, to know it again if WebKit sends it back.
  auto to_page = [&]() {
    if (in_page) keyboard->passed.Add({event->time, keycode, press, keyboard->holder_page});
    return FALSE;
  };
  if (!press) return page_keys::OnRelease(keyboard->held, in_page, keycode) ? TRUE : to_page();
  // Most keys need no stroke: Flutter's own, or a page's before Dart has sent pageKeys.
  if (keyboard->held.taken.count(keycode) == 0 && (!in_page || keyboard->keys.ahead.empty())) {
    page_keys::OnPress(keyboard->held, keyboard->keys, in_page, keycode, "");
    return to_page();
  }

  // Letters by the keycode's levels in the event's group, as Flutter's derived layout reads them.
  std::vector<page_keys::Entry> entries;
  GdkKeymapKey* keys = nullptr;
  guint* keyvals = nullptr;
  gint count = 0;
  if (gdk_keymap_get_entries_for_keycode(gdk_keymap_get_for_display(gtk_widget_get_display(window)), keycode,
                                         &keys, &keyvals, &count)) {
    for (gint i = 0; i < count; i++) entries.push_back({keys[i].group, keys[i].level, keyvals[i]});
    g_free(keys);
    g_free(keyvals);
  }
  const guint level0 = page_keys::LevelKeyval(entries, event->group, 0);
  const guint level1 = page_keys::LevelKeyval(entries, event->group, 1);
  const std::string stroke = page_keys::StrokeText(
      page_keys::KeyName(event->keyval, level0, level1, keycode, (event->state & GDK_SHIFT_MASK) != 0),
      (event->state & GDK_CONTROL_MASK) != 0, (event->state & GDK_MOD1_MASK) != 0,
      (event->state & (GDK_SUPER_MASK | GDK_META_MASK)) != 0, (event->state & GDK_SHIFT_MASK) != 0);
  const page_keys::Step step = page_keys::OnPress(keyboard->held, keyboard->keys, in_page, keycode, stroke);
  if (step == page_keys::Step::kPass) return to_page();
  if (step == page_keys::Step::kEat) return TRUE;

  g_autoptr(FlValue) args = fl_value_new_map();
  fl_value_set_string_take(args, "stroke", fl_value_new_string(stroke.c_str()));
  // A held key repeats its press: Dart runs a repeat only for a repeatable command, as from a terminal.
  if (step == page_keys::Step::kSendRepeat) fl_value_set_string_take(args, "repeat", fl_value_new_bool(TRUE));
  fl_method_channel_invoke_method(keyboard->channel, "pageKey", args, nullptr, nullptr, nullptr);
  // The rest of a sequence is plain keys, the page's by the rule: Flutter's keymap reads them, and Dart gives
  // the page the keys back once it is over.
  if (step == page_keys::Step::kSendAndLeave) grant_focus(keyboard, keyboard->view);
  return TRUE;
}

// A release the window never sees, with the keys in another app, must not hold a key down here.
static gboolean window_focus_out_cb(GtkWidget*, GdkEventFocus*, gpointer user_data) {
  keyboard_of(user_data)->held = {};
  return FALSE;
}

// A list of strokes from Dart, at most as many as a keymap can bind.
static std::set<std::string> strokes_of(FlValue* args, const gchar* name) {
  std::set<std::string> strokes;
  FlValue* list = fl_value_lookup_string(args, name);
  if (list == nullptr || fl_value_get_type(list) != FL_VALUE_TYPE_LIST) return strokes;
  const size_t length = MIN(fl_value_get_length(list), static_cast<size_t>(1024));
  for (size_t i = 0; i < length; i++) {
    FlValue* stroke = fl_value_get_list_value(list, i);
    if (fl_value_get_type(stroke) == FL_VALUE_TYPE_STRING) strokes.insert(fl_value_get_string(stroke));
  }
  return strokes;
}

static gboolean number_of(FlValue* args, const gchar* name, double* value) {
  FlValue* number = fl_value_lookup_string(args, name);
  if (number == nullptr) return FALSE;
  if (fl_value_get_type(number) == FL_VALUE_TYPE_FLOAT) {
    *value = fl_value_get_float(number);
    return TRUE;
  }
  if (fl_value_get_type(number) == FL_VALUE_TYPE_INT) {
    *value = static_cast<double>(fl_value_get_int(number));
    return TRUE;
  }
  return FALSE;
}

// Gives the keyboard to the page shown nearest the rect, and says whether it has it. A page under a Flutter
// menu or route is hidden by NativeWebViewHost, so it never answers; Dart asks again a few frames on.
static gboolean focus_page(PageKeyboard* keyboard, FlValue* args) {
  // A refused ask asks for no page: its release frees none.
  set_weak_page(&keyboard->asked_page, nullptr);
  page_keys::Rect wanted;
  if (!number_of(args, "x", &wanted.x) || !number_of(args, "y", &wanted.y) ||
      !number_of(args, "width", &wanted.width) || !number_of(args, "height", &wanted.height)) {
    return FALSE;
  }
  std::vector<GtkWidget*> pages;
  std::vector<page_keys::Rect> rects;
  g_autoptr(GList) children =
      gtk_container_get_children(GTK_CONTAINER(gtk_widget_get_parent(keyboard->view)));
  for (GList* child = children; child != nullptr; child = child->next) {
    GtkWidget* widget = GTK_WIDGET(child->data);
    if (page_of(widget) != widget || !gtk_widget_get_mapped(widget)) continue;
    pages.push_back(widget);
    rects.push_back(page_rect(keyboard, widget));
  }
  const int nearest = page_keys::NearestPage(rects, wanted);
  if (nearest < 0) return FALSE;
  GtkWidget* page = pages[nearest];
  if (page_keys::FocusPageGrabs(keyboard->holder_page, page)) {
    grant_focus(keyboard, page_focus_target(page));
    if (page_of(gtk_window_get_focus(keyboard->window)) != page) return FALSE;
  }
  set_weak_page(&keyboard->asked_page, page);
  return TRUE;
}

// releasePage: nothing (or false), or true for Dart's ask (page_keys::ReleasesPage).
static gboolean release_page(PageKeyboard* keyboard, bool for_ask) {
  if (!page_keys::ReleasesPage(keyboard->holder_page, for_ask, keyboard->asked_page)) return FALSE;
  grant_focus(keyboard, keyboard->view);
  return TRUE;
}

static void page_keyboard_method_call_cb(FlMethodChannel*, FlMethodCall* call, gpointer user_data) {
  PageKeyboard* keyboard = static_cast<PageKeyboard*>(user_data);
  const gchar* method = fl_method_call_get_name(call);
  FlValue* args = fl_method_call_get_args(call);
  const gboolean map = args != nullptr && fl_value_get_type(args) == FL_VALUE_TYPE_MAP;
  g_autoptr(FlMethodResponse) response = nullptr;
  if (g_strcmp0(method, "pageKeys") == 0 && map) {
    keyboard->keys = {strokes_of(args, "ahead"), strokes_of(args, "prefixes")};
    response = FL_METHOD_RESPONSE(fl_method_success_response_new(nullptr));
  } else if (g_strcmp0(method, "focusPage") == 0 && map) {
    response = success_response(fl_value_new_bool(focus_page(keyboard, args)));
  } else if (g_strcmp0(method, "releasePage") == 0) {
    // As macOS: false is a plain release, as none is.
    const bool none = args == nullptr || fl_value_get_type(args) == FL_VALUE_TYPE_NULL;
    if (none || fl_value_get_type(args) == FL_VALUE_TYPE_BOOL) {
      response = success_response(fl_value_new_bool(release_page(keyboard, !none && fl_value_get_bool(args))));
    } else {
      response = FL_METHOD_RESPONSE(
          fl_method_error_response_new("INVALID_ARGUMENT", "expected true or none", nullptr));
    }
  } else {
    response = FL_METHOD_RESPONSE(fl_method_not_implemented_response_new());
  }
  fl_method_call_respond(call, response, nullptr);
}

static void share_keyboard_with_viewers(GtkWindow* window, GtkWidget* view) {
  // Held for the app's lifetime, as its window is.
  PageKeyboard* keyboard =
      new PageKeyboard{window, view, nullptr, nullptr, nullptr, nullptr, {}, {}, {}, false, nullptr, 0, nullptr};
  keyboard->channel = fl_method_channel_new(
      fl_engine_get_binary_messenger(fl_view_get_engine(FL_VIEW(view))), "harness/page_keyboard",
      FL_METHOD_CODEC(fl_standard_method_codec_new()));
  fl_method_channel_set_method_call_handler(keyboard->channel, page_keyboard_method_call_cb, keyboard,
                                            nullptr);
  // Each signal goes with the view, as the window may outlive it; the keyboard rides on the view.
  g_object_set_data(G_OBJECT(view), kKeyboard, keyboard);
  g_signal_connect_object(window, "set-focus", G_CALLBACK(window_set_focus_cb), view,
                          G_CONNECT_AFTER);
  g_signal_connect_object(window, "key-press-event", G_CALLBACK(window_key_cb), view,
                          static_cast<GConnectFlags>(0));
  g_signal_connect_object(window, "key-release-event", G_CALLBACK(window_key_cb), view,
                          static_cast<GConnectFlags>(0));
  g_signal_connect_object(window, "focus-out-event", G_CALLBACK(window_focus_out_cb), view,
                          static_cast<GConnectFlags>(0));
  GtkGesture* press = gtk_gesture_multi_press_new(view);
  gtk_gesture_single_set_button(GTK_GESTURE_SINGLE(press), 0);
  gtk_event_controller_set_propagation_phase(GTK_EVENT_CONTROLLER(press),
                                             GTK_PHASE_CAPTURE);
  g_signal_connect(press, "pressed", G_CALLBACK(view_pressed_cb), view);
  // Seen on the way down to whatever is pressed, a page included, which keeps the press for itself.
  GtkGesture* page_press = gtk_gesture_multi_press_new(GTK_WIDGET(window));
  gtk_gesture_single_set_button(GTK_GESTURE_SINGLE(page_press), 0);
  gtk_event_controller_set_propagation_phase(GTK_EVENT_CONTROLLER(page_press), GTK_PHASE_CAPTURE);
  g_signal_connect_object(page_press, "pressed", G_CALLBACK(window_pressed_cb), view,
                          static_cast<GConnectFlags>(0));
}

// A viewer gets the size the plugin asked for. GTK's own answer is its natural size, its whole
// page's: it covered the pane below, and the divider once its pane shrank. GTK's minimum size will
// not do: it drops the request of a viewer that lies partly above or left of the window.
static gboolean place_viewer_cb(GtkOverlay*, GtkWidget* viewer, GdkRectangle* place, gpointer) {
  gint width, height;
  gtk_widget_get_size_request(viewer, &width, &height);
  // With its margins, which put it in its place: GTK takes them off again. Never below 0, as for a
  // viewer wholly above the window.
  *place = {0, 0, MAX(gtk_widget_get_margin_start(viewer) + width, 0),
            MAX(gtk_widget_get_margin_top(viewer) + height, 0)};
  return TRUE;
}

// Implements GApplication::activate.
static void my_application_activate(GApplication* application) {
  MyApplication* self = MY_APPLICATION(application);
  GtkWindow* existing = gtk_application_get_active_window(GTK_APPLICATION(application));
  if (existing != nullptr) { gtk_window_present(existing); return; }

  // Harness Desktop is dark-only. Left alone, GTK's header bar and chrome
  // follow whatever theme preference the desktop environment has configured;
  // this pins it so native chrome matches the app's own (dark-only) palette
  // regardless of that setting.
  g_object_set(gtk_settings_get_default(), "gtk-application-prefer-dark-theme",
               TRUE, NULL);

  GtkWindow* window =
      GTK_WINDOW(gtk_application_window_new(GTK_APPLICATION(application)));

  // The packaged icon lives beside the executable in the relocatable Linux
  // bundle.
  g_autofree gchar* icon_path = nullptr;
  g_autofree gchar* exe_path = g_file_read_link("/proc/self/exe", nullptr);
  if (exe_path != nullptr) {
    g_autofree gchar* exe_dir = g_path_get_dirname(exe_path);
    icon_path = g_build_filename(exe_dir, "harness.png", nullptr);
  }

  // Who draws the window's title bar, told to Dart through the environment
  // (HARNESS_LINUX_TITLE_BAR, read by linux_menu_bar.dart):
  //  - "flutter": GNOME, the common case (e.g. Ubuntu desktop). The app draws
  //    one row itself — its menus, search, notifications, Store and the
  //    window buttons — where a GTK header bar would have taken a row of its
  //    own above them. GTK keeps drawing the shadow and the resize edges
  //    (client-side decorations) round a titlebar widget that is never shown.
  //  - "none": a tiling compositor. Windows there carry no title bar; on
  //    Wayland GTK would otherwise fall back to a client-side one of its own.
  //  - "native": X without GNOME, where the window manager may lay windows out
  //    in exotic ways, so it keeps its own traditional title bar.
  const gchar* title_bar = "flutter";
  if (is_tiling_session()) {
    title_bar = "none";
    gtk_window_set_decorated(window, FALSE);
  } else {
#ifdef GDK_WINDOWING_X11
    GdkScreen* screen = gtk_window_get_screen(window);
    if (GDK_IS_X11_SCREEN(screen)) {
      const gchar* wm_name = gdk_x11_screen_get_window_manager_name(screen);
      if (g_strcmp0(wm_name, "GNOME Shell") != 0) title_bar = "native";
    }
#endif
  }
  if (g_strcmp0(title_bar, "flutter") == 0) {
    gtk_window_set_titlebar(window, gtk_fixed_new());
  }
  g_setenv("HARNESS_LINUX_TITLE_BAR", title_bar, TRUE);
  // Keep the native window metadata correct even when a custom header is
  // drawn. Window managers use it for non-GNOME captions and accessibility.
  gtk_window_set_title(window, "Tim");

  gtk_window_set_default_size(window, 1280, 720);

  // App icon — installed at the bundle root next to the executable by
  // linux/CMakeLists.txt's install() rule (a stock `flutter create` scaffold
  // has no icon wired in at all).
  if (icon_path != nullptr) {
    gtk_window_set_icon_from_file(window, icon_path, nullptr);
  }

  g_autoptr(FlDartProject) project = fl_dart_project_new();
  fl_dart_project_set_dart_entrypoint_arguments(
      project, self->dart_entrypoint_arguments);

  FlView* view = fl_view_new(project);
  GdkRGBA background_color;
  // Background defaults to black, override it here if necessary, e.g. #00000000
  // for transparent.
  gdk_rgba_parse(&background_color, "#000000");
  fl_view_set_background_color(view, &background_color);
  gtk_widget_show(GTK_WIDGET(view));
  // Install the WebView host before FlView is realized: reparenting a live
  // Flutter GL surface can leave it blank when the first viewer opens.
  GtkWidget* viewer_overlay = gtk_overlay_new();
  gtk_container_add(GTK_CONTAINER(viewer_overlay), GTK_WIDGET(view));
  gtk_container_add(GTK_CONTAINER(window), viewer_overlay);
  g_signal_connect(viewer_overlay, "get-child-position", G_CALLBACK(place_viewer_cb), nullptr);
  gtk_widget_show(viewer_overlay);
  g_signal_connect(view, "key-press-event", G_CALLBACK(super_as_meta_cb),
                   nullptr);
  g_signal_connect(view, "key-release-event", G_CALLBACK(super_as_meta_cb),
                   nullptr);

  // Show the window when Flutter renders.
  // Requires the view to be realized so we can start rendering.
  g_signal_connect_swapped(view, "first-frame", G_CALLBACK(first_frame_cb),
                           self);
  gtk_widget_realize(GTK_WIDGET(view));
  keep_input_shape_whole(GTK_WIDGET(view));
  share_keyboard_with_viewers(window, GTK_WIDGET(view));

  fl_register_plugins(FL_PLUGIN_REGISTRY(view));
  install_clipboard_image_channel(view);
  g_autoptr(FlStandardMethodCodec) codec = fl_standard_method_codec_new();
  self->community_channel = fl_method_channel_new(
      fl_engine_get_binary_messenger(fl_view_get_engine(view)), "harness/community_links",
      FL_METHOD_CODEC(codec));
  fl_method_channel_set_method_call_handler(self->community_channel,
      community_method_call_cb, self, nullptr);

  gtk_widget_grab_focus(GTK_WIDGET(view));
}

// GApplication forwards this to the primary instance over the session bus.
static void my_application_open(GApplication* application, GFile** files,
                                gint count, const gchar* hint) {
  MyApplication* self = MY_APPLICATION(application);
  for (gint i = 0; i < count; i++) {
    g_autofree gchar* uri = g_file_get_uri(files[i]);
    if (!g_str_has_prefix(uri, "harness://") || strlen(uri) > 240) continue;
    if (self->links_ready && self->community_channel != nullptr) {
      g_autoptr(FlValue) value = fl_value_new_string(uri);
      fl_method_channel_invoke_method(self->community_channel, "open", value,
                                     nullptr, nullptr, nullptr);
    } else if (fl_value_get_length(self->pending_links) < 20) {
      fl_value_append_take(self->pending_links, fl_value_new_string(uri));
    }
  }
  g_application_activate(application);
}

// Implements GApplication::local_command_line.
static gboolean my_application_local_command_line(GApplication* application,
                                                  gchar*** arguments,
                                                  int* exit_status) {
  MyApplication* self = MY_APPLICATION(application);
  // Strip out the first argument as it is the binary name.
  self->dart_entrypoint_arguments = g_strdupv(*arguments + 1);

  g_autoptr(GError) error = nullptr;
  if (!g_application_register(application, nullptr, &error)) {
    g_warning("Failed to register: %s", error->message);
    *exit_status = 1;
    return TRUE;
  }

  gboolean opened = FALSE;
  for (gchar** arg = *arguments + 1; *arg != nullptr; arg++) {
    if (g_str_has_prefix(*arg, "harness://") && strlen(*arg) <= 240) {
      g_autoptr(GFile) file = g_file_new_for_uri(*arg);
      GFile* files[] = {file};
      g_application_open(application, files, 1, "");
      opened = TRUE;
    }
  }
  if (!opened) g_application_activate(application);
  *exit_status = 0;

  return TRUE;
}

// Implements GApplication::startup.
static void my_application_startup(GApplication* application) {
  // MyApplication* self = MY_APPLICATION(object);

  // Perform any actions required at application startup.

  G_APPLICATION_CLASS(my_application_parent_class)->startup(application);
}

// Implements GApplication::shutdown.
static void my_application_shutdown(GApplication* application) {
  // MyApplication* self = MY_APPLICATION(object);

  // Perform any actions required at application shutdown.

  G_APPLICATION_CLASS(my_application_parent_class)->shutdown(application);
}

// Implements GObject::dispose.
static void my_application_dispose(GObject* object) {
  MyApplication* self = MY_APPLICATION(object);
  g_clear_pointer(&self->dart_entrypoint_arguments, g_strfreev);
  g_clear_pointer(&self->pending_links, fl_value_unref);
  g_clear_object(&self->community_channel);
  G_OBJECT_CLASS(my_application_parent_class)->dispose(object);
}

static void my_application_class_init(MyApplicationClass* klass) {
  G_APPLICATION_CLASS(klass)->activate = my_application_activate;
  G_APPLICATION_CLASS(klass)->open = my_application_open;
  G_APPLICATION_CLASS(klass)->local_command_line =
      my_application_local_command_line;
  G_APPLICATION_CLASS(klass)->startup = my_application_startup;
  G_APPLICATION_CLASS(klass)->shutdown = my_application_shutdown;
  G_OBJECT_CLASS(klass)->dispose = my_application_dispose;
}

static void my_application_init(MyApplication* self) { self->pending_links = fl_value_new_list(); }

MyApplication* my_application_new() {
  // Set the program name to the application ID, which helps various systems
  // like GTK and desktop environments map this running application to its
  // corresponding .desktop file. This ensures better integration by allowing
  // the application to be recognized beyond its binary name.
  g_set_prgname(APPLICATION_ID);

  return MY_APPLICATION(g_object_new(my_application_get_type(),
                                     "application-id", APPLICATION_ID, "flags",
                                     G_APPLICATION_HANDLES_OPEN, nullptr));
}
