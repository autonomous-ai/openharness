// @vitest-environment node
import { describe, expect, it } from "vitest";
import { FINISHED, PhasedRunner, STARTED, capped, redacted, runPhased, type Bounds } from "./phasedRun";

// A child that stands in for Windows PowerShell running a fixture script: Node, on every platform, saying the same
// phase lines the fixture does (flash-circle-ps1.spec.ts), or holding where a stalled PowerShell would.
const node = (script: string) => [process.execPath, ["-e", script]] as const;
const say = (text: string) => `process.stdout.write(${JSON.stringify(text)})`;
const hold = "setInterval(() => {}, 1000)";
const bounds: Bounds = { startMs: 1_500, finishMs: 3_000, exitMs: 1_500 };
const alive = (pid: number) => { try { process.kill(pid, 0); return true } catch { return false } };

describe("a fixture run waited on by its phases", () => {
  it("returns the output without the phase lines, and the status", async () => {
    const [file, args] = node(`${say(`${STARTED}\n`)}; ${say("progress\r100%\r")}; ${say(`${FINISHED}\n`)}; process.exitCode = 0`);
    const result = await runPhased(file, [...args], { bounds });
    expect(result).toMatchObject({ stall: null, status: 0, stdout: "progress\r100%\r" });
  });

  it("returns a script that ends before its last line as it ended, with no stall", async () => {
    const [file, args] = node(`${say(`${STARTED}\n`)}; process.stderr.write("error: cancelled"); process.exit(130)`);
    const result = await runPhased(file, [...args], { bounds });
    expect(result).toMatchObject({ stall: null, status: 130, stderr: "error: cancelled" });
  });

  for (const [stall, script] of [
    ["start", hold],
    ["finish", `${say(`${STARTED}\n`)}; ${hold}`],
    ["exit", `${say(`${STARTED}\n`)}; ${say(`${FINISHED}\n`)}; ${hold}`],
  ] as const) {
    it(`names a ${stall} stall, asks about the stuck child while it is there, then ends it`, async () => {
      const [file, args] = node(script);
      const asked: Array<{ pid: number; alive: boolean }> = [];
      const result = await runPhased(file, [...args], {
        bounds, onStall: async (pid) => { asked.push({ pid, alive: alive(pid) }) },
      });
      expect(result.stall).toBe(stall);
      expect(asked).toHaveLength(1);
      expect(asked[0].alive).toBe(true);
      expect(alive(asked[0].pid)).toBe(false);
    }, 15_000);
  }

  // A fixture's esptool fake or lock holder outlives it, holding its output: the run must still end.
  it("ends, when the child exited and a descendant it left still holds the output", async () => {
    const descendant = `require("child_process").spawn(process.execPath, ["-e", "setTimeout(() => {}, 20000)"], `
      + `{ stdio: ["ignore", "inherit", "inherit"] })`;
    const [file, args] = node(`const d = ${descendant}; ${say(`${STARTED}\n`)}; process.stdout.write("descendant " + d.pid + "\\n"); `
      + `${say(`${FINISHED}\n`)}; process.exit(0)`);
    const result = await runPhased(file, [...args], { bounds });
    const pid = Number(/descendant (\d+)/.exec(result.stdout)?.[1]);
    try { process.kill(pid, "SIGKILL") } catch { /* gone already */ }
    expect(result.stall).toBe("exit");
  }, 15_000);

  it("names a program that could not be started", async () => {
    const result = await runPhased("/no/such/powershell.exe", [], { bounds });
    expect(result).toMatchObject({ stall: null, status: null });
    expect(result.stderr).toContain("ENOENT");
  });
});

