import { describe, it, expect } from "bun:test";
import { xChannel, xLength } from "../assets/extensions/crm/twitter/_module/outbox-channel.js";

describe("x_post channel", () => {
  const created: Array<Record<string, unknown>> = [];
  let result: { ok: boolean; error?: string; x_post_id?: string } = { ok: true, x_post_id: "999" };
  const accounts = [{ id: "A1", handle: "@Acmeco", status: "active" }, { id: "OFF", handle: "paused", status: "paused" }];
  const service = {
    getAccount: (id: string) => accounts.find((a) => a.id === id),
    listAccounts: () => accounts,
    createPost: (i: Record<string, unknown>) => { created.push(i); return { id: `p${created.length}` }; },
  };
  const publisher = { publishNow: async () => result };
  const ch = xChannel({ service: () => service as never, publisher: () => publisher as never });

  it("counts a link as 23 characters", () => {
    expect(xLength("hola")).toBe(4);
    expect(xLength(`mirá https://example.com/${"a".repeat(200)}`)).toBe(5 + 23);
  });

  it("validates text, length and account", () => {
    expect(ch.validate({ text: "Hola" }, "twitter:A1")).toEqual({ ok: true });
    expect(ch.validate({ text: "Hola" }, "x:A1")).toEqual({ ok: true });
    expect(ch.validate({ text: "Hola" }, "@acmeco")).toEqual({ ok: true });
    expect(ch.validate({ text: "  " }, "twitter:A1").ok).toBe(false);
    expect(ch.validate({ text: "x".repeat(281) }, "twitter:A1").ok).toBe(false);
    expect(ch.validate({ text: `${"x".repeat(250)} https://example.com/${"a".repeat(100)}` }, "twitter:A1")).toEqual({ ok: true });
    expect(ch.validate({ text: "Hola" }, "twitter:ZZ").ok).toBe(false);
    expect(ch.validate({ text: "Hola" }, "twitter:OFF").ok).toBe(false);
    expect(ch.validate({ text: "Hola" }, "").ok).toBe(false);
  });

  it("one account, one canonical ref", () => {
    expect(ch.canonicalRef!("@acmeco")).toBe("twitter:A1");
    expect(ch.canonicalRef!("x:A1")).toBe("twitter:A1");
    expect(ch.canonicalRef!("twitter:ZZ")).toBeNull();
  });

  it("publishes as a draft row (never an approved one the publisher's tick would also send) and returns the post URL", async () => {
    const r = await ch.send({ text: " Hola " }, "twitter:A1");
    expect(r.ref).toBe("https://x.com/Acmeco/status/999");
    expect(created[0]).toMatchObject({ account_id: "A1", content: "Hola", post_type: "tweet", status: "draft" });
  });

  it("a refused post fails with X's reason; a credentials error asks to reconnect", async () => {
    result = { ok: false, error: "duplicate content" };
    await expect(ch.send({ text: "Hola" }, "twitter:A1")).rejects.toThrow(/duplicate content/);
    result = { ok: false, error: "401 Unauthorized" };
    await expect(ch.send({ text: "Hola" }, "twitter:A1")).rejects.toThrow(/necesita reconectarse/);
    result = { ok: true, x_post_id: "999" };
  });

  it("without the X service nothing validates", () => {
    const off = xChannel({ service: () => null, publisher: () => null });
    expect(off.validate({ text: "Hola" }, "twitter:A1").ok).toBe(false);
  });
});
