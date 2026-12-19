// This large snapshot is a read. Fetch it over HTTP even when live events use WS.
export async function loadOfficeGraph<T extends { agents: unknown[]; chains: unknown[] }>(
  flow: string | null, signal: AbortSignal, read: (url: string, options: RequestInit) => Promise<Response> = fetch, retryDelay = 800,
): Promise<T | null> {
  const url = '/api/agents/graph' + (flow ? '?flow_id=' + encodeURIComponent(flow) : '');
  for (let attempt = 0; attempt < 2 && !signal.aborted; attempt++) {
    try {
      const response = await read(url, {
        cache: 'no-store',
        signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
      });
      if (response.ok) {
        const graph = await response.json() as T;
        if (Array.isArray(graph?.agents) && Array.isArray(graph?.chains)) return graph;
      } else if (response.status < 500 && response.status !== 408) {
        return null;
      }
    } catch {
      // A dropped connection or interrupted JSON body can recover on the next GET.
    }
    if (!attempt && !signal.aborted) await new Promise(resolve => setTimeout(resolve, retryDelay));
  }
  return null;
}