describe("the fixtures of one spec", () => {
  it("fail at once, with the same line, once PowerShell did not start one; the cause is asked about once", async () => {
    let asked = 0;
    const runner = new PhasedRunner({ bounds, onStall: async () => { asked++ } });
    const [file, args] = node(hold);
    await expect(runner.run(file, [...args])).rejects.toThrow(
      "Windows PowerShell did not start the fixture script within 1500 ms: the runner, not the flasher");
    const at = Date.now();
    await expect(runner.run(file, [...args])).rejects.toThrow(
      "Windows PowerShell did not start the fixture script within 1500 ms: the runner, not the flasher");
    expect(Date.now() - at).toBeLessThan(500);
    expect(asked).toBe(1);
  }, 15_000);

  // A PowerShell that does not end can hold the stalled run past its bound; the next fixture must not wait for it.
  it("fail at once from the moment PowerShell did not start one, while that run is still being ended", async () => {
    let seen!: (pid: number) => void;
    const stalledPid = new Promise<number>((resolve) => { seen = resolve });
    const runner = new PhasedRunner({ bounds, onStall: (pid) => { seen(pid); return new Promise(() => {}) } });
    const [file, args] = node(hold);
    const first = runner.run(file, [...args]);
    first.catch(() => {});
    const pid = await stalledPid;
    try {
      const at = Date.now();
      await expect(runner.run(file, [...args])).rejects.toThrow("Windows PowerShell did not start the fixture script within 1500 ms");
      expect(Date.now() - at).toBeLessThan(500);
    } finally { process.kill(pid, "SIGKILL") }
    await expect(first).rejects.toThrow("Windows PowerShell did not start the fixture script within 1500 ms");
  }, 15_000);

  it("fail a script that started and did not finish, or finished and did not exit, with a line naming that", async () => {
    let asked = 0;
    const runner = new PhasedRunner({ bounds, onStall: async () => { asked++ } });
    const [file, args] = node(`${say(`${STARTED}\n`)}; ${hold}`);
    await expect(runner.run(file, [...args])).rejects.toThrow("the fixture script started but did not finish within 3000 ms");
    const [exitFile, exitArgs] = node(`${say(`${STARTED}\n`)}; ${say(`${FINISHED}\n`)}; ${hold}`);
    await expect(runner.run(exitFile, [...exitArgs])).rejects.toThrow("the fixture script finished but did not exit within 1500 ms");
    expect(asked).toBe(1);
  }, 20_000);

  it("says each phase's slowest and median time, for the bounds to be sized from", async () => {
    const runner = new PhasedRunner({ bounds });
    for (let i = 0; i < 3; i++) {
      const [file, args] = node(`${say(`${STARTED}\n`)}; ${say(`${FINISHED}\n`)}`);
      await runner.run(file, [...args]);
    }
    expect(runner.summary()).toMatch(
      /^\[fixtures\] 3 runs: start max \d+ ms \(median \d+\), finish max \d+ ms \(median \d+\), exit max \d+ ms \(median \d+\)$/);
  });
});

describe("a section of the stall's evidence", () => {
  // Defender's detections quote the command line they caught, and tasklist's last column is a console's title, which
  // cmd.exe sets to the command it runs: either can carry a token into a public job log.
  it("leaves out command lines and window titles", () => {
    expect(redacted(" Path: CmdLine:_C:\\powershell.exe -Command secret-token\r\n Process Name: x")).toBe(
      " Path: CmdLine: (left out)\r\n Process Name: x");
    expect(redacted([
      '"Image Name","PID","Session Name","Session#","Mem Usage","Status","User Name","CPU Time","Window Title"\r',
      '"powershell.exe","42","Services","0","50,000 K","Unknown","runner","0:00:01","cmd.exe - npm run x --token=secret"\r',
    ].join("\n"))).toBe([
      '"Image Name","PID","Session Name","Session#","Mem Usage","Status","User Name","CPU Time"\r',
      '"powershell.exe","42","Services","0","50,000 K","Unknown","runner","0:00:01"\r',
    ].join("\n"));
  });

  it("is kept to its bound, and says what it left out", () => {
    expect(capped("abc", 10)).toBe("abc");
    expect(capped("a".repeat(30), 10)).toBe(`${"a".repeat(10)}\n... (20 more characters left out)`);
  });
});
