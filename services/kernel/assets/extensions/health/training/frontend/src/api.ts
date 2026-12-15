import type { ExtPageContext } from '$shared/types';
import type { Translate } from '$shared/i18n';

/**
 * Path-style API helper for the training pages: calls the RPC action derived
 * from the REST path, falling back to the HTTP route when RPC is unavailable.
 * Failures are reported through `onError` and resolve to `{ _error: true }`
 * instead of throwing. `t` is called at failure time, so pass a function that
 * reads the current language (not a snapshot).
 */
export function createApi(ctx: ExtPageContext, onError: (msg: string) => void, t: Translate) {
  return async function api(path: string, opts?: RequestInit): Promise<any> {
    // Convert path to RPC action name: /api/training/log-set → training.logSet
    const action = path.replace(/^\/api\//, '').replace(/\//g, '.').replace(/-([a-z])/g, (_: string, c: string) => c.toUpperCase());
    const body = opts?.body ? JSON.parse(opts.body as string) : {};
    try {
      return await ctx.rpc(action, body, async () => {
        const res = await ctx.fetchRaw(path, {
          headers: { 'Content-Type': 'application/json' },
          ...opts,
        });
        if (!res.ok) {
          const err = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
          onError(err.error || t('err.request', { status: res.status }));
          return { _error: true };
        }
        return await res.json();
      });
    } catch (e) {
      onError(e instanceof Error ? e.message : t('err.network'));
      return { _error: true };
    }
  };
}
