import { createHash } from "crypto";
import {
  chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync,
  statSync,
  symlinkSync, utimesSync, writeFileSync,
} from "fs";
import { tmpdir } from "os";
import { join } from "path";
import { spawn, spawnSync } from "child_process";
import { once } from "events";
import { describe, expect, it } from "vitest";

const script = join(process.cwd(), "src", "app", "flash-circle.sh", "flash-circle.sh");

describe("/flash-circle.sh boot-version verification", () => {
  it("is valid Bash and parses a serial log containing invalid UTF-8 bytes", () => {
    expect(spawnSync("bash", ["-n", script], { encoding: "utf8" }).status).toBe(0);

    const directory = mkdtempSync(join(tmpdir(), "harness-flash-log-"));
    const log = join(directory, "boot.log");
    writeFileSync(log, Buffer.concat([
      Buffer.from("booting\r\n"),
      Buffer.from([0xff, 0xfe, 0x00]),
      Buffer.from("\r\nApp version: 0.0.39\r\n"),
    ]));

    try {
      const result = spawnSync(
        "bash",
        ["-c", "LC_ALL=C sed -n 's/.*App version: *//p' \"$1\" | head -1 | tr -d '\\r'", "bash", log],
        { encoding: "utf8" },
      );
      expect(result.status).toBe(0);
      expect(result.stdout).toBe("0.0.39\n");
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("uses the byte locale while reading the serial boot log", () => {
    const source = readFileSync(script, "utf8");

    expect(source).toContain('LC_ALL=C sed -n \'s/.*App version: *//p\'');
  });

  it("stops the Harness adapter before probing or flashing a board", () => {
    const source = readFileSync(script, "utf8");
    const stop = source.indexOf("stop_harness_for_flash");
    const flashFlow = source.indexOf('if [ "$NO_FLASH" -eq 0 ]; then');

    expect(source).toContain("harness stop");
    expect(stop).toBeGreaterThan(-1);
    expect(flashFlow).toBeGreaterThan(stop);
    expect(source).toContain('[ "$DETECT_ONLY" -eq 1 ] || stop_harness_for_flash');
    expect(source).toContain("ensure_esptool");
    expect(source).toContain("pick_port");
  });

  it("starts the adapter again however the script ends", () => {
    // A LINE AT THE END IS NOT ENOUGH, and that is the whole point of asserting on the trap. There are
    // several ways out of this script once the daemon is already down: --no-flash exits early, `die`
    // aborts on any failure from that moment on, and a person can interrupt a two-minute write. Each of
    // those leaving Harness stopped is worse than never having flashed — the dial goes dark and the
    // computer no longer knows it exists, and nobody reporting that later would call it a flasher bug.
    const source = readFileSync(script, "utf8");

    expect(source).toContain("trap flash_cleanup EXIT INT TERM");
    expect(source).toContain("harness start");
    // Only ever restarts what this script stopped: a board flashed on a machine with no Harness, or with
    // Harness already down, must not have a daemon started behind the user's back.
    expect(source).toContain('[ "$HARNESS_STOPPED" -eq 1 ] || return 0');
  });

  it("bounds the probe and never leaves esptool behind", () => {
    const source = readFileSync(script, "utf8");

    // A probe with no time limit is what made the dialog spin: esptool blocks for ever on a port
    // that never answers, and macOS ships no `timeout`(1) to wrap it in.
    expect(source).toContain("run_bounded");
    expect(source).toContain('PROBE_TIMEOUT="${HARNESS_PROBE_TIMEOUT:-25}"');
    expect(source).toMatch(/run_bounded "\$PROBE_TIMEOUT"/);
    // Once is enough to answer "is there an ESP32-S3 here", and each retry resets the board.
    expect(source).toContain("--connect-attempts 1");

    // The cleanup trap is armed BEFORE anything can spawn esptool, and outside the branch that
    // --detect-only skips — a cancelled detection used to have no trap at all, so its esptool was
    // reparented to init still holding the port, and they stacked up.
    const earlyTrap = source.indexOf("trap kill_child EXIT INT TERM");
    const firstProbe = source.indexOf("pick_port\n");
    expect(earlyTrap).toBeGreaterThan(-1);
    expect(earlyTrap).toBeLessThan(firstProbe);
    // TERM does not reach an esptool blocked in a serial read; that is how they survived being
    // cancelled, so the cleanup escalates.
    // `-s SIG -- -PID`, and the punctuation is load-bearing: `kill -TERM -1234` makes bash read
    // `-1234` as a signal NAME, report success, and signal nothing — that form was tried against a
    // process that ignores TERM and it survived.
    expect(source).toContain('kill -s KILL -- "-$CHILD_PID"');
    // Job control for the spawn, so the child leads its own group and the negative pid reaches
    // esptool's own child too — killing just the pid left that grandchild holding the port.
    expect(source).toContain("set -m");
  });

  it("tells the desktop app it is holding the port, before letting go of it", () => {
    // The desktop app supervises the daemon on a five-second timer and starts anything it finds
    // missing. Stopping the daemon without saying why means the app puts it straight back, it
    // reopens the dial, and esptool loses the port mid-write — the flash then dies with "No more
    // data to read from the serial port", which reads like broken hardware and is not.
    const source = readFileSync(script, "utf8");
    const flag = source.indexOf('> "$CACHE_DIR/flashing"');
    const stop = source.indexOf("harness stop >/dev/null");

    expect(flag).toBeGreaterThan(-1);
    // ORDER MATTERS: raised before the daemon goes down, or the app can win the race in between.
    expect(flag).toBeLessThan(stop);
    // Cleared on the way back up, in the same place the daemon is restarted — which is the trap, so
    // every exit path clears it.
    expect(source).toContain('rm -f "$CACHE_DIR/flashing"');
    // A timestamp, not a lock file: a script killed with -9 cannot clean up, and the app ignores a
    // flag older than its staleness window rather than leaving the daemon unsupervised for ever.
    expect(source).toContain('printf \'%s\\n\' "$(date +%s)"');
  });
});

// The circle flash's own esptool install (#5155), offline: --detect-only with a given port installs esptool and probes
// no board. A fake uname names an Apple Silicon Mac, the mirror is a folder over file:// serving a tarball that is not
// the vendor's with its own .sha256 matching it, the vendor release is a folder that does not exist, and a curl wrapper
// records every URL. The local fallback is a fake esptool on PATH. A cached esptool is one an older flasher installed on
// the mirror's own .sha256.
describe("/flash-circle.sh esptool install for a circle flash", () => {
  const realCurl = spawnSync("bash", ["-c", "command -v curl"], { encoding: "utf8" }).stdout.trim();

  function circleFlash(version: string, { cached = false } = {}) {
    const root = mkdtempSync(join(tmpdir(), "harness-flash-esptool-"));
    const asset = `esptool-v${version}-macos-arm64.tar.gz`;
    const mirror = join(root, "mirror", "esptool", version);
    const bin = join(root, "bin");
    for (const folder of [mirror, bin, join(root, "src", "esptool-macos-arm64"), join(root, "home")]) {
      mkdirSync(folder, { recursive: true });
    }
    const tool = (name: string, body: string) => {
      writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
      chmodSync(join(bin, name), 0o755);
    };
    tool("uname", 'case "$1" in -s) echo Darwin ;; -m) echo arm64 ;; *) exit 1 ;; esac');
    tool("curl", `printf '%s\\n' "$*" >> '${root}/curl.log'\nexec '${realCurl}' "$@"`);
    tool("esptool", "exit 0");
    writeFileSync(join(root, "src", "esptool-macos-arm64", "esptool"), "#!/bin/sh\necho mirror\n", { mode: 0o755 });
    const tarball = join(mirror, asset);
    expect(spawnSync("tar", ["-czf", tarball, "-C", join(root, "src"), "esptool-macos-arm64"]).status).toBe(0);
    const sha = createHash("sha256").update(readFileSync(tarball)).digest("hex");
    writeFileSync(`${tarball}.sha256`, `${sha}  ${asset}\n`);
    if (cached) {
      const folder = join(root, "cache", `esptool-v${version}-macos-arm64`, "esptool-macos-arm64");
      mkdirSync(folder, { recursive: true });
      writeFileSync(join(folder, "esptool"), "#!/bin/sh\necho cached\n", { mode: 0o755 });
    }
    try {
      const result = spawnSync("bash", [script, "--detect-only", "--port", "/dev/null"], {
        encoding: "utf8",
        timeout: 30_000,
        env: {
          PATH: `${bin}:/usr/bin:/bin`, HOME: join(root, "home"), HARNESS_FLASHER_CACHE: join(root, "cache"),
          FLASHER_BASE: `file://${root}/mirror`, ESPTOOL_RELEASE_BASE: `file://${root}/release`, ESPTOOL_VERSION: version,
          NODE_ENV: process.env.NODE_ENV ?? "test",
        },
      });
      const installed = (readdirSync(join(root, "cache"), { recursive: true }) as string[])
        .filter((file) => file.split("/").pop() === "esptool");
      let requests = "";
      try { requests = readFileSync(join(root, "curl.log"), "utf8"); } catch { /* no request at all */ }
      return { result, installed, requests, sha, mirrorUrl: `file://${root}/mirror/esptool/${version}/${asset}` };
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }

  it("installs nothing for a version with no pin, and never reads the mirror's sha256", () => {
    const { result, installed, requests } = circleFlash("9.9.9");

    expect(installed, result.stdout + result.stderr).toEqual([]);
    // Nothing is downloaded: neither the mirror's file, nor its .sha256, nor the vendor's.
    expect(requests).toBe("");
    expect(result.stderr).toContain("no pinned sha256 for esptool 9.9.9");
    // The circle flash goes on with the machine's own esptool.
    expect(result.stderr).toContain("(no pinned esptool from the mirror or the esptool release — falling back to a local esptool)");
    expect(result.status, result.stderr).toBe(0);
  });

  it("runs no cached esptool for a version with no pin", () => {
    const { result, requests } = circleFlash("9.9.9", { cached: true });

    // The cache is passed over, as a download would be: the run goes on with the machine's own esptool.
    expect(result.stderr, result.stdout).toContain("no pinned sha256 for esptool 9.9.9");
    expect(requests).toBe("");
    expect(result.status, result.stderr).toBe(0);
  });

  it("refuses a pinned version's mirror file that its own sha256 vouches for, naming both hashes", () => {
    const { result, installed, requests, sha, mirrorUrl } = circleFlash("5.3.1");

    expect(installed, result.stdout + result.stderr).toEqual([]);
    expect(result.stderr).toContain(
      `sha256 mismatch for esptool-v5.3.1-macos-arm64.tar.gz from ${mirrorUrl} (pinned f63f7203d88c, got ${sha.slice(0, 12)}) — not installing`,
    );
    expect(requests).toContain(mirrorUrl);
    expect(requests).not.toContain(".sha256");
    expect(result.status, result.stderr).toBe(0);
  });
});

// The cached esptool is checked on every run (#5167): the pin is the archive's sha256, so the archive stays in the cache
// and the folder that runs is unpacked from it afresh whenever it differs. Offline, --esptool-path on a fake Apple
// Silicon Mac with a temp cache, the vendor release unreachable and a curl wrapper recording every URL. The pin is the
// vendor's digest, which no archive made here can have: a shasum wrapper reports the pin for the one archive this test
// calls the vendor's, and every other file's real sha256, so a wrong archive is still refused on its own hash.
// Each run waits on the flasher for up to its own 30 s timeout, so that ends a stuck run first, with what it printed.
describe("/flash-circle.sh checks a cached esptool against its pin", { timeout: 35_000 }, () => {
  const asset = "esptool-v5.3.1-macos-arm64.tar.gz";
  const pin = /esptool-v5\.3\.1-macos-arm64\.tar\.gz\)\s+echo ([0-9a-f]{64})/.exec(readFileSync(script, "utf8"))![1];
  const which = (tool: string) => spawnSync("bash", ["-c", `command -v ${tool}`], { encoding: "utf8" }).stdout.trim();
  const realCurl = which("curl");
  const realShasum = which("shasum");
  const realTar = which("tar");

  // The cached folder: "changed" holds an esptool that is not the vendor's, "unpacked" is the vendor's archive unpacked
  // as the flasher leaves it, its esptool dated 2001 to show whether a run wrote it again, "stray" is that plus a file
  // the archive does not hold, and "linked" is that with its esptool a link to the same bytes outside the folder.
  // "interrupted" is a Ctrl-C to the run while it unpacks the archive into a temp folder to compare.
  type Plant = {
    folder?: "changed" | "unpacked" | "stray" | "linked"; archive?: "vendor" | "wrong"; mirror?: boolean;
    interrupted?: boolean;
  };
  const planted = new Date("2001-01-01T00:00:00Z");

  async function esptoolPath({ folder, archive, mirror = false, interrupted = false }: Plant) {
    const root = mkdtempSync(join(tmpdir(), "harness-flash-cache-"));
    const bin = join(root, "bin");
    const cache = join(root, "cache");
    const dir = join(cache, asset.replace(/\.tar\.gz$/, ""));
    for (const path of [bin, cache, join(root, "home")]) mkdirSync(path, { recursive: true });
    const tool = (name: string, body: string) => {
      writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
      chmodSync(join(bin, name), 0o755);
    };
    // A tarball laid out as the vendor's: one folder holding an executable esptool that names itself.
    const tarball = (name: string, says: string) => {
      const source = join(root, "src", name);
      mkdirSync(join(source, "esptool-macos-arm64"), { recursive: true });
      writeFileSync(join(source, "esptool-macos-arm64", "esptool"), `#!/bin/sh\necho ${says}\n`, { mode: 0o755 });
      const file = join(root, `${name}.tar.gz`);
      expect(spawnSync("tar", ["-czf", file, "-C", source, "esptool-macos-arm64"]).status).toBe(0);
      return file;
    };
    const vendor = tarball("vendor", "vendor");
    const vendorSha = createHash("sha256").update(readFileSync(vendor)).digest("hex");
    tool("uname", 'case "$1" in -s) echo Darwin ;; -m) echo arm64 ;; *) exit 1 ;; esac');
    tool("curl", `printf '%s\\n' "$*" >> '${root}/curl.log'\nexec '${realCurl}' "$@"`);
    tool("shasum", `'${realShasum}' "$@" | sed 's/^${vendorSha} /${pin} /'`);
    // The temp folder is the system's: a tar that unpacks anywhere but the cache names it, then presses Ctrl-C. The run
    // leads its own process group, as a terminal's foreground job does, so that reaches all of it and no more.
    const scratch = join(root, "scratch");
    if (interrupted) {
      tool("tar", `case "$4" in '${cache}/'*) ;; *) printf '%s' "$4" > '${scratch}'; kill -INT 0 ;; esac\nexec '${realTar}' "$@"`);
    }
    if (mirror) {
      mkdirSync(join(root, "mirror", "esptool", "5.3.1"), { recursive: true });
      writeFileSync(join(root, "mirror", "esptool", "5.3.1", asset), readFileSync(vendor));
    }
    if (archive) writeFileSync(join(cache, asset), archive === "vendor" ? readFileSync(vendor) : "not the vendor's archive\n");
    const wrongSha = createHash("sha256").update("not the vendor's archive\n").digest("hex");
    const binary = join(dir, "esptool-macos-arm64", "esptool");
    const stray = join(dir, "esptool-macos-arm64", "stray");
    if (folder === "changed") {
      mkdirSync(join(dir, "esptool-macos-arm64"), { recursive: true });
      writeFileSync(binary, "#!/bin/sh\necho planted\n", { mode: 0o755 });
    } else if (folder) {
      mkdirSync(dir, { recursive: true });
      expect(spawnSync("tar", ["-xzf", vendor, "-C", dir]).status).toBe(0);
      utimesSync(binary, planted, planted);
      if (folder === "stray") writeFileSync(stray, "not in the archive\n");
      if (folder === "linked") {
        renameSync(binary, join(root, "outside"));
        symlinkSync(join(root, "outside"), binary);
      }
    }
    try {
      // spawn, not spawnSync: only spawn offers `detached`, which puts the run in a process group of its own.
      const child = spawn("bash", [script, "--esptool-path"], {
        timeout: 30_000,
        detached: true,
        env: {
          PATH: `${bin}:/usr/bin:/bin`, HOME: join(root, "home"), HARNESS_FLASHER_CACHE: cache,
          FLASHER_BASE: `file://${root}/mirror`, ESPTOOL_RELEASE_BASE: `file://${root}/release`,
          NODE_ENV: process.env.NODE_ENV ?? "test",
        },
      });
      let stdout = "";
      let stderr = "";
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => { stdout += chunk; });
      child.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr += chunk; });
      const [status, signal] = await once(child, "close") as [number | null, NodeJS.Signals | null];
      const result = { status, signal, stdout, stderr };
      const printed = result.stdout.trim();
      let runs = "";
      if (printed) runs = spawnSync(printed, [], { encoding: "utf8" }).stdout.trim();
      let requests = "";
      try { requests = readFileSync(join(root, "curl.log"), "utf8"); } catch { /* no request at all */ }
      return {
        result, printed, runs, requests, wrongSha, dir,
        archiveKept: existsSync(join(cache, asset)), folderKept: existsSync(dir), strayKept: existsSync(stray),
        untouched: statSync(binary, { throwIfNoEntry: false })?.mtimeMs === planted.getTime(),
        linked: lstatSync(binary, { throwIfNoEntry: false })?.isSymbolicLink() ?? false,
        scratchLeft: existsSync(scratch) && existsSync(readFileSync(scratch, "utf8")),
      };
    } finally {
      if (existsSync(scratch) && readFileSync(scratch, "utf8")) rmSync(readFileSync(scratch, "utf8"), { recursive: true, force: true });
      rmSync(root, { recursive: true, force: true });
    }
  }

  it("runs no cached esptool that has no archive to check, and deletes its folder", async () => {
    const { result, printed, folderKept, dir } = await esptoolPath({ folder: "changed" });

    expect(printed, result.stderr).toBe("");
    expect(folderKept).toBe(false);
    expect(result.stderr).toContain(`cached esptool ${dir} has no archive to check — fetching again`);
    // Nothing else to be had offline: the run ends with the reason.
    expect(result.stderr).toContain("error: no esptool for this machine (esptool-v5.3.1-macos-arm64)");
    expect(result.status).toBe(1);
  });

  it("refuses a cached archive that is not the pinned one, naming both hashes, and deletes it and its folder", async () => {
    const { result, printed, wrongSha, archiveKept, folderKept } = await esptoolPath({ folder: "changed", archive: "wrong" });

    expect(printed, result.stderr).toBe("");
    expect(result.stderr).toContain(
      `sha256 mismatch for ${asset} in the cache (pinned ${pin.slice(0, 12)}, got ${wrongSha.slice(0, 12)}) — fetching again`,
    );
    expect(archiveKept).toBe(false);
    expect(folderKept).toBe(false);
    expect(result.status).toBe(1);
  });

  it("unpacks a cached archive that matches its pin afresh over a changed binary, and downloads nothing", async () => {
    const { result, printed, runs, requests, archiveKept } = await esptoolPath({ folder: "changed", archive: "vendor" });

    expect(result.status, result.stderr).toBe(0);
    expect(printed).toMatch(/\/esptool-v5\.3\.1-macos-arm64\/esptool-macos-arm64\/esptool$/);
    expect(runs).toBe("vendor");
    expect(requests).toBe("");
    expect(archiveKept).toBe(true);
  });

  // Another run may be running that esptool: a flash, or a Harness Pro script with the path --esptool-path printed. A
  // binary deleted or rewritten under it ends that run.
  it("leaves a cached folder that matches its checked archive as it is, and downloads nothing", async () => {
    const { result, printed, runs, requests, untouched } = await esptoolPath({ folder: "unpacked", archive: "vendor" });

    expect(result.status, result.stderr).toBe(0);
    expect(printed).toMatch(/\/esptool-v5\.3\.1-macos-arm64\/esptool-macos-arm64\/esptool$/);
    expect(runs).toBe("vendor");
    expect(requests).toBe("");
    expect(untouched).toBe(true);
  });

  it("unpacks a cached archive that matches its pin afresh over a folder holding a file it does not", async () => {
    const { result, runs, requests, strayKept, untouched } = await esptoolPath({ folder: "stray", archive: "vendor" });

    expect(result.status, result.stderr).toBe(0);
    expect(runs).toBe("vendor");
    expect(requests).toBe("");
    expect(strayKept).toBe(false);
    expect(untouched).toBe(false);
  });

  // A link is compared by the bytes it points at, but is no esptool the flasher will run: kept, it failed every source.
  it("unpacks a cached archive that matches its pin afresh over a folder holding a link, and downloads nothing", async () => {
    const { result, runs, requests, linked } = await esptoolPath({ folder: "linked", archive: "vendor" });

    expect(result.status, result.stderr).toBe(0);
    expect(runs).toBe("vendor");
    expect(requests).toBe("");
    expect(linked).toBe(false);
  });

  it("leaves nothing in the temp folder when a run is interrupted while it compares the cached folder", async () => {
    const { result, scratchLeft } = await esptoolPath({ folder: "unpacked", archive: "vendor", interrupted: true });

    expect(result.signal, result.stderr).toBe("SIGINT");
    expect(scratchLeft).toBe(false);
  });

  it("keeps a download that matches its pin in the cache, for the next run to check", async () => {
    const { result, runs, requests, archiveKept } = await esptoolPath({ mirror: true });

    expect(result.status, result.stderr).toBe(0);
    expect(runs).toBe("vendor");
    expect(requests).toContain(`/mirror/esptool/5.3.1/${asset}`);
    expect(archiveKept).toBe(true);
  });
});


