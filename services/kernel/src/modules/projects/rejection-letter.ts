/**
 * What the proposing agent gets when the operator turns a draft down: a learning (when there is a note) and an office
 * letter, which wakes it like any other. Before the letter, a correction waited until something unrelated ran the
 * agent. Handing an item to an office (OutboxService.handoff) and dropping a failed send never come through here.
 */

import { log } from "../../core/logger.js";
import type { OutboxRejectedPayload } from "../../core/kernel-events.js";
import type { AgentService } from "../agents/service.js";
import type { OutboxService } from "./outbox-service.js";
import type { OutboxItem } from "./types.js";

/** The letter carries the draft because no agent tool reads an outbox item back; past this it is cut. */
const MAX_DRAFT_CHARS = 6_000;

export interface RejectionDeps {
  agents: Pick<AgentService, "getAgent" | "addLearning" | "postFromHeadquarters">;
  outbox: Pick<OutboxService, "get" | "preview">;
}

export function rejectionLetter(item: OutboxItem, preview: { title: string; body: string }, note: string): { subject: string; body: string } {
  const title = preview.title.trim() || item.channel;
  const draft = preview.body.length > MAX_DRAFT_CHARS ? `${preview.body.slice(0, MAX_DRAFT_CHARS)}\n[…recortado]` : preview.body;
  return {
    subject: `BORRADOR RECHAZADO: ${title}`,
    body: [
      "El operador rechazó este borrador tuyo en Aprobaciones. No salió nada.",
      "",
      note ? `Nota del operador: ${note}` : "El operador no dejó nota.",
      "",
      `Pedido ${item.id} · canal ${item.channel} · cuenta ${item.account_ref || "—"}`,
      "",
      `## ${title}`,
      "",
      draft,
      "",
      note
        ? "Si la nota pide una corrección, hacela y proponé un borrador nuevo (kernel_outbox_propose): este ya salió de la cola. Si descarta la idea, no la vuelvas a proponer."
        : "Sin un motivo, no vuelvas a proponer lo mismo: seguí con lo demás.",
    ].join("\n"),
  };
}

/** Handler of `outbox:rejected`. */
export function onDraftRejected(deps: RejectionDeps, e: OutboxRejectedPayload): void {
  if (!e.agent_id) return; // proposed by an extension on nobody's behalf
  if (!deps.agents.getAgent(e.agent_id)) {
    log.debug(`projects: draft ${e.item_id} was rejected, but its agent ${e.agent_id} no longer exists`);
    return;
  }
  const note = e.note.trim();
  if (note) {
    deps.agents.addLearning({
      agent_id: e.agent_id, type: "avoid", content: `Rejected draft: ${note}`, confidence: 0.7, project_id: e.project_id ?? undefined, source: "outbox",
    });
  }
  const item = deps.outbox.get(e.item_id);
  if (!item) return;
  let preview: { title: string; body: string };
  // The channel's extension may be off by now.
  try { preview = deps.outbox.preview(item.id); } catch { preview = { title: item.channel, body: JSON.stringify(item.payload, null, 2) }; }
  // A switched-off agent or a paused office keeps the letter unread: the waker holds it until they are back on.
  deps.agents.postFromHeadquarters({
    id: `outbox-rejected:${item.id}`, to_agent_id: e.agent_id, project_id: e.project_id, ...rejectionLetter(item, preview, note),
  });
}
