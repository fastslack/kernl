import { describe, it, expect } from "bun:test";
import enDict from "./llm-connect.en.js";
import esDict from "./llm-connect.es.js";
import nlDict from "./llm-connect.nl.js";
import { errorView } from "../llm-connect.js";

// Looked up by computed keys below; the dictionaries' own types only admit known keys.
const en: Record<string, string> = enDict;
const es: Record<string, string> = esDict;
const nl: Record<string, string> = nlDict;

describe("llm-connect strings", () => {
  it("en, es and nl define the same keys, none empty", () => {
    expect(Object.keys(es).sort()).toEqual(Object.keys(en).sort());
    expect(Object.keys(nl).sort()).toEqual(Object.keys(en).sort());
    const empty = [...Object.entries(en), ...Object.entries(es), ...Object.entries(nl)].filter(([, v]) => v.trim() === "").map(([k]) => k);
    expect(empty).toEqual([]);
  });

  it("every key the error views and groups use exists", () => {
    const codes = ["auth", "quota", "model", "timeout", "no_tools", "unreachable", "no_session", "network", "busy", "too_long", "kernel", "unknown"] as const;
    const used = codes.flatMap((c) => { const v = errorView(c); return [v.messageKey, v.actionKey].filter(Boolean) as string[]; });
    for (const g of ["free", "local", "paid", "subscription"]) used.push(`llm.group.${g}`);
    for (const c of ["kernel", "auth", "quota", "busy", "model", "timeout", "too_long", "empty", "network", "no_tools", "no_session", "checking", "not_ready"]) used.push(`llm.chat.${c}`);
    expect(used.filter((k) => en[k] === undefined)).toEqual([]);
  });

  it("no string mentions an environment variable or API path", () => {
    for (const v of Object.values(en)) expect(v).not.toMatch(/_API_KEY|\/api\//);
  });
});
