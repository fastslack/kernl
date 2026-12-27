/**
 * The launchers the packages install, run for real against a stand-in kernel.
 *
 * What matters is which folders they pick: an install made as "Kernl" has its
 * database and its .env under the old name, and a launcher that looked only at
 * the new one would start it empty.
 */
import { afterEach, describe, expect, it } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  chmodSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const PACKAGING = resolve(import.meta.dir, "../../../packaging");

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

interface Launcher {
  name: string;
  /** Parents of the data and config folders, under the home. */
  data: (home: string, brand: "new" | "old") => string;
  config: (home: string, brand: "new" | "old") => string;
  /** Writes the launcher into `dir` and returns its path. */
  install: (dir: string) => string;
}

const linuxData = (home: string, b: "new" | "old") => join(home, ".local/share", b === "new" ? "lifekernl" : "kernl");
const linuxConfig = (home: string, b: "new" | "old") => join(home, ".config", b === "new" ? "lifekernl" : "kernl");
const macHome = (home: string, b: "new" | "old") => join(home, "Library/Application Support", b === "new" ? "LifeKernl" : "Kernl");

/** A kernel that prints where it runs and what it was told. */
function payload(dir: string, files: { bun: string; js: string; pkg: string }): void {
  mkdirSync(dirname(join(dir, files.bun)), { recursive: true });
  writeFileSync(join(dir, files.bun), '#!/bin/sh\necho "cwd=$(pwd -P)"; echo "from_env=${FROM_ENV:-}"; echo "args=$*"\n');
  chmodSync(join(dir, files.bun), 0o755);
  writeFileSync(join(dir, files.js), "");
  writeFileSync(join(dir, files.pkg), '{\n  "name": "lifekernl",\n  "version": "9.8.7"\n}\n');
}

const LAUNCHERS: Launcher[] = [
  {
    name: "deb/rpm",
    data: linuxData,
    config: linuxConfig,
    install(dir) {
      const app = join(dir, "opt");
      payload(app, { bun: "bin/bun", js: "bin/mcp-server.js", pkg: "package.json" });
      const script = join(dir, "lifekernl");
      writeFileSync(script, readFileSync(join(PACKAGING, "rpm/files/lifekernl.sh"), "utf8").replace('APP_DIR="/opt/kernl"', `APP_DIR="${app}"`));
      return script;
    },
  },
  {
    name: "Linux tarball",
    data: linuxData,
    config: linuxConfig,
    install(dir) {
      const app = join(dir, "kernl-9.8.7");
      payload(app, { bun: "bin/bun", js: "bin/mcp-server.js", pkg: "package.json" });
      cpSync(join(PACKAGING, "linux/lifekernl-portable.sh"), join(app, "lifekernl"));
      symlinkSync("lifekernl", join(app, "kernl"));
      return join(app, "lifekernl");
    },
  },
  {
    name: "macOS app",
    data: macHome,
    config: (home, b) => join(macHome(home, b), "config"),
    install(dir) {
      const contents = join(dir, "LifeKernl.app/Contents");
      payload(join(contents, "Resources"), { bun: "bun", js: "mcp-server.js", pkg: "package.json" });
      const wrapper = readFileSync(join(PACKAGING, "macos/build-app.sh"), "utf8").match(/<<'WRAPPER'\n([\s\S]*?)\nWRAPPER\n/)![1]!;
      mkdirSync(join(contents, "MacOS"), { recursive: true });
      writeFileSync(join(contents, "MacOS/kernl"), wrapper);
      symlinkSync("kernl", join(contents, "MacOS/lifekernl"));
      return join(contents, "MacOS/lifekernl");
    },
  },
];

