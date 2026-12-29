import { defineConfig } from 'vitest/config'

/**
 * The dial end to end on Windows (e2e/dialWindows.e2e.ts) and the Claude and ChatGPT apps' sessions on it
 * (e2e/dialWindowsAppSessions.e2e.ts): a daemon in a throwaway profile and a stand-in dial (e2e/harness/windowsDaemon.ts);
 * and its tools' own checks (e2e/dialWindowsTools.e2e.ts), with Windows' paths here; and the person's accounts there
 * (e2e/accountsWindows.e2e.ts) and the switch between them (e2e/accountSwitchWindows.e2e.ts); and a message to a Terminal,
 * and one that waits when Harness restarts (e2e/terminalMessageWindows.e2e.ts); and a new Codex agent's turns, told as
 * they run (e2e/codexTurnsWindows.e2e.ts). Run with `E2E_BUNDLE=1` (the daemon
 * starts from the run's bundle, e2e/harness/bundle.ts) and `HARNESS_PTY_BIN` naming the harness-pty.exe built from pty/.
 *
 * Its own config: vitest.e2e.config.ts's global setups (a short TMPDIR for Unix sockets, a Node alone in its folder,
 * macOS's process-image helper) are for the tmux daemon of the Unix suite.
 */
export default defineConfig({
  test: {
    environment: 'node',
    setupFiles: ['./vitest.setup.ts', './e2e/harness/artifactsSetup.ts'],
    // The daemons the run's bundle starts never write the account's real profile (src/testing/realProfile.ts, #5070).
    globalSetup: ['./e2e/harness/bundle.ts', './src/testing/realProfile.ts'],
    include: ['e2e/dialWindows.e2e.ts', 'e2e/dialWindowsTools.e2e.ts', 'e2e/dialWindowsAppSessions.e2e.ts', 'e2e/accountsWindows.e2e.ts',
      'e2e/accountSwitchWindows.e2e.ts', 'e2e/terminalMessageWindows.e2e.ts', 'e2e/codexTurnsWindows.e2e.ts'],
    testTimeout: 180_000,
    hookTimeout: 180_000,
    fileParallelism: false,
    maxWorkers: 1,
    pool: 'forks',
  },
})
