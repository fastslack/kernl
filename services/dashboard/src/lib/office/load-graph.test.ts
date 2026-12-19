import { expect, test } from 'bun:test';
import { loadOfficeGraph } from './load-graph';

const signal = new AbortController().signal;
const graph = { agents: [{ id: 'a' }], chains: [], flows: [{ id: 'f' }] };

test('the office recovers from a transient failure and keeps the requested flow', async () => {
  const urls: string[] = [];
  const data = await loadOfficeGraph('a/b', signal, async url => {
    urls.push(url);
    return urls.length === 1 ? new Response(null, { status: 503 }) : Response.json(graph);
  }, 0);
  expect(data).toEqual(graph);
  expect(urls).toEqual(Array(2).fill('/api/agents/graph?flow_id=a%2Fb'));
});

test('a broken response cannot masquerade as an empty office', async () => {
  expect(await loadOfficeGraph(null, signal, async () => Response.json({}), 0)).toBeNull();
  const empty = { agents: [], chains: [] };
  expect(await loadOfficeGraph(null, signal, async () => Response.json(empty))).toEqual(empty);
});

test('no retry on access denial or when leaving the page', async () => {
  let calls = 0;
  const deny = async () => { calls++; return new Response(null, { status: 403 }); };
  expect(await loadOfficeGraph(null, signal, deny, 0)).toBeNull();
  expect(await loadOfficeGraph(null, AbortSignal.abort(), deny, 0)).toBeNull();
  expect(calls).toBe(1);
});
