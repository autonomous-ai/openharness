import { execFile, spawn } from "child_process";
import { join } from "path";

/**
 * A fixture script run by Windows PowerShell, waited on by what it says rather than by one deadline on the process
 * (#5444). The fixture prints [STARTED] as its first line, once PowerShell has started and parsed it, and [FINISHED]
 * as its last, once its body ran to the end; then the process exits. Each phase has its own bound, so a stall says
 * where it stopped: PowerShell that never ran the script (on run 49463206495 every fixture after the third hit the
 * old 15 s bound for 10 minutes, where the slowest case takes 6 s), a script that hangs, or an exit that does not come.
 */
export const STARTED = "[fixture:started]";
export const FINISHED = "[fixture:finished]";

export type Stall = "start" | "finish" | "exit";
/** startMs from the spawn, finishMs from the spawn, exitMs from the finished line. */
export interface Bounds { startMs: number; finishMs: number; exitMs: number }
export interface PhasedResult {
  status: number | null;
  stdout: string;
  stderr: string;
  stall: Stall | null;
  /** When each phase was seen, in ms from the spawn. */
  times: { start?: number; finish?: number; exit?: number };
}
interface Options {
  bounds: Bounds;
  env?: NodeJS.ProcessEnv;
  /** Asked once the child has stalled, while it is still there: what the job log should say of the cause. */
  onStall?: (pid: number, stall: Stall) => Promise<void>;
}

/** A child that outlived its bound, and its descendants: a PowerShell fixture starts esptool fakes and sleepers. */
function endTree(pid: number): Promise<void> {
  if (process.platform !== "win32") {
    try { process.kill(pid, "SIGKILL") } catch { /* gone already */ }
    return Promise.resolve();
  }
  const taskkill = join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe");
  return new Promise((done) => { execFile(taskkill, ["/PID", String(pid), "/T", "/F"], { timeout: 10_000, windowsHide: true }, () => done()) });
}

/** Without its phase lines: the started line leads the output, the finished line ends what the body printed. */
function withoutPhaseLines(stdout: string): string {
  return stdout.replace(`${STARTED}\n`, "").replace(`${FINISHED}\n`, "");
}

export function runPhased(file: string, args: string[], { bounds, env, onStall }: Options): Promise<PhasedResult> {
  return new Promise((resolve) => {
    const began = performance.now();
    const at = () => Math.round(performance.now() - began);
    const child = spawn(file, args, { env, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    let stall: Stall | null = null;
    const times: PhasedResult["times"] = {};
    let timer: NodeJS.Timeout | undefined;
    const arm = (phase: Stall, ms: number) => {
      clearTimeout(timer);
      timer = setTimeout(() => void stalled(phase), Math.max(0, ms));
    };
    const stalled = async (phase: Stall) => {
      if (stall !== null || child.pid === undefined) return;
      stall = phase;
      try { await onStall?.(child.pid, phase) } catch { /* the evidence is best effort; the stall is the failure */ }
      await endTree(child.pid);
      // A process that exited while a descendant still holds its output never closes: let go of the pipes.
      child.stdout.destroy();
      child.stderr.destroy();
    };
    child.stdout.setEncoding("utf8");
    child.stderr.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      stdout += chunk;
      if (times.start === undefined && stdout.includes(STARTED)) {
        times.start = at();
        arm("finish", bounds.finishMs - times.start);
      }
      if (times.finish === undefined && stdout.includes(FINISHED)) {
        times.finish = at();
        arm("exit", bounds.exitMs);
      }
    });
    child.stderr.on("data", (chunk: string) => { stderr += chunk });
    arm("start", bounds.startMs);
    const settle = (status: number | null) => {
      clearTimeout(timer);
      if (stall === null) times.exit = at();
      resolve({ status, stdout: withoutPhaseLines(stdout), stderr, stall, times });
    };
    child.once("error", (error) => { stderr += `${error.message}\n`; settle(null) });
    child.once("close", (code) => settle(code));
  });
}

/**
 * Evidence without command lines or window titles (#5444): Defender's detections quote the command line they caught
 * (`CmdLine:_...`), and tasklist's last CSV column is a console's title, which cmd.exe sets to the command it runs.
 */
