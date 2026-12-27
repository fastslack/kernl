/**
 * Which artefact this machine needs, and whether it may update itself at all.
 *
 * Two rules shape this, and both were learned the hard way:
 *
 *   · NEVER fight the package manager. Replacing files under /opt that dpkg or
 *     rpm believes it owns produces a machine where the next `apt upgrade`
 *     undoes the update — worse than not updating.
 *   · NEVER fight the installer either. An MSI owns its registry entry and its
 *     uninstaller; swapping its directory leaves Add/Remove Programs
 *     advertising a version that is not on disk.
 *
 * The asset names live in `update-asset-manifest.test.ts`, checked against the
 * names a real release published — because this file used to assert the
 * hand-built name and pass while that name matched nothing on the release.
 */
import { describe, it, expect } from "bun:test";
import {
  DOCKER_UPDATE_HINT,
  assetSpecFor,
  packageAssetSpec,
  dockerUpdateHint,
  installKind,
  installRootFrom,
  isSwappable,
  relaunchCommandFor,
  stagingParentFor,
  usesInstaller,
} from "../src/core/update/platform.js";

describe("assetSpecFor", () => {
  it("takes the macOS tarball per architecture", () => {
    expect(assetSpecFor("1.2.0", "macos-app", "arm64")?.expected)
      .toBe("Kernl-1.2.0-arm64-macos.tar.gz");
    expect(assetSpecFor("1.2.0", "macos-app", "x64")?.expected)
      .toBe("Kernl-1.2.0-x64-macos.tar.gz");
  });

  it("takes the zip for an unzipped Windows copy and the MSI for an installed one", () => {
    // Not interchangeable: the zip is a directory to swap, the MSI is an
    // upgrade the operating system performs.
    expect(assetSpecFor("1.2.0", "windows-dir", "x64")?.expected)
      .toBe("kernl-1.2.0-windows-x64-portable.zip");
    expect(assetSpecFor("1.2.0", "windows-msi", "x64")?.expected)
      .toBe("kernl-1.2.0-windows-x64-setup.msi");
  });

  it("takes a portable Linux tarball", () => {
    expect(assetSpecFor("1.2.0", "linux-portable", "x64")?.expected)
      .toBe("Kernl-1.2.0-x64-linux.tar.gz");
  });

  it("matches the published name whatever its capitalisation", () => {
    // The release publishes macOS artefacts as `Kernl-*` and linux/windows
    // ones as `kernl-*`, both deliberately. Matching is what keeps this code
    // from having to care which is which.
    const zip = assetSpecFor("0.3.0", "windows-dir", "x64")!;
    expect(zip.pattern.test("kernl-0.3.0-windows-x64-portable.zip")).toBe(true);
    expect(zip.pattern.test("Kernl-0.3.0-windows-x64-portable.zip")).toBe(true);
  });

  it("does not match a neighbouring asset", () => {
    const zip = assetSpecFor("0.3.0", "windows-dir", "x64")!;
    expect(zip.pattern.test("kernl-0.3.0-windows-x64-setup.msi")).toBe(false);
    const msi = assetSpecFor("0.3.0", "windows-msi", "x64")!;
    expect(msi.pattern.test("kernl-0.3.0-windows-x64-portable.zip")).toBe(false);
    // The names the 0.5.2 updater looks for are never taken (see release.yml).
    expect(zip.pattern.test("kernl-0.3.0-windows-x64.zip")).toBe(false);
    expect(msi.pattern.test("kernl-0.3.0-windows-x64.msi")).toBe(false);
    // A different version is a different asset, and the version is regex-escaped
    // so the dots cannot match anything else.
    expect(zip.pattern.test("kernl-0e3e0-windows-x64-portable.zip")).toBe(false);
  });

  it("has nothing to offer a package install or an unrecognised one", () => {
    expect(assetSpecFor("1.2.0", "linux-package", "x64")).toBeNull();
    expect(assetSpecFor("1.2.0", "unknown", "x64")).toBeNull();
  });
});

