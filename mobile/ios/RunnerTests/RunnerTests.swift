import Flutter
import UIKit
import XCTest

@testable import Runner

/// The app's own folder stays on the phone it is on (#6160): `keep` proves the mark at every start.
class PhoneOnlyTests: XCTestCase {
  private var folder: URL {
    let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
    return support.appendingPathComponent(".harness", isDirectory: true)
  }

  private func unmark() throws {
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    var unmarked = folder
    var values = URLResourceValues()
    values.isExcludedFromBackup = false
    try unmarked.setResourceValues(values)
  }

  func testKeepMarksTheFolderAndAnswersIt() throws {
    try unmark()
    XCTAssertFalse(PhoneOnlyChannel.isMarked(folder))
    XCTAssertEqual(PhoneOnlyChannel.keep() as? String, folder.path)
    XCTAssertTrue(PhoneOnlyChannel.isMarked(folder))
  }

  func testAMarkThatDoesNotHoldIsNotMarked() throws {
    try unmark()
    let answer = PhoneOnlyChannel.keep(mark: { _ in })
    XCTAssertEqual((answer as? FlutterError)?.code, "not_marked")
  }
}
