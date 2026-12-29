/**
 * The [n]th pid no system gives, for a spec's process that is a number only. A small one can be the test worker's own (pid
 * 1000 on the Windows arm64 runner): Linux gives pids below 2^22, macOS up to 99999, Windows multiples of 4.
 */
export const fakePid = (n: number): number => 2 ** 22 + 2 * n + 1
