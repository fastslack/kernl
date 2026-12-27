/**
 * The consent dialog explains every permission in plain words; an unknown one
 * is shown as itself, never dropped.
 */

import { describe, it, expect } from "bun:test";
import { addedPermissions, describePermission } from "./extension-permissions.js";

describe("describePermission", () => {
  it("explains the manifest's permissions in plain words", () => {
    expect(describePermission("network")).toBe("Connect to the internet");
    expect(describePermission("write:contacts")).toBe("Create, change and delete your contacts");
    expect(describePermission("module:tasks")).toBe("Use LifeKernl's tasks module");
  });

  it("shows an unknown permission as itself", () => {
    expect(describePermission("teleport")).toBe("teleport");
  });
});

describe("addedPermissions", () => {
  it("lists what an update asks for beyond what it had, once and sorted", () => {
    expect(addedPermissions(["network", "filesystem", "network", "notifications"], ["notifications"])).toEqual([
      "filesystem",
      "network",
    ]);
    expect(addedPermissions(["notifications"], ["notifications", "network"])).toEqual([]);
  });
});