describe("installKind", () => {
  it("recognises a macOS .app by its layout", () => {
    expect(installKind("/Applications/Kernl.app/Contents/Resources", "darwin")).toBe("macos-app");
  });

  it("does not call a plain directory an .app", () => {
    // Dev runs, Docker and anything unpacked by hand: there is no bundle to
    // replace, so the caller must refuse rather than guess at a path.
    expect(installKind("/Users/me/src/kernl/services/kernel/src/core/update", "darwin")).toBe("unknown");
  });

  it("knows a Linux package install owns its files", () => {
    expect(installKind("/opt/kernl/bin", "linux")).toBe("linux-package");
    expect(installKind("/opt/kernl/lib/core/update", "linux")).toBe("linux-package");
  });

  it("treats a packaged Linux copy outside /opt as portable", () => {
    // A tarball unpacked into a home directory has no package manager behind
    // it, so swapping it is nobody else's business.
    expect(installKind("/home/me/kernl/bin", "linux")).toBe("linux-portable");
    expect(installKind("/srv/apps/kernl/bin", "linux")).toBe("linux-portable");
  });

  it("refuses to call a source checkout or a container swappable", () => {
    expect(installKind("/home/me/src/kernl/services/kernel/src/core/update", "linux")).toBe("unknown");
    expect(installKind("/app/dist", "linux")).toBe("unknown");
    expect(installKind("/srv/apps/kernl", "linux")).toBe("unknown");
  });

  it("does not mistake a path that merely mentions opt", () => {
    expect(installKind("/home/me/opt/kernl/bin", "linux")).toBe("linux-portable");
    expect(installKind("/opt/kernl-dev/bin", "linux")).toBe("linux-portable");
  });

  it("recognises the FLAT Windows layout, which has no bin/ at all", () => {
    // The regression this whole file exists for. build-zip.sh and build-msi.sh
    // copy bin/mcp-server.js to the package ROOT, so a Windows install runs
    // from `C:\Program Files\Kernl` — last segment "Kernl". Requiring `bin/`
    // called every Windows install "unknown" and the updater refused before it
    // downloaded anything, on the one platform with no package manager behind
    // it. The marker comes from the caller, which stats the directory.
    expect(installKind("C:\\Program Files\\Kernl", "win32", { packaged: true }))
      .toBe("windows-msi");
    expect(installKind("C:\\Users\\me\\Desktop\\kernl-0.3.0-windows-x64", "win32", { packaged: true }))
      .toBe("windows-dir");
  });

  it("tells an installed Windows copy from an unzipped one", () => {
    // Under Program Files an installer put it there, and msiexec — not a
    // directory move this process has no permission to make — is what upgrades
    // it.
    expect(installKind("C:\\Program Files\\Kernl\\bin", "win32")).toBe("windows-msi");
    expect(installKind("C:\\Program Files (x86)\\Kernl", "win32", { packaged: true }))
      .toBe("windows-msi");
    expect(installKind("D:\\PortableApps\\Kernl\\bin", "win32")).toBe("windows-dir");
  });

  it("still refuses a Windows source checkout", () => {
    // No marker and no bin/: nothing here is a packaged tree, and replacing a
    // developer's working copy with a release archive is the worst possible
    // reading of "update".
    expect(installKind("C:\\Users\\me\\src\\kernl\\services\\kernel\\src", "win32")).toBe("unknown");
    expect(installKind("C:\\Program Files\\Kernl", "win32")).toBe("unknown");
  });

  it("believes the installer's own mark over the path it sits in", () => {
    // INSTALLDIR is user-overridable (WIXUI_INSTALLDIR), so an MSI install can
    // live anywhere.
    expect(installKind("D:\\Apps\\Kernl", "win32", { packaged: true, installerRegistered: true }))
      .toBe("windows-msi");
    expect(installKind("D:\\Apps\\Kernl", "win32", {
      packaged: true, installerRegistered: true, msiInstallDir: "D:\\Apps\\Kernl\\",
    })).toBe("windows-msi");
  });

  it("never swaps a copy under Program Files, whatever this account's registry says", () => {
    // The old mark lived under the installing user's HKCU. Every other account
    // read "no mark", was sent down the swap path, and `move` on Program Files
    // failed after the kernel had already exited.
    expect(installKind("C:\\Program Files\\Kernl", "win32", { packaged: true, installerRegistered: false }))
      .toBe("windows-msi");
  });

  it("tells a portable copy from the MSI's folder when the machine-wide mark names it", () => {
    const msi = { packaged: true, installerRegistered: true, msiInstallDir: "C:\\Program Files\\Kernl\\" };
    expect(installKind("D:\\Portable\\Kernl", "win32", msi)).toBe("windows-dir");
    expect(installKind("c:\\program files\\kernl", "win32", msi)).toBe("windows-msi");
  });

  it("calls a container a container on every platform", () => {
    expect(installKind("/app/dist", "linux", { container: true })).toBe("docker");
    expect(installKind("/opt/kernl/bin", "linux", { container: true })).toBe("docker");
  });

  it("falls back to the path only when the mark could not be read", () => {
    // `reg` missing or blocked. Wrong in the safe direction: msiexec refuses
    // cleanly when there is no product, whereas a swap under Program Files
    // fails on permissions after the app has already exited.
    expect(installKind("C:\\Program Files\\Kernl", "win32", { packaged: true }))
      .toBe("windows-msi");
    expect(installKind("D:\\Apps\\Kernl", "win32", { packaged: true })).toBe("windows-dir");
  });

  it("says unknown for a platform with no story", () => {
    expect(installKind("/somewhere", "freebsd")).toBe("unknown");
  });
});