// One unpack at a time, from a download checked under a name of its own (#5237). Offline, as above: --esptool-path on a
// fake Apple Silicon Mac with a temp cache, the vendor's archive on a file:// mirror, and shasum reporting the pin for
// it. A tar wrapper logs `start`/`end` around each real tar, and a sleep wrapper logs `wait` for each poll for the lock.
// The lock is a link beside the folder whose target names its holder, `<pid>:<token>`.
describe("/flash-circle.sh unpacks one run at a time, from a checked download", { timeout: 60_000 }, () => {
  const asset = "esptool-v5.3.1-macos-arm64.tar.gz";
  const pin = /esptool-v5\.3\.1-macos-arm64\.tar\.gz\)\s+echo ([0-9a-f]{64})/.exec(readFileSync(script, "utf8"))![1];
  const which = (tool: string) => spawnSync("bash", ["-c", `command -v ${tool}`], { encoding: "utf8" }).stdout.trim();
  const realCurl = which("curl");
  const realShasum = which("shasum");
  const realTar = which("tar");
  const realReadlink = which("readlink");
  const realRm = which("rm");
  const busy = "error: another flash is unpacking esptool — wait for it to finish, then run this again";
  const present = (path: string) => lstatSync(path, { throwIfNoEntry: false }) !== undefined;
  const target = (path: string) => (present(path) ? readlinkSync(path) : "");

  // Polls every 20 ms, for up to 20 s: the test waits on a file a run writes, never on a clock.
  async function until(done: () => boolean, what: string) {
    for (let waited = 0; !done(); waited += 20) {
      if (waited > 20_000) throw new Error(`timed out waiting for ${what}`);
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  type Paths = { root: string; log: string; lock: string };
  type Wrap = (paths: Paths) => string;

  // <tar> runs inside the tar wrapper before the real tar; <curl> and <sleep> replace those wrappers' bodies, and
  // <tools> adds wrappers of its own by name.
  function cache({ archive = false, mirror = false, tar, curl, sleep, tools = {} }: {
    archive?: boolean; mirror?: boolean; tar?: Wrap; curl?: Wrap; sleep?: Wrap; tools?: Record<string, Wrap>;
  } = {}) {
    const root = mkdtempSync(join(tmpdir(), "harness-flash-lock-"));
    const bin = join(root, "bin");
    const cacheDir = join(root, "cache");
    const dir = join(cacheDir, asset.replace(/\.tar\.gz$/, ""));
    const paths = { root, log: join(root, "log"), lock: `${dir}.lock` };
    for (const path of [bin, cacheDir, join(root, "home"), join(root, "src", "esptool-macos-arm64")]) {
      mkdirSync(path, { recursive: true });
    }
    writeFileSync(paths.log, "");
    const tool = (name: string, body: string) => {
      writeFileSync(join(bin, name), `#!/bin/sh\n${body}\n`);
      chmodSync(join(bin, name), 0o755);
    };
    writeFileSync(join(root, "src", "esptool-macos-arm64", "esptool"), "#!/bin/sh\necho vendor\n", { mode: 0o755 });
    const vendor = join(root, "vendor.tar.gz");
    expect(spawnSync("tar", ["-czf", vendor, "-C", join(root, "src"), "esptool-macos-arm64"]).status).toBe(0);
    const vendorSha = createHash("sha256").update(readFileSync(vendor)).digest("hex");
    tool("uname", 'case "$1" in -s) echo Darwin ;; -m) echo arm64 ;; *) exit 1 ;; esac');
    tool("shasum", `'${realShasum}' "$@" | sed 's/^${vendorSha} /${pin} /'`);
    tool("curl", curl ? curl(paths) : `exec '${realCurl}' "$@"`);
    tool("tar", [
      `printf 'start %s\\n' "$$" >> '${paths.log}'`, tar ? tar(paths) : "",
      `'${realTar}' "$@"; rc=$?`, `printf 'end %s\\n' "$$" >> '${paths.log}'`, "exit $rc",
    ].join("\n"));
    tool("sleep", sleep ? sleep(paths) : `printf 'wait %s\\n' "$*" >> '${paths.log}'\nexec /bin/sleep "$@"`);
    for (const [name, wrap] of Object.entries(tools)) tool(name, wrap(paths));
    if (mirror) {
      mkdirSync(join(root, "mirror", "esptool", "5.3.1"), { recursive: true });
      writeFileSync(join(root, "mirror", "esptool", "5.3.1", asset), readFileSync(vendor));
    }
    if (archive) writeFileSync(join(cacheDir, asset), readFileSync(vendor));

    // A run leads its own process group, as a terminal's foreground job does, so a signal to the group reaches all of
    // it. Each ends on its own timeout before the test's, with what it printed.
    function run(timeout = 30_000, args = ["--esptool-path"]) {
      const child = spawn("bash", [script, ...args], {
        timeout,
        detached: true,
        env: {
          PATH: `${bin}:/usr/bin:/bin`, HOME: join(root, "home"), HARNESS_FLASHER_CACHE: cacheDir,
          FLASHER_BASE: `file://${root}/mirror`, ESPTOOL_RELEASE_BASE: `file://${root}/release`,
          NODE_ENV: process.env.NODE_ENV ?? "test",
        },
      });
      let stdout = "";
      let stderr = "";
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => { stdout += chunk; });
      child.stderr.setEncoding("utf8").on("data", (chunk: string) => { stderr += chunk; });
      const done = (async () => {
        const [status, signal] = await once(child, "close") as [number | null, NodeJS.Signals | null];
        const printed = stdout.trim();
        // --esptool-path prints the esptool alone, and what it says is which archive it came from.
        const runs = printed && args.includes("--esptool-path") ? spawnSync(printed, [], { encoding: "utf8" }).stdout.trim() : "";
        return { status, signal, stdout, stderr, printed, runs };
      })();
      return { child, done };
    }
    const lines = () => readFileSync(paths.log, "utf8").split("\n").filter(Boolean);
    // Whether two tars ever ran at once.
    const overlapped = () => {
      let open = 0;
      for (const line of lines()) {
        open += line.startsWith("start ") ? 1 : line.startsWith("end ") ? -1 : 0;
        if (open > 1) return true;
      }
      return false;
    };
    const read = (name: string) => (existsSync(join(root, name)) ? readFileSync(join(root, name), "utf8").trim() : "");
    return {
      ...paths, cacheDir, dir, run, lines, overlapped, read,
      cleanup: () => rmSync(root, { recursive: true, force: true }),
    };
  }

  // A tar that holds its unpack until the other run is unpacking too (two at once) or polling for the lock (one at a
  // time), so the two overlap whenever nothing keeps them apart.
  const holdForTheOther: Wrap = ({ log }) =>
    `i=0; while [ "$(grep -c '^start' '${log}')" -lt 2 ] && ! grep -q '^wait' '${log}' && [ $i -lt 400 ]; do /bin/sleep 0.05; i=$((i + 1)); done`;

  it("leaves a download killed midway where no later run reads it as the cache", async () => {
    // The first download writes half the archive, then the whole run is killed, so no trap of its own runs.
    const fixture = cache({
      mirror: true,
      curl: ({ root }) => `if [ -f '${root}/killed' ]; then exec '${realCurl}' "$@"; fi
out=""; src=""
while [ $# -gt 0 ]; do case "$1" in -o) out="$2"; shift ;; file://*) src="\${1#file://}" ;; esac; shift; done
head -c "$(( $(wc -c < "$src") / 2 ))" "$src" > "$out"
: > '${root}/killed'
kill -KILL 0`,
    });
    try {
      const killed = await fixture.run().done;
      expect(killed.signal, killed.stderr).toBe("SIGKILL");
      const archiveLeft = present(join(fixture.cacheDir, asset));

      const next = await fixture.run().done;
      expect(next.stderr).not.toContain("sha256 mismatch");
      expect(next.status, next.stderr).toBe(0);
      expect(next.runs).toBe("vendor");
      // The killed run left no file at the cache's archive name.
      expect(archiveLeft).toBe(false);
    } finally {
      fixture.cleanup();
    }
  });

  it("unpacks in one run at a time when two start together on an empty cache, and both use the pinned esptool", async () => {
    const fixture = cache({ mirror: true, tar: holdForTheOther });
    try {
      const runs = await Promise.all([fixture.run().done, fixture.run().done]);
      expect(fixture.overlapped(), fixture.lines().join("\n")).toBe(false);
      // The tar holds the first run's unpack until the other unpacks too or polls: the other polled for the lock.
      expect(fixture.lines().filter((line) => line.startsWith("wait ")), fixture.lines().join("\n")).not.toEqual([]);
      for (const result of runs) {
        expect(result.status, result.stderr).toBe(0);
        expect(result.printed).toMatch(/\/esptool-v5\.3\.1-macos-arm64\/esptool-macos-arm64\/esptool$/);
        expect(result.runs).toBe("vendor");
      }
      expect(present(fixture.lock)).toBe(false);
    } finally {
      fixture.cleanup();
    }
  });

  // The bad timing is forced, not hoped for: a readlink wrapper holds each run until both have read the dead holder,
  // and an rm wrapper lets the first removal of the lock through and holds any later one until the lock names a live
  // run. A takeover that removes the lock on what it read a moment ago then removes the first taker's lock, and both
  // unpack at once. Each hold is bounded, and one that ran out is written to `unforced`.
  it("takes over a dead run's lock in one waiter at a time, and leaves no lock behind", async () => {
    // A process that has ended, and been reaped.
    const dead = spawnSync(process.execPath, ["-e", ""]).pid;
    const holder = `${dead}:planted`;
    const hold = (root: string, until: string, what: string) =>
      `i=0; until ${until}; do [ $i -lt 400 ] || { echo ${what} >> '${root}/unforced'; break; }; /bin/sleep 0.05; i=$((i + 1)); done`;
    const fixture = cache({
      archive: true,
      tar: holdForTheOther,
      tools: {
        readlink: ({ root, lock }) => `out="$('${realReadlink}' "$@")"; rc=$?
if [ "$*" = '${lock}' ] && [ "$out" = '${holder}' ]; then
  echo read >> '${root}/dead-read'
  ${hold(root, `[ "$(grep -c . '${root}/dead-read')" -ge 2 ]`, "readlink")}
fi
[ $rc -ne 0 ] || printf '%s\\n' "$out"
exit $rc`,
        rm: ({ root, lock }) => `hit=""; for arg in "$@"; do [ "$arg" != '${lock}' ] || hit=1; done
if [ -n "$hit" ] && ! mkdir '${root}/first-rm' 2>/dev/null; then
  ${hold(root, `t="$('${realReadlink}' '${lock}' 2>/dev/null)" && kill -0 "\${t%%:*}" 2>/dev/null`, "rm")}
fi
exec '${realRm}' "$@"`,
      },
    });
    symlinkSync(holder, fixture.lock);
    try {
      const runs = await Promise.all([fixture.run().done, fixture.run().done]);
      expect(fixture.read("dead-read").split("\n").length).toBeGreaterThanOrEqual(2);
      expect(fixture.read("unforced")).toBe("");
      expect(present(fixture.lock), target(fixture.lock)).toBe(false);
      expect(present(`${fixture.lock}.break`)).toBe(false);
      expect(fixture.overlapped(), fixture.lines().join("\n")).toBe(false);
      for (const result of runs) {
        expect(result.status, result.stderr).toBe(0);
        expect(result.runs).toBe("vendor");
      }
    } finally {
      fixture.cleanup();
    }
  });

  it.each(["SIGINT", "SIGTERM"] as const)("lets go of its own lock when %s ends it while it unpacks", async (signal) => {
    const fixture = cache({
      archive: true,
      tar: ({ root, lock }) =>
        `readlink '${lock}' > '${root}/held'; : > '${root}/inside'\ni=0; while [ $i -lt 400 ]; do /bin/sleep 0.05; i=$((i + 1)); done`,
    });
    try {
      const { child, done } = fixture.run();
      await until(() => existsSync(join(fixture.root, "inside")), "the unpack to start");
      process.kill(-child.pid!, signal);
      const result = await done;
      expect(result.signal, result.stderr).toBe(signal);
      // It held the lock while it unpacked, and let it go on the way out.
      expect(fixture.read("held")).toMatch(/^\d+:\S+$/);
      expect(present(fixture.lock), target(fixture.lock)).toBe(false);
    } finally {
      fixture.cleanup();
    }
  });

  it("leaves a lock that names another run as it is when it ends", async () => {
    const fixture = cache({
      archive: true,
      tar: ({ root, lock }) => `readlink '${lock}' > '${root}/held'; rm -f '${lock}'; ln -s other:run '${lock}'`,
    });
    try {
      const result = await fixture.run().done;
      expect(result.status, result.stderr).toBe(0);
      expect(fixture.read("held")).toMatch(/^\d+:\S+$/);
      expect(target(fixture.lock)).toBe("other:run");
    } finally {
      fixture.cleanup();
    }
  });

  // The wait is counted in polls of 0.2 s, so a sleep that returns at once and logs each poll shows the bound in full.
  // 600 polls take about 10 s on a Mac, each starting three programs: the run gets 80 s.
  it("waits about 120 s for a lock a running process holds, then stops with what to do", { timeout: 90_000 }, async () => {
    const fixture = cache({ archive: true, sleep: ({ root }) => `printf '%s\\n' "$1" >> '${root}/slept'` });
    symlinkSync(`${process.pid}:alive`, fixture.lock);
    try {
      const result = await fixture.run(80_000).done;
      // A pid reused by another program keeps the lock held for ever: the message names the lock to delete.
      expect(result.stderr).toContain(`${busy} (none running? delete ${fixture.lock})`);
      expect(result.status).toBe(1);
      expect(result.printed).toBe("");
      const slept = fixture.read("slept").split("\n").filter(Boolean).map(Number).reduce((sum, each) => sum + each, 0);
      expect(slept).toBeGreaterThanOrEqual(119.8);
      expect(slept).toBeLessThanOrEqual(120.2);
      // Nothing is tried without the lock: no unpack, no download, and no other error.
      expect(fixture.lines()).toEqual([]);
      expect(result.stderr).not.toContain("installing esptool");
      expect(target(fixture.lock)).toBe(`${process.pid}:alive`);
    } finally {
      fixture.cleanup();
    }
  });

  // One Ctrl-C ends the run: the wait for the lock is not read as a miss that sends it on to the next source. A flash
  // traps INT to end esptool and goes on after it, so the run is a flash (--detect-only, no board). The fake sleep holds
  // the first poll, so the Ctrl-C lands while the run waits.
  it("stops a flash at one Ctrl-C while it waits for a held lock, and tries no download", async () => {
    const fixture = cache({
      archive: true,
      curl: ({ root }) => `printf '%s\\n' "$*" >> '${root}/requests'\nexec '${realCurl}' "$@"`,
      sleep: ({ root }) =>
        `[ ! -f '${root}/waiting' ] || exit 0\n: > '${root}/waiting'\ni=0; while [ $i -lt 400 ]; do /bin/sleep 0.05; i=$((i + 1)); done`,
    });
    symlinkSync(`${process.pid}:alive`, fixture.lock);
    try {
      const { child, done } = fixture.run(30_000, ["--detect-only", "--port", "/dev/null"]);
      await until(() => existsSync(join(fixture.root, "waiting")), "the wait for the lock");
      process.kill(-child.pid!, "SIGINT");
      const result = await done;
      expect(result.stdout + result.stderr).not.toContain("installing esptool");
      expect(fixture.read("requests")).toBe("");
      expect(result.signal === "SIGINT" || result.status === 130, `${result.status} ${result.signal}\n${result.stderr}`).toBe(true);
      expect(target(fixture.lock)).toBe(`${process.pid}:alive`);
    } finally {
      fixture.cleanup();
    }
  });

  // A cache folder the run cannot write, holding a complete cache: no lock can be made there, and no other flash holds
  // one. The run stops at once with ln's own error, never a 120 s wait for a flash that is not there.
  it("stops at once with the error when it cannot make the lock, and says nothing of another flash", { timeout: 90_000 }, async () => {
    const fixture = cache({ archive: true, sleep: ({ root }) => `printf '%s\\n' "$1" >> '${root}/slept'` });
    try {
      const first = await fixture.run().done;
      expect(first.status, first.stderr).toBe(0);
      chmodSync(fixture.cacheDir, 0o555);
      const result = await fixture.run(80_000).done;
      expect(fixture.read("slept")).toBe("");
      expect(result.stderr).not.toContain("another flash");
      const lnError = (line: string) => line.startsWith("ln: ") && line.includes(fixture.lock) && line.includes("Permission denied");
      expect(result.stderr.split("\n").some(lnError), result.stderr).toBe(true);
      expect(result.status).toBe(1);
      expect(result.printed).toBe("");
    } finally {
      chmodSync(fixture.cacheDir, 0o755);
      fixture.cleanup();
    }
  });

  // The desktop app or a script may end the run's own process alone: the locked work goes on in its subshell, and the
  // path it prints then has no reader. It lets go of the lock before it prints.
  it.each(["SIGHUP", "SIGTERM", "SIGKILL"] as const)("lets go of its lock when %s ends only the run's own process while it unpacks", async (signal) => {
    const fixture = cache({
      archive: true,
      tar: ({ root }) => `: > '${root}/inside'\ni=0; while [ ! -f '${root}/go' ] && [ $i -lt 400 ]; do /bin/sleep 0.05; i=$((i + 1)); done`,
    });
    try {
      const { child, done } = fixture.run();
      const exited = once(child, "exit");
      await until(() => existsSync(join(fixture.root, "inside")), "the unpack to start");
      expect(target(fixture.lock)).toMatch(/^\d+:\S+$/);
      process.kill(child.pid!, signal);
      const [, ended] = await exited as [number | null, NodeJS.Signals | null];
      expect(ended).toBe(signal);
      writeFileSync(join(fixture.root, "go"), "");
      await done;
      expect(present(fixture.lock), target(fixture.lock)).toBe(false);
    } finally {
      fixture.cleanup();
    }
  });

  // A run killed with -9 mid-download leaves its .part file: a day on, no download is still writing it.
  it("deletes a download a run left over a day ago, and keeps a fresh one another run may be writing", async () => {
    const fixture = cache({ archive: true });
    const old = join(fixture.cacheDir, `${asset}.part.Old123`);
    const fresh = join(fixture.cacheDir, `${asset}.part.New123`);
    const other = join(fixture.cacheDir, "other.tar.gz.part.Old123");
    const twoDaysAgo = new Date(Date.now() - 2 * 24 * 3600 * 1000);
    for (const file of [old, fresh, other]) writeFileSync(file, "part of a download\n");
    utimesSync(old, twoDaysAgo, twoDaysAgo);
    utimesSync(other, twoDaysAgo, twoDaysAgo);
    try {
      const result = await fixture.run().done;
      expect(result.status, result.stderr).toBe(0);
      expect(result.runs).toBe("vendor");
      expect(existsSync(old)).toBe(false);
      expect(existsSync(fresh)).toBe(true);
      expect(existsSync(other)).toBe(true);
    } finally {
      fixture.cleanup();
    }
  });
});
