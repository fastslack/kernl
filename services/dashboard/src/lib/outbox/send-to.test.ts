import { describe, it, expect } from 'bun:test';
import { choiceTargets, groupTargets, officeTargets, optionReady, orderTargets, pickTarget, serves, startValue } from '$shared/send-to/targets.js';

const projects = [
  { id: 'P1', name: 'Uno', offices: [{ flow_id: 'b', name: 'B' }, { flow_id: 'z', name: 'Z', active: 0 }] },
  { id: 'P2', name: 'Dos', offices: [] },
];
const offices = [{ id: 'a', name: 'A' }, { id: 'b', name: 'B' }, { id: 'z', name: 'Z' }];
const pick = (project: string, opts = {}, from = offices) => pickTarget(officeTargets(from, projects, project), opts);

describe('send-to targets', () => {
  it("lists the project's own offices first; a paused link does not count", () => {
    expect(serves(projects, 'P1', 'b')).toBe(true);
    expect(serves(projects, 'P1', 'z')).toBe(false);
    expect(serves(projects, '', 'b')).toBe(false);
    const g = groupTargets(officeTargets(offices, projects, 'P1'));
    expect(g.own.map((o) => o.id)).toEqual(['b']);
    expect(g.other.map((o) => o.id)).toEqual(['a', 'z']);
  });

  it('with no main office set, starts on the development office of the project, never on the office that asked', () => {
    const some = [{ id: 'a', name: 'Ads' }, { id: 'g', name: 'Growth' }, { id: 'z', name: 'Workshop', kind: 'devops' }];
    const one = [{ id: 'P1', name: 'One', offices: some.map((o) => ({ flow_id: o.id, name: o.name })) }];
    const ts = officeTargets(some, one, 'P1');
    expect(pickTarget(ts)).toBe('z');
    expect(pickTarget(ts, { avoid: 'z' })).toBe('a');
    // The office is recognised behind the id a page gives the target.
    const prefixed = ts.map((t) => ({ ...t, id: `hand:${t.id}` }));
    expect(pickTarget(prefixed, { avoid: 'z' })).toBe('hand:a');
    expect(pickTarget(prefixed, { current: 'hand:a', avoid: 'a' })).toBe('hand:z');
  });

  it("starts on the project's own office, not on the first one by name", () => {
    const some = [{ id: 'g', name: 'Growth' }, { id: 'm', name: 'Main' }, { id: 'o', name: 'Ops', kind: 'devops' }, { id: 'w', name: 'Web', home_repo_path: '/code/web' }];
    const at = (ids: string[], home = '') => officeTargets(some, [{ id: 'P', name: 'P', home_flow_id: home, offices: ids.map((x) => ({ flow_id: x, name: x })) }], 'P');
    expect(pickTarget(at(['g', 'm', 'o'], 'm'))).toBe('m');
    // Before an office the page would rather start on, not before the item's own way out; never back to the one that asked.
    expect(pickTarget(at(['g', 'm', 'o'], 'm'), { prefer: 'o' })).toBe('m');
    expect(pickTarget([...at(['g', 'm', 'o'], 'm'), { id: 'x', name: 'X', via: 'manual', ready: true }], { prefer: 'x' })).toBe('x');
    expect(pickTarget(at(['g', 'm', 'o'], 'm'), { avoid: 'm' })).toBe('o');
    // It is the project's own, and listed first, even when nobody ticked it among the project's offices.
    expect(pickTarget(at(['g', 'o'], 'm'))).toBe('m');
    expect(orderTargets(at(['g', 'o'], 'm')).map((t) => t.id)).toEqual(['m', 'g', 'o', 'w']);
    // No main office set, or it cannot receive: the development one. With its own repo, before one that works any.
    expect(pickTarget(at(['g', 'm', 'o']))).toBe('o');
    expect(pickTarget(at(['g', 'o', 'w']))).toBe('w');
    expect(pickTarget(at(['g', 'm', 'o'], 'm').map((t) => (t.id === 'm' ? { ...t, ready: false } : t)))).toBe('o');
    expect(pickTarget(at(['g', 'm']))).toBe('g');
  });

  it('a draft nobody pointed anywhere starts on the development office it offers; what is saved wins', () => {
    const c = { field: 'target', label: '', value: 'manual', options: [{ value: 'office:x', label: 'X', ready: false }, { value: 'office:o', label: 'O' }, { value: 'manual', label: 'By hand' }] };
    expect(startValue(c)).toBe('office:o');
    expect(startValue(c, { target: 'manual' })).toBe('manual');
    expect(startValue({ ...c, value: 'issue' })).toBe('issue');
    expect(startValue({ ...c, options: c.options.slice(2) })).toBe('manual');
  });

  it('starts on an office of the project, keeps the chosen one when it still fits, and avoids the one that asked', () => {
    expect(pick('P1', { current: 'a' })).toBe('b');
    expect(pick('P2', { current: 'z' })).toBe('z');
    // Nothing says who should get it: the operator picks, unless only one can.
    expect(pick('')).toBe('');
    expect(pick('', {}, offices.slice(0, 1))).toBe('a');
    const two = [{ id: 'P1', name: 'P', offices: [{ flow_id: 'a', name: 'A' }, { flow_id: 'b', name: 'B' }] }];
    expect(pickTarget(officeTargets(offices, two, 'P1'), { avoid: 'a' })).toBe('b');
  });

  it('never starts on a target that cannot receive, and shows it last', () => {
    const some = [{ id: 'a', name: 'A', has_lead: false }, { id: 'b', name: 'B', has_lead: false }, { id: 'c', name: 'C' }];
    expect(pick('P1', { current: 'a', prefer: 'b' }, some)).toBe('c');
    expect(pick('', { current: 'a' }, [...some, { id: 'd', name: 'D' }])).toBe('');
    expect(pick('P1', {}, some.slice(0, 2))).toBe('');
    expect(orderTargets(officeTargets(some, projects, '')).map((x) => x.id)).toEqual(['c', 'a', 'b']);
  });

  it("reads a draft's own destinations, available or not", () => {
    const ts = choiceTargets({ field: 'target', label: '', value: 'issue', options: [
      { value: 'issue', label: 'Issue en GitHub (no disponible)', hint: 'sin repo' },
      { value: 'office:dev', label: 'Oficina Desarrollo', hint: 'su líder', ready: true },
      { value: 'manual', label: 'Lo aplico a mano' }] });
    expect(ts[0]).toMatchObject({ id: 'issue', name: 'Issue en GitHub', via: 'repo', ready: false, why: 'sin repo' });
    expect(ts[1]).toMatchObject({ name: 'Desarrollo', via: 'lead', own: true, ready: true });
    expect(ts[2].via).toBe('manual');
    expect(pickTarget(ts, { prefer: 'issue' })).toBe('office:dev');
    expect(optionReady({ label: 'X', ready: false })).toBe(false);
  });
});
