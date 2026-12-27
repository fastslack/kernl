/**
 * What keeps an install made as "Kernl" working after the rename: the old
 * variable names, the old config directory and the old repository.
 */
import { afterEach, describe, expect, it } from "bun:test";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { brandConfigDir, brandEnv, ensureBrandConfigDir, mirrorBrandEnv } from "../src/sdk/brand-env.js";
import { fetchFromRepos, updateRepos } from "../src/core/update/repo.js";
import { brandEnv as cliBrandEnv, configDir as cliConfigDir } from "../packages/create-extension/src/env.js";

const dirs: string[] = [];
const base = () => {
  const d = mkdtempSync(join(tmpdir(), "brand-env-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

describe("LIFEKERNL_* and KERNL_* variables", () => {
  for (const [name, read] of [["kernel", brandEnv], ["lifekernl-ext", cliBrandEnv]] as const) {
    it(`${name}: new name, then old name, then nothing`, () => {
      expect(read("X", { LIFEKERNL_X: "new", KERNL_X: "old" })).toBe("new");
      expect(read("X", { KERNL_X: "old" })).toBe("old");
      expect(read("X", {})).toBeUndefined();
    });

    it(`${name}: an empty new value does not hide the old one (compose passes \${VAR:-})`, () => {
      expect(read("X", { LIFEKERNL_X: "", KERNL_X: "old" })).toBe("old");
    });
  }

  it("copies the new names onto the old ones for extensions built before the rename", () => {
    const env: Record<string, string | undefined> = { LIFEKERNL_A: "1", LIFEKERNL_B: "", KERNL_B: "kept", KERNL_C: "only", KERNEL_D: "d" };
    mirrorBrandEnv(env);
    expect(env).toEqual({ LIFEKERNL_A: "1", KERNL_A: "1", LIFEKERNL_B: "", KERNL_B: "kept", KERNL_C: "only", KERNEL_D: "d" });
  });
});

describe("the config directory", () => {
  it("is lifekernl on a new install, with kernl as a way into it", () => {
    const b = base();
    ensureBrandConfigDir(b);
    expect(brandConfigDir(b)).toBe(join(b, "lifekernl"));
    writeFileSync(join(b, "lifekernl", "license.jwt"), "jwt");
    expect(readFileSync(join(b, "kernl", "license.jwt"), "utf8")).toBe("jwt");
    expect(realpathSync(join(b, "kernl"))).toBe(realpathSync(join(b, "lifekernl")));
  });

  it("stays kernl when that is what the install has: nothing created, nothing moved", () => {
    const b = base();
    mkdirSync(join(b, "kernl"));
    writeFileSync(join(b, "kernl", "license.jwt"), "jwt");
    ensureBrandConfigDir(b);
    expect(brandConfigDir(b)).toBe(join(b, "kernl"));
    expect(existsSync(join(b, "lifekernl"))).toBe(false);
    expect(lstatSync(join(b, "kernl")).isSymbolicLink()).toBe(false);
    expect(cliConfigDir({ XDG_CONFIG_HOME: b })).toBe(join(b, "kernl"));
  });

  it("is lifekernl when both are there, and running it again changes nothing", () => {
    const b = base();
    mkdirSync(join(b, "kernl"));
    mkdirSync(join(b, "lifekernl"));
    ensureBrandConfigDir(b);
    expect(brandConfigDir(b)).toBe(join(b, "lifekernl"));
    expect(lstatSync(join(b, "kernl")).isSymbolicLink()).toBe(false);
  });

  it("follows the override of lifekernl-ext under both names", () => {
    expect(cliConfigDir({ KERNL_CONFIG_DIR: "/old" })).toBe("/old");
    expect(cliConfigDir({ KERNL_CONFIG_DIR: "/old", LIFEKERNL_CONFIG_DIR: "/new" })).toBe("/new");
  });
});

describe("the repository updates come from", () => {
  const url = (repo: string) => `https://api.github.com/repos/${repo}/releases`;

  it("asks the new name, then the old one when GitHub does not know it", async () => {
    const asked: string[] = [];
    const res = await fetchFromRepos(url, async (u) => {
      asked.push(u);
      return new Response("", { status: u.includes("lifekernl") ? 404 : 200 });
    });
    expect(res.status).toBe(200);
    expect(asked).toEqual([url("fastslack/lifekernl"), url("fastslack/kernl")]);
  });

  it("does not ask twice when the new name answers, whatever it says", async () => {
    for (const status of [200, 403, 500]) {
      let n = 0;
      const res = await fetchFromRepos(url, async () => { n++; return new Response("", { status }); });
      expect([res.status, n]).toEqual([status, 1]);
    }
  });

  it("asks only the configured repository when there is one", () => {
    expect(updateRepos({ KERNEL_UPDATE_REPO: "me/fork" })).toEqual(["me/fork"]);
  });
});
