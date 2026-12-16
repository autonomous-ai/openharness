// Appended to MoveToApplications.swift by check_native_window.sh --move-to-applications. Builds fake bundles in a
// temporary folder: no Applications folder, Trash or running app is touched.
private var moveCheckCount = 0
private func checkMove(_ condition: @autoclosure () -> Bool, _ message: String) {
  guard condition() else {
    FileHandle.standardError.write(Data("move to applications: \(message)\n".utf8))
    exit(1)
  }
  moveCheckCount += 1
}

private let files = FileManager.default
private let root = files.temporaryDirectory.appendingPathComponent("move-checks-\(UUID().uuidString)")
private let ours = "ai.autonomous.harness"

/// A bundle LaunchServices and Bundle(url:) read as [id].
private func makeBundle(_ app: URL, id: String) {
  let contents = app.appendingPathComponent("Contents")
  try! files.createDirectory(at: contents, withIntermediateDirectories: true)
  let info: NSDictionary = ["CFBundleIdentifier": id, "CFBundlePackageType": "APPL"]
  try! info.write(to: contents.appendingPathComponent("Info.plist"))
}

private func exists(_ url: URL) -> Bool { files.fileExists(atPath: url.path) }

checkMove(
  MoveToApplications.installedNames(running: "Tim.app") == ["Tim.app", "Harness.app"],
  "a Tim.app looks for an installed Tim.app, then Harness.app")
checkMove(
  MoveToApplications.installedNames(running: "Harness.app") == ["Harness.app", "Tim.app"],
  "a Harness.app looks for both names")
checkMove(
  MoveToApplications.installedNames(running: "Tim 2.app") == ["Tim 2.app", "Tim.app", "Harness.app"],
  "a renamed copy looks for its own name first")

// An installed Harness.app is replaced by Tim.app, and goes to the Trash.
do {
  let apps = root.appendingPathComponent("legacy/Applications")
  let legacy = apps.appendingPathComponent("Harness.app")
  let destination = apps.appendingPathComponent("Tim.app")
  let copy = root.appendingPathComponent("legacy/staging/Tim.app")
  makeBundle(legacy, id: ours)
  makeBundle(copy, id: ours)
  var trashed: [String] = []
  try MoveToApplications.place(copy, at: destination, replacing: legacy, bundleID: ours) {
    trashed.append($0.lastPathComponent)
    try files.removeItem(at: $0)
  }
  checkMove(exists(destination), "the copy is in as Tim.app")
  checkMove(!exists(copy), "the staged copy was moved, not copied")
  checkMove(trashed == ["Harness.app"], "only the replaced Harness.app went to the Trash: \(trashed)")
  checkMove(!exists(legacy), "no Harness.app is left beside Tim.app")
} catch {
  checkMove(false, "replacing Harness.app failed: \(error)")
}

// An installed Tim.app is replaced as before: it steps aside, then goes to the Trash.
do {
  let apps = root.appendingPathComponent("tim/Applications")
  let destination = apps.appendingPathComponent("Tim.app")
  let copy = root.appendingPathComponent("tim/staging/Tim.app")
  makeBundle(destination, id: ours)
  makeBundle(copy, id: ours)
  try "new".write(to: copy.appendingPathComponent("Contents/marker"), atomically: true, encoding: .utf8)
  var trashed: [String] = []
  try MoveToApplications.place(copy, at: destination, replacing: destination, bundleID: ours) {
    trashed.append($0.lastPathComponent)
    try files.removeItem(at: $0)
  }
  checkMove(exists(destination.appendingPathComponent("Contents/marker")), "the new Tim.app is in")
  checkMove(trashed == ["Tim (previous).app"], "only the previous Tim.app went to the Trash: \(trashed)")
} catch {
  checkMove(false, "replacing Tim.app failed: \(error)")
}

// Another app called Tim.app is never replaced, and the Harness.app stays.
do {
  let apps = root.appendingPathComponent("foreign/Applications")
  let legacy = apps.appendingPathComponent("Harness.app")
  let destination = apps.appendingPathComponent("Tim.app")
  let copy = root.appendingPathComponent("foreign/staging/Tim.app")
  makeBundle(legacy, id: ours)
  makeBundle(destination, id: "com.example.tim")
  makeBundle(copy, id: ours)
  var trashed: [String] = []
  var refused = false
  do {
    try MoveToApplications.place(copy, at: destination, replacing: legacy, bundleID: ours) {
      trashed.append($0.lastPathComponent)
    }
  } catch {
    refused = true
  }
  checkMove(refused, "another app's Tim.app refuses the move")
  checkMove(trashed.isEmpty && exists(legacy), "nothing went to the Trash: \(trashed)")
}

try? files.removeItem(at: root)
print("move to applications: \(moveCheckCount) checks passed")