describe("stagingParentFor", () => {
  it("stages beside the install, so the swap stays on one volume", () => {
    // `move` cannot move a DIRECTORY across volumes on Windows, and the system
    // temp dir is on C: while a portable copy is as likely to be on D: or a
    // USB stick. Staged there, the helper waits for the kernel to exit and
    // then fails at the only step that matters.
    expect(stagingParentFor("D:\\PortableApps\\Kernl", "windows-dir")).toBe("D:\\PortableApps");
    expect(stagingParentFor("/home/me/kernl", "linux-portable")).toBe("/home/me");
    expect(stagingParentFor("/Applications/Kernl.app", "macos-app")).toBe("/Applications");
  });

  it("has no opinion when nothing is being swapped", () => {
    // An installer just reads a file, so any readable location will do.
    expect(stagingParentFor("C:\\Program Files\\Kernl", "windows-msi")).toBeNull();
    expect(stagingParentFor("/opt/kernl", "linux-package")).toBeNull();
  });

  it("refuses a path with no parent to speak of", () => {
    expect(stagingParentFor("/kernl", "linux-portable")).toBeNull();
  });
});

describe("installRootFrom", () => {
  it("is the directory above bin/", () => {
    // packaging/stage-payload.sh puts the bundled server in `bin/` with the
    // rest of the tree — dashboard/, assets/ — beside it.
    expect(installRootFrom("/home/me/kernl/bin", "linux-portable")).toBe("/home/me/kernl");
  });

  it("is the module directory itself when the layout is flat", () => {
    expect(installRootFrom("C:\\Program Files\\Kernl", "windows-msi"))
      .toBe("C:\\Program Files\\Kernl");
    expect(installRootFrom("D:\\PortableApps\\Kernl", "windows-dir"))
      .toBe("D:\\PortableApps\\Kernl");
  });

  it("keeps the drive letter on Windows", () => {
    expect(installRootFrom("C:\\Program Files\\Kernl\\bin", "windows-dir"))
      .toBe("C:\\Program Files\\Kernl");
  });

  it("refuses rather than guessing when the layout is not one we know", () => {
    // Linux packaged trees always have bin/; a flat path there is something
    // else entirely, and guessing would aim a swap at a stranger's directory.
    expect(installRootFrom("/home/me/kernl/src/core", "linux-portable")).toBeNull();
    expect(installRootFrom("/bin", "linux-portable")).toBeNull();
    // macOS resolves its own bundle; this function has no business guessing it.
    expect(installRootFrom("/Applications/Kernl.app/Contents/Resources", "macos-app")).toBeNull();
  });
});

