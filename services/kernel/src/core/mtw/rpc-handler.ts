/**
 * MtwRpcHandler — receives RPC requests from browsers via mtwRequest
 * and dispatches them to registered action handlers.
 *
 * Flow:
 *   Browser sends channel.request({ action: "tasks.create", args: {...} })
 *   → mtwRequest routes to kernel (subscribed to "rpc" channel)
 *   → MtwRpcHandler dispatches to action handler
 *   → Sends response with ref_id for correlation
 *   → Emits data.changed on EventBus for real-time push
 *
 * Pattern inspired by BridgeServer.handleFrame() (toolMap dispatch).
 */

import { assertScope, filterForScope } from "../scope.js";
import { formatRequirement, requirementForRpcAction } from "../permissions.js";
import { SUPER_ADMIN, isSuperAdmin, principalCan, resolveUserId, type Principal } from "../principal.js";
import { getPrincipal, getRequestContext, runWithContext } from "../request-context.js";
import { isHttpError } from "../../sdk/http-error.js";
import type { MtwConnection, MtwMessage } from "@matware/mtw-request-ts-client";
import { createMessage, jsonPayload, emptyPayload } from "@matware/mtw-request-ts-client";
import { log } from "../logger.js";
import { stripInternalArgs } from "../helpers.js";
import type { EventBus } from "../event-bus.js";

export interface RpcAction {
  /** Action name, e.g. "tasks.create", "contacts.list" */
  name: string;
  /**
   * Handler function — receives args, returns result. `ctx` says who is
   * calling: the principal (null when unknown) and whether an agent made the
   * call. Optional second argument, so existing handlers are unaffected.
   */
  handler: (
    args: Record<string, unknown>,
    ctx?: { principal: Principal | null; viaAgent: boolean },
  ) => Promise<unknown>;
  /**
   * Refuse the action unless the owner calls it directly, from the dashboard:
   * never from an agent context and never for a non-owner user. For actions
   * an agent must not be able to trigger on its own, such as a production deploy.
   */
  humanOnly?: boolean;
}

/** Message for a humanOnly action called by an agent or a non-owner. */
const HUMAN_ONLY_ERROR = "Forbidden: humanOnly action — only the owner, from the dashboard";

interface RpcHandlerOptions {
  /** WS connection to the mtwRequest broker. Optional: when the Rust bridge is
   *  off (zero-config public stack) the handler is built connection-less and
   *  serves actions over plain HTTP only. Attach a connection later with
   *  `attachConnection()` before calling `start()` to enable the WS transport. */
  conn?: MtwConnection | null;
  events: EventBus;
}

/** Modules whose mutations should NOT auto-emit data.changed (read-only actions) */
const READ_ONLY_SUFFIXES = [".list", ".detail", ".get", ".search", ".count", ".stats", ".export"];

/**
 * Who sent an RPC request over the broker.
 *
 * A broker that admits users (core/mtw/broker-features.ts) writes
 * `metadata.principal` on every RPC request over whatever the client sent:
 * `{kind:"super_admin"}` for the owner, `{kind:"user", id}` for a user. An
 * older broker writes nothing, and lets in only the owner. So no principal
 * is the owner; a user is looked up again on every request, so one disabled
 * or deleted since they connected is refused; anything else is refused.
 */
export function callerOf(msg: MtwMessage): Principal | null {
  const p = (msg.metadata as Record<string, unknown> | undefined)?.principal;
  if (p === undefined || p === null) return SUPER_ADMIN;
  if (typeof p !== "object") return null;
  const { kind, id } = p as { kind?: unknown; id?: unknown };
  if (kind === "super_admin") return SUPER_ADMIN;
  if (kind === "user" && typeof id === "string") return resolveUserId(id);
  return null;
}

/** A reply names the requester's connection, so the broker sends it to them alone. */
function replyMetadata(req: MtwMessage): Record<string, unknown> {
  const to = (req.metadata as Record<string, unknown> | undefined)?.reply_to;
  return typeof to === "string" && to ? { reply_to: to } : {};
}

export class MtwRpcHandler {
  private actionMap = new Map<string, RpcAction>();
  private conn: MtwConnection | null;
  private events: EventBus;