function setup(l: Launcher) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "launcher-")));
  dirs.push(dir);
  const home = join(dir, "home");
  const bin = join(dir, "bin");
  mkdirSync(home);
  mkdirSync(bin);
  // Nothing here may open a browser, reach a kernel or see one that is running.
  for (const [tool, body] of [["open", 'echo "$@" >> "$HOME/opened"'], ["curl", "exit 0"], ["sleep", "exit 0"], ["pgrep", 'cat "$HOME/running" 2>/dev/null']] as const) {
    writeFileSync(join(bin, tool), `#!/bin/sh\n${body}\n`);
    chmodSync(join(bin, tool), 0o755);
  }
  const script = l.install(dir);
  chmodSync(script, 0o755);
  const run = (args: string[] = [], env: Record<string, string> = {}, path = script) => {
    const r = spawnSync(path, args, { env: { HOME: home, PATH: `${bin}:/usr/bin:/bin`, ...env }, encoding: "utf8" });
    const field = (k: string) => r.stdout.match(new RegExp(`^${k}=(.*)$`, "m"))?.[1];
    return { status: r.status, stdout: r.stdout, stderr: r.stderr, cwd: field("cwd"), fromEnv: field("from_env") };
  };
  const seed = (brand: "new" | "old") => {
    mkdirSync(join(l.data(home, brand), "data"), { recursive: true });
    mkdirSync(l.config(home, brand), { recursive: true });
    writeFileSync(join(l.data(home, brand), "data/kernel.db"), `db-${brand}`);
    writeFileSync(join(l.data(home, brand), "data/.kernel-auth-token"), `token-${brand}`);
    writeFileSync(join(l.config(home, brand), ".env"), `FROM_ENV=${brand}\n`);
  };
  return { home, dir, script, run, seed };
}

for (const l of LAUNCHERS) {
  describe(`${l.name} launcher`, () => {
    it("starts a new install in the new folders, reachable by the old name", () => {
      const { home, run } = setup(l);
      const r = run();
      expect(r.status).toBe(0);
      expect(r.cwd).toBe(l.data(home, "new"));
      expect(lstatSync(l.data(home, "old")).isSymbolicLink()).toBe(true);
      expect(realpathSync(l.data(home, "old"))).toBe(l.data(home, "new"));
      // and the second start is the same
      expect(run().cwd).toBe(l.data(home, "new"));
    });

    it("keeps an install from before the rename where it is", () => {
      const { home, run, seed } = setup(l);
      seed("old");
      const r = run();
      expect([r.cwd, r.fromEnv]).toEqual([l.data(home, "old"), "old"]);
      expect(existsSync(l.data(home, "new"))).toBe(false);
      expect(readFileSync(join(l.data(home, "old"), "data/kernel.db"), "utf8")).toBe("db-old");
      expect(readFileSync(join(l.config(home, "old"), ".env"), "utf8")).toBe("FROM_ENV=old\n");
      expect(run(["token"]).stdout.trim()).toBe("token-old");
    });

    it("does not let an empty new folder hide the old database", () => {
      const { home, run, seed } = setup(l);
      seed("old");
      mkdirSync(l.data(home, "new"), { recursive: true });
      expect(run().cwd).toBe(l.data(home, "old"));
    });

    it("uses the new folder when both have a database", () => {
      const { home, run, seed } = setup(l);
      seed("old");
      seed("new");
      const r = run();
      expect([r.cwd, r.fromEnv]).toEqual([l.data(home, "new"), "new"]);
      expect(readFileSync(join(l.data(home, "old"), "data/kernel.db"), "utf8")).toBe("db-old");
    });

    it("obeys KERNEL_DATA_DIR", () => {
      const { dir, run } = setup(l);
      expect(run([], { KERNEL_DATA_DIR: join(dir, "elsewhere") }).cwd).toBe(join(dir, "elsewhere"));
    });

    it("prints its version without starting a kernel or creating anything", () => {
      const { home, run } = setup(l);
      const r = run(["--version"]);
      expect([r.status, r.stdout]).toEqual([0, "9.8.7\n"]);
      expect(existsSync(l.data(home, "new"))).toBe(false);
    });

    it("says nothing about names when no one is at a terminal", () => {
      const { run, script, seed } = setup(l);
      seed("old");
      const old = join(dirname(script), "kernl");
      if (!existsSync(old)) return; // the packages ship /usr/bin/kernl apart
      const r = run(["token"], {}, old);
      expect([r.stdout, r.stderr]).toEqual(["token-old", ""]);
    });
  });
}