describe("who may do what", () => {
  it("swaps a directory only where nothing else owns it", () => {
    expect(isSwappable("macos-app")).toBe(true);
    expect(isSwappable("windows-dir")).toBe(true);
    expect(isSwappable("linux-portable")).toBe(true);
    expect(isSwappable("windows-msi")).toBe(false);
    expect(isSwappable("linux-package")).toBe(false);
    expect(isSwappable("unknown")).toBe(false);
  });

  it("hands an MSI install back to the installer", () => {
    expect(usesInstaller("windows-msi")).toBe(true);
    expect(usesInstaller("windows-dir")).toBe(false);
    expect(usesInstaller("linux-package")).toBe(false);
  });
});

describe("relaunchCommandFor", () => {
  it("relaunches something executable, not the directory", () => {
    // This was the install ROOT everywhere. Right for `open` on a bundle; on
    // Windows it ran `start "" "C:\Program Files\Kernl"`, which opens
    // Explorer, and on Linux it tried to execute a folder.
    expect(relaunchCommandFor("/Applications/Kernl.app", "macos-app"))
      .toEqual(["open", "/Applications/Kernl.app"]);
    expect(relaunchCommandFor("C:\\Program Files\\Kernl", "windows-dir"))
      .toEqual(["C:\\Program Files\\Kernl\\start.bat"]);
    expect(relaunchCommandFor("C:\\Program Files\\Kernl", "windows-msi"))
      .toEqual(["C:\\Program Files\\Kernl\\start.bat"]);
  });

  it("runs the bundled runtime against the bundled kernel on Linux", () => {
    // A tarball without a launcher of its own: packaging/rpm/files/lifekernl.sh
    // hardcodes /opt/kernl and only ever reaches the packages.
    expect(relaunchCommandFor("/home/me/kernl", "linux-portable"))
      .toEqual(["/home/me/kernl/bin/bun", "/home/me/kernl/bin/mcp-server.js"]);
  });

  it("has nothing to start for an install it does not manage", () => {
    expect(relaunchCommandFor("/opt/kernl", "linux-package")).toBeNull();
    expect(relaunchCommandFor("/whatever", "unknown")).toBeNull();
  });
});

describe("artefacts named after the rename", () => {
  // Releases still publish kernl names, because updaters up to 0.6.1 know no
  // other. This is what lets a later release switch.
  it("takes either name, for every kind of install", () => {
    const cases: Array<[ReturnType<typeof assetSpecFor>, string]> = [
      [assetSpecFor("1.0.0", "macos-app", "arm64"), "ernl-1.0.0-arm64-macos.tar.gz"],
      [assetSpecFor("1.0.0", "windows-msi", "x64"), "ernl-1.0.0-windows-x64-setup.msi"],
      [assetSpecFor("1.0.0", "windows-dir", "x64"), "ernl-1.0.0-windows-x64-portable.zip"],
      [assetSpecFor("1.0.0", "linux-portable", "x64"), "ernl-1.0.0-x64-linux.tar.gz"],
      [packageAssetSpec("1.0.0", "rpm", "x64"), "ernl-1.0.0-1.x86_64.rpm"],
      [packageAssetSpec("1.0.0", "deb", "x64"), "ernl_1.0.0-1_amd64.deb"],
    ];
    for (const [spec, rest] of cases) {
      for (const prefix of ["k", "K", "lifek", "LifeK"]) expect(spec!.pattern.test(prefix + rest)).toBe(true);
      expect(spec!.pattern.test(`xk${rest}`)).toBe(false);
    }
  });

  it("still refuses the pre-0.6.0 Windows names under either brand", () => {
    const zip = assetSpecFor("1.0.0", "windows-dir", "x64")!;
    const msi = assetSpecFor("1.0.0", "windows-msi", "x64")!;
    expect(zip.pattern.test("lifekernl-1.0.0-windows-x64.zip")).toBe(false);
    expect(msi.pattern.test("lifekernl-1.0.0-windows-x64.msi")).toBe(false);
  });
});

