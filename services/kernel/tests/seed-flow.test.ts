import { expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { commanderFlowId } from "../src/modules/agents/seed-flow.js";

test("commander flow uses the oldest highest rank and falls back to active management offices", () => {
  const db = new Database(":memory:");
  try {
    db.exec(`
      CREATE TABLE agent_flows (id TEXT, name TEXT, active INTEGER);
      CREATE TABLE agents (rank_id TEXT, flow_id TEXT);
      INSERT INTO agent_flows VALUES ('old', 'Executive Office', 1), ('main', 'MANAGEMENT', 0);
    `);
    expect(commanderFlowId(db, [])).toBe("old");
    db.exec("UPDATE agent_flows SET active = 0");
    expect(commanderFlowId(db, [])).toBeNull();
    db.exec("UPDATE agent_flows SET active = 1");
    const ranks = [
      { id: "junior", level: 1, created_at: "2020" },
      { id: "new", level: 3, created_at: "2025" },
      { id: "chief", level: 3, created_at: "2023" },
    ];
    expect(commanderFlowId(db, ranks)).toBe("main");
    db.exec("INSERT INTO agents VALUES ('chief', 'custom')");
    expect(commanderFlowId(db, ranks)).toBe("custom");
  } finally {
    db.close();
  }
});