  constructor(opts: RpcHandlerOptions) {
    this.conn = opts.conn ?? null;
    this.events = opts.events;
  }

  /** Attach (or replace) the WS connection after construction — used when the
   *  handler is built connection-less for HTTP-only serving and the bridge
   *  becomes available later. Must be set before `start()`. */
  attachConnection(conn: MtwConnection): void {
    this.conn = conn;
  }

  /** Register a single action */
  register(action: RpcAction): void {
    this.actionMap.set(action.name, action);
  }

  /** Register multiple actions at once */
  registerAll(actions: RpcAction[]): void {
    for (const a of actions) {
      this.actionMap.set(a.name, a);
    }
  }

  /** Start listening on the 'rpc' channel */
  async start(): Promise<void> {
    const conn = this.conn;
    if (!conn) {
      // No WS connection (bridge off) — actions are still reachable over HTTP
      // via callAction(); there's just nothing to subscribe to.
      log.info(`RPC: no WS connection — serving ${this.actionMap.size} actions over HTTP only`);
      return;
    }
    // Listen for request messages (accept both 'request' and 'publish' types
    // for browser compatibility). The handler lives on the client, so it
    // survives reconnects; the broker-side subscription does not.
    conn.onChannel("rpc", (msg: MtwMessage) => {
      if (msg.type !== "request" && msg.type !== "publish" && msg.type !== "event") return;
      this.handleRequest(msg).catch((err) => {
        log.error("RPC: unhandled error in request handler", err);
      });
    });

    // Subscribe on every (re)connection. The broker may not be up yet when
    // the kernel boots, and a new socket starts with no subscriptions, so a
    // one-off subscribe here would leave RPC deaf after the first drop.
    // Client 0.1.0 emits "connected" on reconnects too; "reconnected" covers
    // a client that tells them apart.
    conn.on("connected", () => this.subscribe(conn));
    conn.on("reconnected", () => this.subscribe(conn));
    if (conn.connected) this.subscribe(conn);
    else log.info("RPC: broker not connected yet — will subscribe to 'rpc' once it is");

    log.info(`RPC: listening on 'rpc' channel (${this.actionMap.size} actions registered)`);
  }

  private subscribe(conn: MtwConnection): void {
    try {
      conn.send(createMessage("subscribe", emptyPayload(), { channel: "rpc" }));
    } catch (err) {
      // Dropped between the check and the send: the next "connected" retries.
      log.debug(`RPC: subscribe to 'rpc' deferred — ${err}`);
    }
  }

