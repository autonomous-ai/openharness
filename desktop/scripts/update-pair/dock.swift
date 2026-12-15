import AppKit
import ApplicationServices

// The Dock item a person makes by dragging an app to the Dock, and where it leads now (README.md, macos.sh).
//
//   dock add <app>        appends <app> to the Dock's persistent-apps, as a drag does: its URL, a bookmark to the
//                         bundle and its id. The caller restarts the Dock (killall Dock) to load it.
//   dock show <bundle id> one JSON line for the item with that id: `url`, the path the Dock's record names;
//                         `bookmark`, where its bookmark resolves now (null when it does not); `dock`, the paths of the
//                         items with that id the running Dock shows, read through the accessibility API (null when
//                         this process may not read the Dock); and `items`, how many records carry the id.
//
// Only the Dock's own record and this one item are read or written.
let domain = "com.apple.dock" as CFString
let key = "persistent-apps" as CFString

func emit(_ object: [String: Any]) {
  let data = try! JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])
  print(String(data: data, encoding: .utf8)!)
}

func stop(_ message: String) -> Never {
  FileHandle.standardError.write("dock: \(message)\n".data(using: .utf8)!)
  exit(1)
}

func persistentApps() -> [[String: Any]] {
  CFPreferencesAppSynchronize(domain)
  return (CFPreferencesCopyAppValue(key, domain) as? [[String: Any]]) ?? []
}

func tile(_ item: [String: Any]) -> [String: Any] { (item["tile-data"] as? [String: Any]) ?? [:] }

// The running Dock's items for the app with this id, as VoiceOver reads them; nil when this process may not read them.
func shownPaths(_ id: String) -> [String]? {
  guard AXIsProcessTrusted(),
    let dock = NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.dock").first?
      .processIdentifier
  else { return nil }
  var children: CFTypeRef?
  let app = AXUIElementCreateApplication(dock)
  guard AXUIElementCopyAttributeValue(app, kAXChildrenAttribute as CFString, &children) == .success else { return nil }
  var paths: [String] = []
  for list in (children as? [AXUIElement]) ?? [] {
    var items: CFTypeRef?
    guard AXUIElementCopyAttributeValue(list, kAXChildrenAttribute as CFString, &items) == .success else { continue }
    for item in (items as? [AXUIElement]) ?? [] {
      var url: CFTypeRef?
      guard AXUIElementCopyAttributeValue(item, "AXURL" as CFString, &url) == .success,
        let path = (url as? URL)?.path,
        Bundle(path: path)?.bundleIdentifier == id
      else { continue }
      paths.append(path)
    }
  }
  return paths
}

let arguments = CommandLine.arguments
guard arguments.count == 3 else { stop("usage: dock add <app> | dock show <bundle id>") }
switch arguments[1] {
case "add":
  let app = URL(fileURLWithPath: arguments[2])
  guard let id = Bundle(url: app)?.bundleIdentifier else { stop("\(app.path) is not an app bundle") }
  let bookmark: Data
  do {
    bookmark = try app.bookmarkData(options: [], includingResourceValuesForKeys: nil, relativeTo: nil)
  } catch {
    stop("no bookmark to \(app.path): \(error.localizedDescription)")
  }
  var apps = persistentApps()
  if apps.contains(where: { (tile($0)["bundle-identifier"] as? String) == id }) {
    stop("the Dock already has an item for \(id)")
  }
  let label = app.deletingPathExtension().lastPathComponent
  apps.append([
    "tile-type": "file-tile",
    "tile-data": [
      "bundle-identifier": id,
      "file-label": label,
      "file-type": 41,
      "book": bookmark,
      "file-data": ["_CFURLString": app.absoluteString, "_CFURLStringType": 15],
    ],
  ])
  CFPreferencesSetAppValue(key, apps as CFArray, domain)
  guard CFPreferencesAppSynchronize(domain) else { stop("the Dock's preferences were not written") }
  emit(["added": app.path, "id": id])
case "show":
  let id = arguments[2]
  let items = persistentApps().filter { (tile($0)["bundle-identifier"] as? String) == id }
  var report: [String: Any] = ["items": items.count, "url": NSNull(), "bookmark": NSNull(), "dock": NSNull()]
  if let data = items.first.map(tile) {
    if let text = (data["file-data"] as? [String: Any])?["_CFURLString"] as? String {
      report["url"] = URL(string: text)?.path ?? text
    }
    if let book = data["book"] as? Data {
      var stale = false
      if let url = try? URL(resolvingBookmarkData: book, options: [.withoutUI, .withoutMounting],
        relativeTo: nil, bookmarkDataIsStale: &stale)
      {
        report["bookmark"] = url.path
      }
    }
  }
  if let paths = shownPaths(id) { report["dock"] = paths }
  emit(report)
default:
  stop("usage: dock add <app> | dock show <bundle id>")
}
