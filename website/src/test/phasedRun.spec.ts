// @vitest-environment node
import { describe, expect, it } from "vitest";
import { FINISHED, PhasedRunner, STARTED, capped, runPhased, type Bounds } from "./phasedRun";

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

  it("fail a script that started and did not finish, or finished and did not exit, with a line naming that", async () => {
    const runner = new PhasedRunner({ bounds });
    const [file, args] = node(`${say(`${STARTED}\n`)}; ${hold}`);
    await expect(runner.run(file, [...args])).rejects.toThrow("the fixture script started but did not finish within 3000 ms");
    const [exitFile, exitArgs] = node(`${say(`${STARTED}\n`)}; ${say(`${FINISHED}\n`)}; ${hold}`);
    await expect(runner.run(exitFile, [...exitArgs])).rejects.toThrow("the fixture script finished but did not exit within 1500 ms");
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
  it("is kept to its bound, and says what it left out", () => {
    expect(capped("abc", 10)).toBe("abc");
    expect(capped("a".repeat(30), 10)).toBe(`${"a".repeat(10)}\n... (20 more characters left out)`);
  });
});