  private async handleRequest(msg: MtwMessage): Promise<void> {
    // Extract action and args from payload
    const payload = msg.payload.kind === "Json" ? (msg.payload.data as Record<string, unknown>) : null;
    if (!payload || typeof payload !== "object") {
      this.sendError(msg, "Invalid payload: expected JSON with { action, args }", "INVALID_PAYLOAD");
      return;
    }

    const action = typeof payload.action === "string" ? payload.action : "";
    const args = (typeof payload.args === "object" && payload.args !== null ? payload.args : {}) as Record<string, unknown>;
    // Browser includes _requestId so we can correlate the response back
    const requestId = typeof payload._requestId === "string" ? payload._requestId : msg.id;

    if (!action) {
      this.sendError(msg, "Missing 'action' field in payload", "MISSING_ACTION");
      return;
    }

    const handler = this.actionMap.get(action);
    if (!handler) {
      this.sendError(msg, `Unknown action: ${action}`, "UNKNOWN_ACTION");
      return;
    }

    // Who sent it, as the broker stamped it, and whether they may.
    const caller = callerOf(msg);
    if (!caller) {
      this.sendError(msg, "Forbidden", "FORBIDDEN", requestId);
      return;
    }
    const need = requirementForRpcAction(action);
    if (!principalCan(caller, need)) {
      this.sendError(msg, `Forbidden: needs ${formatRequirement(need)}`, "FORBIDDEN", requestId);
      return;
    }

    // Agent-ness comes from the context this message runs in; the WS path
    // starts one below with no agent, so it is false here, but checked alike.
    const viaAgent = !!getRequestContext().callerAgentId;
    if (handler.humanOnly && (viaAgent || !isSuperAdmin(caller))) {
      this.sendError(msg, HUMAN_ONLY_ERROR, "FORBIDDEN", requestId);
      return;
    }

    try {
      const rpcT0 = Date.now();
      // Args arrive from external browser/mtwRequest clients — strip
      // kernel-internal `__`-prefixed keys for defense-in-depth consistency
      // with server.ts / bridge-server.ts. No RpcAction handler currently
      // reads a `__`-prefixed key (verified by repo-wide grep), so this is
      // behavior-preserving today.
      //
      // Run as the caller, exactly like POST /api/rpc/<action>: a user held
      // to some offices may not name others and gets results without them
      // (core/scope.ts). Both are no-ops for the super admin.
      const clean = stripInternalArgs(args) as Record<string, unknown>;
      const result = await runWithContext(
        { callerAgentId: "", callerRunId: "", callerDepth: 0, principal: caller },
        async () => {
          assertScope(clean, need.level, need.module);
          return filterForScope(await handler.handler(clean, { principal: caller, viaAgent }));
        },
      );
      const rpcMs = Date.now() - rpcT0;

      // Send success response — use requestId from browser for correlation.
      // handleRequest only runs off a WS message, so conn is always set here.
      this.reply(
        createMessage("response", jsonPayload({ ok: true, data: result }), {
          channel: "rpc",
          ref_id: requestId,
          metadata: replyMetadata(msg),
        }),
      );

      // Emit rpc_call event for ARCH 3D visualization (all actions)
      const module = action.split(".")[0];
      this.events.emit("rpc.call", { module, action, source: "rpc" });

      // Auto-emit data.changed for mutations (not read-only actions)
      const isReadOnly = READ_ONLY_SUFFIXES.some((s) => action.endsWith(s));
      if (!isReadOnly) {
        this.events.emit("data.changed", { module, action, source: "rpc" });
      }

      if (rpcMs > 100) log.info(`RPC: ${action} → ${rpcMs}ms`);
      else log.debug(`RPC: ${action} → ${rpcMs}ms`);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.sendError(msg, message, isHttpError(err) && err.status === 403 ? "FORBIDDEN" : "INTERNAL", requestId);
      log.warn(`RPC: ${action} → error: ${message}`);
    }
  }

  /** Send a reply; one that finds the socket gone is dropped (the browser's
   *  own timeout and HTTP fallback take over). */
  private reply(msg: MtwMessage): void {
    try {
      this.conn?.send(msg);
    } catch (err) {
      log.debug(`RPC: reply dropped, broker not connected — ${err}`);
    }
  }

  private sendError(reqMsg: MtwMessage, error: string, code: string, overrideRefId?: string): void {
    this.reply(
      createMessage("error", jsonPayload({ ok: false, error, code }), {
        channel: "rpc",
        ref_id: overrideRefId ?? reqMsg.id,
        metadata: replyMetadata(reqMsg),
      }),
    );
  }

  /** Get count of registered actions */
  get actionCount(): number {
    return this.actionMap.size;
  }

  /**
   * Invoke a registered action directly (bypassing the mtwRequest WS transport)
   * so the kernel can serve RPC actions over plain HTTP too — needed when the
   * Rust bridge is off (e.g. the zero-config public stack). Throws on unknown
   * action; strips kernel-internal `__`-prefixed args like the WS path.
   */
  async callAction(action: string, args: Record<string, unknown>): Promise<unknown> {
    const handler = this.actionMap.get(action);
    if (!handler) throw new Error(`Unknown action: ${action}`);
    // A user restricted to some offices may not name an agent, office or
    // run outside them, and gets results without them (core/scope.ts).
    // Over HTTP the caller is the request's principal; over the broker,
    // handleRequest sets the one the broker stamped.
    const clean = stripInternalArgs(args) as Record<string, unknown>;
    const need = requirementForRpcAction(action);
    assertScope(clean, need.level, need.module);
    // The HTTP boundary sets the principal; absent means a local transport.
    const caller = getPrincipal() ?? SUPER_ADMIN;
    const viaAgent = !!getRequestContext().callerAgentId;
    if (handler.humanOnly && (viaAgent || !isSuperAdmin(caller))) {
      throw new Error(HUMAN_ONLY_ERROR);
    }
    return filterForScope(await handler.handler(clean, { principal: caller, viaAgent }));
  }
}
