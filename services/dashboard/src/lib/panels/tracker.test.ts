import { describe, expect, it } from 'bun:test';
import { parseRun, advance, type Track } from './tracker.js';

const base: Track = {
  flowId: 'f', key: '231', action: 'aprobar-idea', label: 'Aprobar', name: 'Idea', stage: 'working', left: false,
  runPrefix: '3e8393cd', runId: '', agent: 'Analista', steps: 0, focus: '', result: '', at: 1000, updatedAt: 1000,
};

describe('parseRun', () => {
  it('reads the short id and the agent from a run action answer', () => {
    expect(parseRun('Corrida 3e8393cd de Analista de Requisitos en marcha.')).toEqual({ prefix: '3e8393cd', agent: 'Analista de Requisitos' });
  });
  it('is null when the action started no run', () => {
    expect(parseRun('Guardado en ideas.')).toBeNull();
  });
});

describe('advance', () => {
  it('keeps the full id, steps and focus while the run is in flight', () => {
    const t = advance(base, [{ id: '3e8393cd-aaaa', agent_name: 'Analista de Requisitos', steps: 4, focus: 'leyendo el código' }], 2000);
    expect(t).toMatchObject({ stage: 'working', runId: '3e8393cd-aaaa', steps: 4, focus: 'leyendo el código' });
  });
  it('finishes or fails by how the run ended', () => {
    const seen = { ...base, runId: '3e8393cd-aaaa' };
    expect(advance(seen, [], 3000, 'completed').stage).toBe('finished');
    expect(advance(seen, [], 3000, 'failed').stage).toBe('failed');
    expect(advance(seen, [], 3000).stage).toBe('working');
  });
  it('takes a run never seen in flight as over after a while', () => {
    expect(advance(base, [], 2000).stage).toBe('working');
    expect(advance(base, [], 60_000).stage).toBe('finished');
  });
  it('leaves a track that is not working alone', () => {
    const done = { ...base, stage: 'finished' as const };
    expect(advance(done, [{ id: '3e8393cd-x' }], 2000)).toBe(done);
  });
});
