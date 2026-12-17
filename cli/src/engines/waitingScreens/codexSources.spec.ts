/**
 * Codex's waiting-screen sources from `codex-rs/tui/src` (#5625, plan decision 4). Inputs are small files in the shapes
 * of the real ones at rust-v0.174.0 and rust-v0.178.0.
 */
import { describe, expect, it } from 'vitest'
import { codexSources, isTestFile, withoutTests } from './codexSources.js'

const one = (path: string, text: string) => codexSources([{ path, text }])
const ids = (path: string, text: string) => one(path, text).map((source) => source.id)

describe('codexSources', () => {
  it('names a bottom-pane view by its type', () => {
    expect(one('bottom_pane/approval_overlay.rs', 'impl BottomPaneView for ApprovalOverlay {\n}\n')).toEqual([{
      id: 'view:ApprovalOverlay',
      where: 'codex-rs/tui/src/bottom_pane/approval_overlay.rs',
      text: 'impl BottomPaneView for ApprovalOverlay {',
    }])
  })

  it('names a file that runs its own loop', () => {
    expect(one('cwd_prompt.rs', 'fn run() {\n    let events = tui.prompt_event_stream();\n}\n')).toEqual([{
      id: 'loop:cwd_prompt.rs',
      where: 'codex-rs/tui/src/cwd_prompt.rs',
      text: 'let events = tui.prompt_event_stream();',
    }])
    expect(ids('update_prompt.rs', 'fn run() {\n    let mut events = tui.input_stream();\n}\n'))
      .toEqual(['loop:update_prompt.rs'])
    expect(ids('daemon_recovery.rs', 'fn run() {\n    {\n        let events = tui.event_stream();\n    }\n}\n'))
      .toEqual(['loop:daemon_recovery.rs'])
    expect(ids('onboarding/auth.rs', 'impl StepStateProvider for AuthModeWidget {\n}\n'))
      .toEqual(['loop:onboarding/auth.rs'])
  })

  it('does not take the streams\' own definitions for a loop', () => {
    const tui = [
      'impl Tui {',
      '    pub fn event_stream(&self) -> impl Stream<Item = TuiEvent> {',
      '        Box::pin(self.input_stream())',
      '    }',
      '}',
      '',
    ].join('\n')
    expect(one('tui.rs', tui)).toEqual([])
  })

  it('names a file that builds a selection list', () => {
    expect(one('chatwidget/rate_limits.rs', 'fn nudge() {\n    SelectionViewParams {\n    };\n}\n')).toEqual([{
      id: 'select:chatwidget/rate_limits.rs',
      where: 'codex-rs/tui/src/chatwidget/rate_limits.rs',
      text: 'SelectionViewParams {',
    }])
    expect(one('chatwidget/rate_limits.rs', 'use crate::bottom_pane::SelectionViewParams;\n')).toEqual([])
  })

  it('reads no test file', () => {
    const view = 'impl BottomPaneView for StatusView {\n}\n'
    for (const path of [
      'chatwidget/tests/popups_and_settings.rs',
      'app/tests.rs',
      'resume_permissions_tests.rs',
      'app/test_support.rs',
      'custom_terminal_test_support.rs',
    ]) {
      expect(isTestFile(path), path).toBe(true)
      expect(one(path, view), path).toEqual([])
    }
    expect(isTestFile('status/latest.rs')).toBe(false)
    expect(ids('status/latest.rs', view)).toEqual(['view:StatusView'])
  })

  it('skips a view in a test module', () => {
    expect(one('bottom_pane/mod.rs', '#[cfg(test)]\nmod tests {\n    impl BottomPaneView for TestPane {\n    }\n}\n'))
      .toEqual([])
  })

  it('reads the real code after a one-line test module', () => {
    const text = '#[cfg(test)]\nmod tests;\nfn f() {\n    SelectionViewParams {\n    };\n}\n'
    expect(ids('chatwidget/reconnect.rs', text)).toEqual(['select:chatwidget/reconnect.rs'])
  })

  it('skips a multi-line test fn whose signature names SelectionViewParams', () => {
    const testFn = '#[cfg(test)]\npub(crate) fn build_keymap_picker_params(\n    a: &A,\n) -> SelectionViewParams {\n    x(a)\n}\n'
    expect(one('keymap_setup/picker.rs', testFn)).toEqual([])
    const realFn = 'fn build() -> Params {\n    SelectionViewParams {\n    }\n}\n'
    expect(one('keymap_setup/picker.rs', testFn + realFn)).toEqual([{
      id: 'select:keymap_setup/picker.rs',
      where: 'codex-rs/tui/src/keymap_setup/picker.rs',
      text: 'SelectionViewParams {',
    }])
  })

  it('lists every file\'s sources in input order', () => {
    const sources = codexSources([
      { path: 'b.rs', text: 'impl BottomPaneView for B {\n}\nfn f() {\n    SelectionViewParams {\n    };\n}\n' },
      { path: 'a.rs', text: 'impl<\'a> BottomPaneView<\'a> for A<\'a> {\n}\n' },
    ])
    expect(sources.map((source) => source.id)).toEqual(['view:B', 'select:b.rs', 'view:A'])
  })
})

describe('withoutTests', () => {
  it('ends a test item at its first column-0 line ending in ; or }, trailing spaces ignored', () => {
    const text = '#[cfg(test)]  \n#[path = "picker_tests.rs"]\nmod tests;   \nfn real() {}\n'
    expect(withoutTests(text)).toBe('fn real() {}\n')
  })
})