export function redacted(text: string): string {
  return text.replace(/CmdLine:[^\r\n]*/g, "CmdLine: (left out)").replace(/^((?:"[^"]*",){7}"[^"]*"),.*$/gm, "$1");
}

/** A section of evidence, no longer than [max] characters. */
export function capped(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max)}\n... (${text.length - max} more characters left out)`;
}

const percentile = (values: number[], at: number) =>
  values.length === 0 ? 0 : [...values].sort((a, b) => a - b)[Math.min(values.length - 1, Math.floor(values.length * at))];

/**
 * The fixtures of one spec. A stall fails its fixture with a line naming the phase. Once PowerShell did not start a
 * script, every later fixture fails at once with that line: it is the runner, and each would spend its whole bound
 * finding that out again. The cause is asked about at the first stall only, so the job log says it once.
 */
export class PhasedRunner {
  private refused: string | null = null;
  private asked = false;
  private readonly seen: Array<PhasedResult["times"]> = [];
  constructor(private readonly options: Omit<Options, "env">) {}

  async run(file: string, args: string[], env?: NodeJS.ProcessEnv): Promise<PhasedResult> {
    if (this.refused) throw new Error(this.refused);
    const { bounds, onStall } = this.options;
    const result = await runPhased(file, args, {
      bounds, env,
      onStall: async (pid, stall) => {
        // Refused from the stall on, not from the end of the run: ending a stuck PowerShell may itself not end.
        if (stall === "start") this.refused = stallLine(stall, bounds);
        if (this.asked || !onStall) return;
        this.asked = true;
        await onStall(pid, stall);
      },
    });
    this.seen.push(result.times);
    if (result.stall === null) return result;
    throw new Error(`${stallLine(result.stall, bounds)}${result.stderr ? `\n${capped(result.stderr, 2_000)}` : ""}`);
  }

  /** Each phase's slowest and median time over the runs so far, in ms: what the bounds are sized from. */
  summary(): string {
    const phase = (name: keyof PhasedResult["times"], from: keyof PhasedResult["times"] | null) => {
      const values = this.seen.flatMap((t) => t[name] === undefined || (from && t[from] === undefined) ? [] : [t[name]! - (from ? t[from]! : 0)]);
      return `${name} max ${percentile(values, 1)} ms (median ${percentile(values, 0.5)})`;
    };
    return `[fixtures] ${this.seen.length} runs: ${phase("start", null)}, ${phase("finish", "start")}, ${phase("exit", "finish")}`;
  }
}

function stallLine(stall: Stall, bounds: Bounds): string {
  switch (stall) {
    case "start": return `Windows PowerShell did not start the fixture script within ${bounds.startMs} ms: the runner, not the flasher`;
    case "finish": return `the fixture script started but did not finish within ${bounds.finishMs} ms`;
    case "exit": return `the fixture script finished but did not exit within ${bounds.exitMs} ms`;
  }
}

const EVIDENCE_MS = 10_000;
const SECTION_CHARS = 6_000;

/** One command's answer, bounded in time and size: what it printed, or why there is nothing. */
function answer(title: string, file: string, args: readonly string[]): Promise<string> {
  return new Promise((done) => {
    execFile(file, [...args], { timeout: EVIDENCE_MS, windowsHide: true, maxBuffer: 1 << 20, encoding: "utf8" }, (error, stdout, stderr) => {
      const said = redacted(`${stdout}${stderr}`.trim());
      // A string code is the spawn's or the buffer's; else killed is the timeout's, and a number the exit status.
      const why = !error ? "" : typeof error.code === "string" ? ` (${error.code})`
        : error.killed ? ` (no answer in ${EVIDENCE_MS} ms)` : ` (exit ${error.code})`;
      done(`---- ${title}${why}\n${capped(said, SECTION_CHARS)}`);
    });
  });
}

/**
 * What the job log says when a fixture stalls on Windows, so the next occurrence names its cause (#5444): Defender's
 * state and its events of the last 10 minutes (its real-time scan reads every script PowerShell runs), and the stuck
 * child's process tree. Names, ids, times and Defender's own text only: no command line or window title, which can carry
 * a token (redacted). Each section is bounded in time and size; asked at once, as PowerShell itself may be what is stuck.
 */
export async function windowsStallEvidence(pid: number): Promise<string> {
  const system32 = join(process.env.SystemRoot || "C:\\Windows", "System32");
  const powershell = join(system32, "WindowsPowerShell", "v1.0", "powershell.exe");
  const ask = (script: string) => [powershell, ["-NoProfile", "-NonInteractive", "-Command", script]] as const;
  const status = ask("Get-MpComputerStatus | Select-Object AMRunningMode, AMServiceEnabled, AntivirusEnabled, "
    + "RealTimeProtectionEnabled, OnAccessProtectionEnabled, IoavProtectionEnabled, BehaviorMonitorEnabled, "
    + "AntivirusSignatureLastUpdated, AMEngineVersion, QuickScanStartTime, QuickScanEndTime, FullScanStartTime, "
    + "FullScanEndTime | Format-List | Out-String -Width 200");
  const tree = ask(`$all = Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, Name, CreationDate, `
    + `UserModeTime, KernelModeTime; $ids = @(${pid}); do { $more = @($all | Where-Object { $ids -contains $_.ParentProcessId `
    + `-and $ids -notcontains $_.ProcessId } | ForEach-Object ProcessId); $ids += $more } while ($more.Count); `
    + `$all | Where-Object { $ids -contains $_.ProcessId } | Format-Table -AutoSize | Out-String -Width 200`);
  const sections = await Promise.all([
    answer("Get-MpComputerStatus", ...status),
    answer("Defender Operational events, last 10 minutes", join(system32, "wevtutil.exe"), ["qe",
      "Microsoft-Windows-Windows Defender/Operational", "/rd:true", "/c:30", "/f:text",
      "/q:*[System[TimeCreated[timediff(@SystemTime) <= 600000]]]"]),
    answer(`the stuck child ${pid} and its descendants`, ...tree),
    answer("PowerShell processes, by tasklist (it needs no PowerShell)", join(system32, "tasklist.exe"),
      ["/v", "/fo", "csv", "/fi", "IMAGENAME eq powershell.exe"]),
    answer("Defender's engine process", join(system32, "tasklist.exe"), ["/v", "/fo", "csv", "/fi", "IMAGENAME eq MsMpEng.exe"]),
  ]);
  return [`[fixtures] stall evidence for PowerShell ${pid}`, ...sections].join("\n");
}
