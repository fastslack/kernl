/**
 * RpcAction.humanOnly: an action that only the owner may run, from the
 * dashboard. Refused inside an agent context and for non-owner users.
 */
import { describe, it, expect } from "bun:test";
import { MtwRpcHandler } from "../src/core/mtw/rpc-handler.js";
import { runWithContext } from "../src/core/request-context.js";
import { SUPER_ADMIN } from "../src/core/principal.js";

function build() {
  const h = new MtwRpcHandler({ events: { emit: async () => {} } as never });
  let seen: any;
  h.register({ name: "x.guarded", humanOnly: true, handler: async () => ({ ok: true }) });
  h.register({
    name: "x.plain",
    handler: async (_a, ctx) => {
      seen = ctx;
      return { ok: true };
    },
  });
  return { h, seen: () => seen };
}

const agentCtx = { callerAgentId: "agent-1", callerRunId: "r", callerDepth: 1, principal: SUPER_ADMIN };

describe("RpcAction.humanOnly", () => {
  it("humanOnly action refuses a call made inside an agent context", async () => {
    const { h } = build();
    await expect(runWithContext(agentCtx, () => h.callAction("x.guarded", {}))).rejects.toThrow(/humanOnly/);
  });

  it("humanOnly action refuses a non-owner user", async () => {
    const { h } = build();
    const user = { kind: "user", id: "u1", name: "U", tokenId: "t" } as never;
    await expect(
      runWithContext({ callerAgentId: "", callerRunId: "", callerDepth: 0, principal: user }, () =>
        h.callAction("x.guarded", {}),
      ),
    ).rejects.toThrow(/humanOnly/);
  });

  it("humanOnly action runs for the owner outside an agent context", async () => {
    const { h } = build();
    expect(await h.callAction("x.guarded", {})).toEqual({ ok: true });
  });

  it("handler receives ctx with principal and viaAgent", async () => {
    const { h, seen } = build();
    await h.callAction("x.plain", {});
    expect(seen().viaAgent).toBe(false);
    expect(seen().principal.kind).toBe("super_admin");
  });

  it("actions without humanOnly are unchanged", async () => {
    const { h } = build();
    expect(await runWithContext(agentCtx, () => h.callAction("x.plain", {}))).toEqual({ ok: true });
  });
});
