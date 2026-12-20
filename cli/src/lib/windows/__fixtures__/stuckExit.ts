/**
 * A preload (`--import`) in which process.exit never returns, as Node's can: it joins V8's background threads while
 * one of them waits for the main thread to collect garbage (nodejs/node#54918, #5775). A start that has to end by
 * itself hangs under it when it calls process.exit, every time and not one time in hundreds.
 */
export const STUCK_EXIT = `data:text/javascript,${encodeURIComponent(
  "process.exit = () => { process.stderr.write('process.exit was called\\n'); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0) }")}`
