from pathlib import Path
import plistlib
import tempfile
import unittest
from unittest.mock import patch

from isolation import (
    BENCHMARK_ID, BENCHMARK_NAME, PREVIEW_ID, RELEASE_ID,
    benchmark_configuration, benchmark_info, conflicting_previews, native_host_code,
    validate_benchmark_bundle,
)

TOOL = Path(__file__).resolve().parent
RUNNER = TOOL.parents[1] / 'macos/Runner'


class IsolationTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory(prefix='harness-benchmark-check-')
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)

    def app(self, folder, name, identifier, executable=None):
        bundle = self.root / folder / f'{name}.app'
        (bundle / 'Contents/MacOS').mkdir(parents=True)
        binary = executable or name
        with (bundle / 'Contents/Info.plist').open('wb') as output:
            plistlib.dump({'CFBundleIdentifier': identifier, 'CFBundleExecutable': binary}, output)
        return bundle, bundle / 'Contents/MacOS' / binary

    def test_current_and_legacy_product_names_are_replaced(self):
        for name in ('Harness', 'Harness V2'):
            for identifier in (PREVIEW_ID, RELEASE_ID):
                with self.subTest(name=name, identifier=identifier):
                    source = f'// product\nPRODUCT_NAME = {name}\nPRODUCT_BUNDLE_IDENTIFIER = {identifier}\n'
                    result = benchmark_configuration(source)
                    self.assertIn(f'PRODUCT_NAME = {BENCHMARK_NAME}\n', result)
                    self.assertIn(f'PRODUCT_BUNDLE_IDENTIFIER = {BENCHMARK_ID}\n', result)
                    self.assertTrue(result.startswith('// product\n'))

    def test_production_configuration_can_build_an_isolated_benchmark(self):
        source = Path(__file__).resolve().parents[2] / 'macos/Runner/Configs/AppInfo.xcconfig'
        result = benchmark_configuration(source.read_text())
        self.assertIn(f'PRODUCT_BUNDLE_IDENTIFIER = {BENCHMARK_ID}\n', result)

    def test_unknown_or_duplicate_configuration_fails_closed(self):
        known = f'PRODUCT_NAME = Harness\nPRODUCT_BUNDLE_IDENTIFIER = {PREVIEW_ID}\n'
        for source in (known.replace('Harness', 'Other'),
                       known.replace(PREVIEW_ID, 'unknown.harness'),
                       known + 'PRODUCT_NAME = Harness\n',
                       known.replace('PRODUCT_NAME = Harness\n', '')):
            with self.subTest(source=source), self.assertRaises(ValueError):
                benchmark_configuration(source)

    def test_current_and_legacy_preview_processes_are_blocked(self):
        for name in ('Harness', 'Harness V2', BENCHMARK_NAME):
            with self.subTest(name=name):
                identifier = BENCHMARK_ID if name == BENCHMARK_NAME else PREVIEW_ID
                bundle, binary = self.app(name, name, identifier)
                self.assertEqual(conflicting_previews(str(binary)), [str(bundle)])

    def test_installed_app_and_non_app_commands_are_not_preview_processes(self):
        _, binary = self.app('Applications', 'Harness', RELEASE_ID)
        with patch('isolation.Path.home', return_value=self.root):
            self.assertEqual(conflicting_previews(f'{binary}\n/usr/bin/python3\n/bin/zsh'), [])

    def test_renamed_development_build_is_not_mistaken_for_installed_app(self):
        bundle, binary = self.app('code/desktop/build/macos/Build/Products/Release',
                                  'Harness', RELEASE_ID)
        with patch('isolation.Path.home', return_value=self.root):
            self.assertEqual(conflicting_previews(str(binary)), [str(bundle)])

    def test_install_location_cannot_exempt_legacy_or_benchmark_identity(self):
        for name, identifier in (('Harness V2', PREVIEW_ID), (BENCHMARK_NAME, BENCHMARK_ID)):
            bundle, binary = self.app('Applications', name, identifier)
            with patch('isolation.Path.home', return_value=self.root):
                self.assertEqual(conflicting_previews(str(binary)), [str(bundle)])

    def test_unknown_or_unreadable_running_harness_fails_closed(self):
        bundle, binary = self.app('unknown', 'Harness', 'unexpected')
        with self.assertRaises(ValueError):
            conflicting_previews(str(binary))
        (bundle / 'Contents/Info.plist').unlink()
        with self.assertRaises(ValueError):
            conflicting_previews(str(binary))

    def test_built_bundle_requires_both_isolated_identity_and_executable(self):
        bundle, _ = self.app('valid', BENCHMARK_NAME, BENCHMARK_ID)
        validate_benchmark_bundle(bundle)
        for folder, name, identifier, executable in (
            ('wrong-name', 'Harness', BENCHMARK_ID, BENCHMARK_NAME),
            ('wrong-id', BENCHMARK_NAME, PREVIEW_ID, BENCHMARK_NAME),
            ('wrong-binary', BENCHMARK_NAME, BENCHMARK_ID, 'Harness'),
        ):
            wrong, _ = self.app(folder, name, identifier, executable)
            with self.subTest(folder=folder), self.assertRaises(ValueError):
                validate_benchmark_bundle(wrong)

    def test_built_bundle_with_a_url_scheme_is_rejected(self):
        bundle, _ = self.app('schemes', BENCHMARK_NAME, BENCHMARK_ID)
        with (bundle / 'Contents/Info.plist').open('wb') as output:
            plistlib.dump({'CFBundleIdentifier': BENCHMARK_ID, 'CFBundleExecutable': BENCHMARK_NAME,
                           'CFBundleURLTypes': [{'CFBundleURLSchemes': ['harness']}]}, output)
        with self.assertRaises(ValueError):
            validate_benchmark_bundle(bundle)

    def test_benchmark_copy_registers_no_url_scheme(self):
        # Xcode reads the product's Info.plist with a comment plistlib refuses, so the copy is edited as text.
        source = (RUNNER / 'Info.plist').read_text()
        result = benchmark_info(source)
        self.assertNotIn('CFBundleURLTypes', result)
        self.assertNotIn('CFBundleURLSchemes', result)
        kept = [key for key in source.split('<key>')[1:] if not key.startswith(('CFBundleURL', 'CFBundleTypeRole'))]
        self.assertEqual([key.split('<')[0] for key in result.split('<key>')[1:]],
                         [key.split('<')[0] for key in kept])
        sample = ('<dict>\n\t<key>CFBundleURLTypes</key>\n\t<array><dict>\n'
                  '\t\t<key>CFBundleURLSchemes</key><array><string>harness</string></array>\n'
                  '\t</dict></array>\n\t<key>After</key>\n\t<array><string>kept</string></array>\n</dict>\n')
        self.assertEqual(benchmark_info(sample),
                         '<dict>\n\t<key>After</key>\n\t<array><string>kept</string></array>\n</dict>\n')
        self.assertEqual(benchmark_info(result), result)

    def test_connected_host_appends_the_resource_host_and_its_input_once(self):
        window = (RUNNER / 'MainFlutterWindow.swift').read_text()
        code = native_host_code(window, connected=True, tool=TOOL)
        for name in ('ConnectedResourceHost.swift', 'ConnectedInput.swift'):
            self.assertEqual(code.count((TOOL / name).read_text()), 1, name)
        self.assertLess(code.index((TOOL / 'ConnectedResourceHost.swift').read_text()),
                        code.index((TOOL / 'ConnectedInput.swift').read_text()))
        self.assertNotIn((TOOL / 'NativeBenchmark.swift').read_text(), code)
        install = '    ConnectedResourceHost.install(window: self, messenger: flutterViewController.engine.binaryMessenger)\n'
        self.assertEqual(code.count(install), 1)
        self.assertIn(install + '    super.awakeFromNib()', code)
        self.assertIn('    ConnectedResourceHost.validateEnvironment()\n    let flutterViewController = HarnessFlutterViewController()',
                      code)
        self.assertTrue(code.startswith(window[:window.index('    let flutterViewController')]))

    def test_fixture_host_appends_only_the_benchmark_driver(self):
        window = (RUNNER / 'MainFlutterWindow.swift').read_text()
        code = native_host_code(window, connected=False, tool=TOOL)
        self.assertEqual(code.count((TOOL / 'NativeBenchmark.swift').read_text()), 1)
        self.assertNotIn('ConnectedResourceHost', code)
        self.assertNotIn('ConnectedInput', code)
        self.assertIn('    NativeBenchmark.install(window: self, messenger: flutterViewController.engine.binaryMessenger)\n'
                      '    super.awakeFromNib()', code)

    def test_changed_insertion_points_fail_closed(self):
        window = (RUNNER / 'MainFlutterWindow.swift').read_text()
        for broken in (window.replace('    super.awakeFromNib()', ''),
                       window.replace('    let flutterViewController = HarnessFlutterViewController()', '')):
            with self.subTest(), self.assertRaises(RuntimeError):
                native_host_code(broken, connected=True, tool=TOOL)


if __name__ == '__main__':
    unittest.main()