describe("the macOS app next to its former self", () => {
  const mac = LAUNCHERS[2]!;

  it("does not start a second kernel while Kernl.app is running", () => {
    const { home, run, seed } = setup(mac);
    seed("old");
    writeFileSync(join(home, "running"), "4321 /Applications/Kernl.app/Contents/Resources/bun /Applications/Kernl.app/Contents/Resources/mcp-server.js\n");
    const r = run();
    expect(r.status).toBe(0);
    expect(r.cwd).toBeUndefined();
    expect(r.stderr).toContain("4321");
    expect(readFileSync(join(home, "opened"), "utf8")).toContain("http://localhost:3086");
  });

  it("is not stopped by itself, nor by another app", () => {
    const { home, dir, run } = setup(mac);
    writeFileSync(join(home, "running"), [
      `77 ${dir}/LifeKernl.app/Contents/Resources/bun ${dir}/LifeKernl.app/Contents/Resources/mcp-server.js`,
      "78 node /Applications/Other.app/Contents/Resources/mcp-server.js",
    ].join("\n"));
    expect(run().cwd).toBe(macHome(home, "new"));
  });
});

describe("names the updater of 0.6.1 and earlier depends on", () => {
  const read = (p: string) => readFileSync(join(PACKAGING, p), "utf8");

  it("the package is still called kernl, and so are the artefacts", () => {
    expect(read("deb/control.template")).toMatch(/^Package: kernl$/m);
    expect(read("rpm/kernl.spec")).toMatch(/^%global +appname +kernl$/m);
    expect(read("stage-payload.sh")).toMatch(/^NAME="kernl"$/m);
    expect(read("macos/build-app.sh")).toMatch(/^APP_NAME="Kernl"$/m);
  });

  it("both packages install the command, its old name and both units", () => {
    for (const p of ["deb/build-deb.sh", "rpm/kernl.spec"]) {
      const s = read(p);
      for (const part of ["lifekernl.sh", "kernl-alias.sh", "lifekernl.service", "ln -s lifekernl.service"]) expect(s).toContain(part);
    }
  });

  it("the config files dpkg guards are the ones 0.6.1 installed, so an unattended upgrade asks nothing", () => {
    const sha = (f: string) => new Bun.CryptoHasher("sha256").update(readFileSync(join(PACKAGING, "rpm/files", f))).digest("hex");
    expect(sha("env.etc.example")).toBe("28920ebcaa21f74413a8ea95391daf614864f86aa0671a87b25cb8c651345f6e");
    expect(sha("kernl-update.sudoers")).toBe("d9504bb10ebc1519b828353872028830c4d0429f2ae0aaf78b015cd5a0946344");
    expect(readFileSync(join(PACKAGING, "deb/build-deb.sh"), "utf8")).toContain("env.etc.example");
    expect(readFileSync(join(PACKAGING, "rpm/build-rpm.sh"), "utf8")).toContain("env.etc.example");
  });

  it("a new user's copy of that template carries the new name, and nothing else changes", () => {
    const launcher = readFileSync(join(PACKAGING, "rpm/files/lifekernl.sh"), "utf8");
    const exprs = [...launcher.matchAll(/-e '([^']+)'/g)].flatMap((m) => ["-e", m[1]!]);
    const out = spawnSync("sed", [...exprs, join(PACKAGING, "rpm/files/env.etc.example")], { encoding: "utf8" }).stdout;
    expect(out).toBe(readFileSync(join(PACKAGING, "rpm/files/env.example"), "utf8"));
  });

  it("the MSI upgrades the one already installed", () => {
    const wxs = read("windows/product.wxs");
    expect(wxs).toContain('UpgradeCode="A8C5F2E1-7B9D-4F8A-B0E6-3D4F5A6B7C8D"');
    expect(wxs).toContain('Key="Software\\Matware\\Kernl"');
    expect(wxs).toContain('<Directory Id="INSTALLDIR" Name="Kernl" />');
  });
});
