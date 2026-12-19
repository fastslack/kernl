import type { PanelSpec, PanelView } from './types.js';

/**
 * The office's work queue: a table whose rows the operator reorders (it declares the `action` a drop runs). In a
 * development office that is the list of what gets worked next, and it is what the operator opens the office for.
 */
export const isQueue = (v: PanelView) => v.component === 'table' && !!v.action;

/**
 * The office's flow: a board, read as a pipeline the work moves along (and drawn as the 3D track). It is what the
 * operator opens the office to watch.
 */
export const isPipeline = (v: PanelView) => v.component === 'board';

/** Where the office modal shows a view: Today, Work (the default) or Settings. */
export const placeOf = (v: Pick<PanelView, 'place'>): 'today' | 'work' | 'settings' => v.place ?? 'work';

const rank = (v: PanelView) => (isPipeline(v) ? 0 : isQueue(v) ? 1 : 2);

/**
 * Views shown in Work: every view placed there except those only reached as another view's detail. The flow (a
 * board) goes first, the work queue right after it: the flow is the office's first screen.
 */
export function tabViews(spec: Pick<PanelSpec, 'views'>): PanelView[] {
  const detailOnly = new Set(spec.views.map((v) => v.detail).filter(Boolean) as string[]);
  const tabs = spec.views.filter((v) => !detailOnly.has(v.id) && placeOf(v) === 'work');
  return [...tabs].sort((a, b) => rank(a) - rank(b));
}

export interface WorkArea { id: string; title: PanelView['title']; views: PanelView[] }

/**
 * Work's areas: the views of one `group` are one area (switched between), every other view is an area of its own.
 * Areas follow the flow-first order of their best view; inside a group, views keep the spec's order.
 */
export function workAreas(spec: Pick<PanelSpec, 'views'>): WorkArea[] {
  const tabs = tabViews(spec);
  const keep = new Set(tabs.map((v) => v.id));
  const areas = new Map<string, { area: WorkArea; best: number; first: number }>();
  spec.views.forEach((v, i) => {
    if (!keep.has(v.id)) return;
    const id = v.group ?? v.id;
    const got = areas.get(id);
    if (got) { got.area.views.push(v); got.best = Math.min(got.best, rank(v)); }
    else areas.set(id, { area: { id, title: v.title, views: [v] }, best: rank(v), first: i });
  });
  return [...areas.values()].sort((a, b) => a.best - b.best || a.first - b.first).map((x) => x.area);
}

/** The area a view belongs to in Work (its group, else itself); null when it is not a Work view. */
export function areaOf(spec: Pick<PanelSpec, 'views'>, viewId: string): string | null {
  return workAreas(spec).find((a) => a.views.some((v) => v.id === viewId))?.id ?? null;
}

/** The views Today shows: the first one placed there of each kind (counters, movements, the flow). */
export function todayViews(spec: Pick<PanelSpec, 'views'>): { kpis: string | null; timeline: string | null; board: string | null } {
  const on = spec.views.filter((v) => placeOf(v) === 'today');
  const first = (c: PanelView['component']) => on.find((v) => v.component === c)?.id ?? null;
  return { kpis: first('kpis'), timeline: first('timeline'), board: first('board') };
}

/** The views placed on settings (panels.v1 `place`): Settings draws them beside the actions log. */
export function settingsViews(spec: Pick<PanelSpec, 'views'>): string[] {
  return spec.views.filter((v) => placeOf(v) === 'settings').map((v) => v.id);
}

/** The view that draws the office's flow in Work, if it has one: where a shortcut to the 3D track lands. */
export function pipelineView(spec: Pick<PanelSpec, 'views'>): string | null {
  return tabViews(spec).find(isPipeline)?.id ?? null;
}

/** The source answered and has nothing for this view (a graph: no nodes). Null is not an answer yet. */
export function isEmptySource(view: Pick<PanelView, 'component'>, data: unknown): boolean {
  if (data === null || data === undefined) return false;
  const rows = view.component === 'graph' ? (data as { nodes?: unknown }).nodes ?? {} : data;
  return typeof rows === 'object' && Object.keys(rows as object).length === 0;
}

/** The tab to open: the requested one if it is a tab of this spec, else its first tab. */
export function firstView(spec: Pick<PanelSpec, 'views'>, requested: string | null): string | null {
  const tabs = tabViews(spec);
  return (tabs.find((v) => v.id === requested) ?? tabs[0])?.id ?? null;
}