describe("dockerUpdateHint", () => {
  const labels = {
    "com.docker.compose.project.working_dir": "/home/op/kernl",
    "com.docker.compose.project.config_files":
      "/home/op/kernl/docker-compose.yml,/home/op/kernl/docker-compose.gpu.yml,/home/op/kernl/docker-compose.host.yml",
  };

  it("rebuilds the stack with every compose file it was started with", () => {
    // The generic line names only docker-compose.yml: run on a stack with
    // overrides, it brought the kernel back without the host folders and the
    // Claude Code session.
    const files = "-f docker-compose.yml -f docker-compose.gpu.yml -f docker-compose.host.yml";
    expect(dockerUpdateHint(labels)).toBe(
      `cd /home/op/kernl && git pull && docker compose ${files} build kernel dashboard ` +
        `&& docker compose ${files} up -d kernel dashboard`,
    );
  });

  it("keeps the Neo4j override for a kernel that reaches a Neo4j, even when its labels omit it", () => {
    const hint = dockerUpdateHint(labels, { neo4j: true });
    expect(hint).toContain("-f docker-compose.host.yml -f docker-compose.neo4j.yml build");
    expect(dockerUpdateHint(labels)).not.toContain("neo4j");
  });

  it("keeps a file from another directory absolute and quotes what the shell would split", () => {
    const hint = dockerUpdateHint({
      "com.docker.compose.project.working_dir": "/home/op/my stack",
      "com.docker.compose.project.config_files": "/home/op/my stack/docker-compose.yml,/etc/kernl/extra.yml",
    });
    expect(hint).toStartWith("cd '/home/op/my stack' && git pull && docker compose -f docker-compose.yml -f /etc/kernl/extra.yml build");
  });

  it("sends the stack scripts/lifekernl.sh manages to its update command, which drains the kernel first", () => {
    expect(dockerUpdateHint({ ...labels, "com.docker.compose.project": "lifekernl" }, { neo4j: true }))
      .toBe("cd /home/op/kernl && scripts/lifekernl.sh update");
    // The project name of every install from before the rename.
    expect(dockerUpdateHint({ ...labels, "com.docker.compose.project": "kernl-public" }, { neo4j: true }))
      .toBe("cd /home/op/kernl && scripts/lifekernl.sh update");
    // Another project, or one without host.yml, was not started by the script.
    expect(dockerUpdateHint({ ...labels, "com.docker.compose.project": "mine" })).toContain("git pull && docker compose");
    expect(dockerUpdateHint({
      "com.docker.compose.project": "kernl-public",
      "com.docker.compose.project.working_dir": "/home/op/kernl",
      "com.docker.compose.project.config_files": "/home/op/kernl/docker-compose.yml",
    })).toContain("git pull && docker compose");
  });

  it("falls back to the generic line without compose labels", () => {
    expect(dockerUpdateHint(null)).toBe(DOCKER_UPDATE_HINT);
    expect(dockerUpdateHint({})).toBe(DOCKER_UPDATE_HINT);
    expect(dockerUpdateHint({ "com.docker.compose.project.config_files": "/a/docker-compose.yml" })).toBe(DOCKER_UPDATE_HINT);
  });
});
