import type { ExecutionResult } from "./executor.js";
import type { AgentService } from "./service.js";

/** Callers own notifications and retry policy. Persist the same fields for every trigger. */
export function saveRunResult(service: Pick<AgentService, "updateRun">, runId: string, result: ExecutionResult): void {
  service.updateRun(runId, {
    status: result.status,
    result: result.result,
    error: result.error,
    steps_count: result.steps_count,
    tokens_used: result.tokens_used,
    completed_at: new Date().toISOString(),
  });
}
