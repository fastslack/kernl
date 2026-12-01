<script lang="ts">
  /**
   * C6 · Did it help? One lesson: the runs that carried it against the runs the
   * same agents made without it since it exists (one traversal on the agents'
   * experience graph), compared on the grader's score as well as on
   * "completed" — where nearly every run completes, completion alone cannot
   * tell the two sides apart. Then how it was used week by week, how its
   * confidence moved over its whole life, and who used it.
   */
  import { onMount } from 'svelte';
  import { apiFetch } from '$lib/api.js';
  import { t } from '$lib/i18n/index.js';
  import { TYPE_COLOR, typeOf, cleanLesson } from '$lib/learning-overview.js';
  import StackBars from './learning/StackBars.svelte';
  import LineArea from './learning/LineArea.svelte';

  export let id: string;

  type Side = { runs: number; ok: number; graded?: number; score?: number | null };
  type Impact = {
    owner: { id: string; name: string };
    type: string; content: string; confidence: number; active: boolean; created_at?: string;
    with: Side; without: Side;
    weekly?: Array<{ week: string; with: Side; without: Side }>;
    agents: Array<{ id: string; name: string; runs: number; ok: number; shared: boolean }>;
    query_ms: number | null;
    cypher: string;
  };
  type Point = { at: string; after: number; delta: number; agent_name: string; cause: string; total?: number };

  let impact: Impact | null = null;
  let history: Point[] = [];
  let loading = true;
  let failed = false;
  let showQuery = false;

  onMount(async () => {
    try {
      const r = (await apiFetch(`/api/agents/learnings/${encodeURIComponent(id)}/impact`)) as { impact: Impact | null; history: Point[] };
      impact = r.impact;
      history = r.history ?? [];
    } catch {
      failed = true;
    } finally {
      loading = false;
    }
  });

  const rate = (s: Side) => (s.runs ? s.ok / s.runs : 0);
  const pct = (v: number) => `${Math.round(v * 100)}%`;
  const score = (v: number | null | undefined) => (v == null ? '—' : v.toFixed(1));
  const MIN_RUNS = 5;

  $: kind = typeOf(impact?.type ?? 'insight');
  $: hue = TYPE_COLOR[kind];
  $: conf = impact?.confidence ?? history.at(-1)?.after ?? 0;

  // The honest verdict: the grader's score when both sides have enough graded
  // runs; completion otherwise, flagged when it is near 100% on both sides.
  $: verdict = (() => {
    if (!impact) return null;
    const w = impact.with, o = impact.without;
    if (w.runs < 2 || o.runs < 2) return { tone: 'flat', text: $t('li.few'), note: '' };
    const ceiling = rate(w) >= 0.95 && rate(o) >= 0.95 ? $t('li.ceiling') : '';
    if ((w.graded ?? 0) >= MIN_RUNS && (o.graded ?? 0) >= MIN_RUNS && w.score != null && o.score != null) {
      const d = w.score - o.score;
      if (Math.abs(d) < 0.15) return { tone: 'flat', text: $t('li.score.flat'), note: ceiling };
      return { tone: d > 0 ? 'up' : 'down', text: $t(d > 0 ? 'li.score.up' : 'li.score.down', { d: Math.abs(d).toFixed(1) }), note: ceiling };
    }
    const lift = Math.round((rate(w) - rate(o)) * 100);
    const text = lift > 0 ? $t('li.lift.up', { pts: lift }) : lift < 0 ? $t('li.lift.down', { pts: -lift }) : $t('li.lift.flat');
    return { tone: Math.abs(lift) < 2 ? 'flat' : lift > 0 ? 'up' : 'down', text, note: ceiling || $t('li.noScore') };
  })();

  $: weekCols = (impact?.weekly ?? []).map((w) => ({
    label: w.week,
    parts: [
      { key: 'ok', name: $t('li.week.ok'), value: w.with.ok, color: '#00a888' },
      { key: 'bad', name: $t('li.week.bad'), value: w.with.runs - w.with.ok, color: '#e76624' },
    ],
  }));
  const weekNote = (i: number) => {
    const w = impact?.weekly?.[i];
    if (!w) return '';
    return $t('li.week.note', { a: score(w.with.score), b: score(w.without.score) });
  };

  $: confPoints = history.map((h) => ({ label: h.at, value: h.after, sub: h.agent_name ? `${h.cause.replace(/^run:/, '')} · ${h.agent_name}` : h.cause }));
  $: total = history[0]?.total ?? history.length;
  $: maxAgentRuns = Math.max(1, ...(impact?.agents ?? []).map((a) => a.runs));
  $: ageDays = impact?.created_at ? Math.max(0, Math.round((Date.now() - Date.parse(impact.created_at)) / 86_400_000)) : null;

  // Confidence ring: 44px, 4px stroke.
  const R = 18, C = 2 * Math.PI * R;
</script>

{#if loading}
  <div class="li li-loading" aria-busy="true"><span class="sk"></span><span class="sk w60"></span><span class="sk tall"></span></div>
{:else if !failed && (impact || history.length)}
  <section class="li" aria-label={$t('li.title')} style="--hue:{hue}">
    <header class="li-head">
      <div class="li-who">
        <span class="li-title">{$t('li.title')}</span>
        <span class="li-kind"><i></i>{$t(`lt.${kind}`)}</span>
        {#if impact && !impact.active}<span class="li-retired">{$t('li.retired')}</span>{/if}
        {#if impact?.owner?.name}<span class="li-owner">{$t('li.from', { who: impact.owner.name })}{#if ageDays != null} · {$t('li.age', { d: ageDays })}{/if}</span>{/if}
      </div>
      <div class="li-ring" title={$t('li.confidence')}>
        <svg width="46" height="46" viewBox="0 0 46 46" aria-hidden="true">
          <circle cx="23" cy="23" r={R} class="li-ring-bg" />
          <circle cx="23" cy="23" r={R} class="li-ring-fg" stroke-dasharray={C} stroke-dashoffset={C * (1 - conf)} />
        </svg>
        <b>{pct(conf)}</b>
      </div>
    </header>

    {#if impact?.content}<blockquote class="li-content">{cleanLesson(impact.content)}</blockquote>{/if}

    {#if impact}
      <div class="li-compare">
        {#each [{ k: 'li.with', s: impact.with, cls: 'with' }, { k: 'li.without', s: impact.without, cls: 'without' }] as side (side.k)}
          <div class="li-side li-{side.cls}">
            <span class="li-side-h">{$t(side.k)}</span>
            <div class="li-metric">
              <b>{score(side.s.score)}</b><span class="li-unit">/5</span>
              <small>{$t('li.score.lbl', { n: side.s.graded ?? 0 })}</small>
            </div>
            <div class="li-bar"><span style="width:{Math.round(rate(side.s) * 100)}%"></span></div>
            <small class="li-side-f">{side.s.runs ? pct(rate(side.s)) : '—'} {$t('li.ok', { ok: side.s.ok, n: side.s.runs })}</small>
          </div>
        {/each}
      </div>
      {#if verdict}
        <p class="li-verdict {verdict.tone}">
          <span aria-hidden="true">{verdict.tone === 'up' ? '▲' : verdict.tone === 'down' ? '▼' : '●'}</span>
          <span><b>{verdict.text}</b>{#if verdict.note}<small>{verdict.note}</small>{/if}</span>
        </p>
      {/if}

      {#if weekCols.length > 1}
        <div class="li-block">
          <span class="li-h">{$t('li.week.title')}</span>
          <StackBars cols={weekCols} height={78} note={weekNote} ariaLabel={$t('li.week.title')} />
        </div>
      {/if}
    {:else}
      <p class="li-note">{$t('li.noGraph')}</p>
    {/if}

    {#if history.length > 1}
      <div class="li-block">
        <span class="li-h">{$t('li.confidence')} <em>{$t('li.changes', { n: total })}</em></span>
        <LineArea points={confPoints} min={0} max={1} ticks={[0, 0.5, 1]} color={hue} height={86}
          fmt={(v) => `${Math.round(v * 100)}%`} ref={{ value: 0.15, label: $t('li.floor') }} ariaLabel={$t('li.confidence')} />
      </div>
    {/if}

    {#if impact?.agents.length}
      <div class="li-block">
        <span class="li-h">{$t('li.usedBy')} <em>{impact.agents.length}</em></span>
        <ul class="li-agents">
          {#each impact.agents.slice(0, 6) as a (a.id)}
            <li class:own={!a.shared}>
              <span class="li-an" title={a.shared ? a.name : `${a.name} · ${$t('li.own')}`}>{#if !a.shared}<em aria-label={$t('li.own')}>★</em>{/if}{a.name || a.id.slice(0, 8)}</span>
              <span class="li-ab"><span style="width:{Math.max(3, (a.runs / maxAgentRuns) * 100)}%"></span></span>
              <span class="li-av">{a.ok}/{a.runs}</span>
            </li>
          {/each}
        </ul>
        {#if impact.agents.length > 6}<small class="li-more">{$t('li.more', { n: impact.agents.length - 6 })}</small>{/if}
      </div>
    {/if}

    {#if impact}
      <footer class="li-foot">
        {#if impact.query_ms != null}<span>{$t('li.engine', { ms: impact.query_ms.toFixed(0) })}</span>{/if}
        <button type="button" class="li-q" on:click={() => (showQuery = !showQuery)} aria-expanded={showQuery}>{$t('li.query')}</button>
      </footer>
      {#if showQuery}<pre class="li-cypher">{impact.cypher}</pre>{/if}
    {/if}
  </section>
{/if}

<style>
  .li{--hue:#9887ef;display:flex;flex-direction:column;gap:10px;padding:12px 14px;border-radius:12px;min-width:0;
    background:linear-gradient(160deg,color-mix(in srgb,var(--hue) 12%,#15161c),#15161c 70%);
    border:1px solid color-mix(in srgb,var(--hue) 34%,rgba(120,130,160,.2));box-shadow:0 10px 26px -18px var(--hue)}
  .li-loading{gap:8px}
  .sk{display:block;height:10px;border-radius:5px;background:linear-gradient(90deg,rgba(150,160,190,.08),rgba(150,160,190,.18),rgba(150,160,190,.08));background-size:200% 100%;animation:sk 1.2s linear infinite}
  .sk.w60{width:60%}.sk.tall{height:60px}
  @keyframes sk{to{background-position:-200% 0}}
  .li-head{display:flex;align-items:flex-start;justify-content:space-between;gap:10px}
  .li-who{display:flex;align-items:center;flex-wrap:wrap;gap:6px 8px;min-width:0}
  .li-title{font:700 10px 'Syne',sans-serif;letter-spacing:1.2px;text-transform:uppercase;color:#e2e5f0}
  .li-kind{display:inline-flex;align-items:center;gap:5px;padding:2px 8px;border-radius:999px;font:700 10px 'Manrope',sans-serif;
    color:color-mix(in srgb,var(--hue) 55%,white);background:color-mix(in srgb,var(--hue) 18%,transparent);border:1px solid color-mix(in srgb,var(--hue) 45%,transparent)}
  .li-kind i{width:7px;height:7px;border-radius:50%;background:var(--hue);box-shadow:0 0 8px var(--hue)}
  .li-owner{font:500 11px 'Manrope',sans-serif;color:#a4aac0}
  .li-retired{font:700 9px 'JetBrains Mono',monospace;padding:2px 6px;border-radius:4px;background:rgba(235,98,99,.16);color:#f3a0a2}
  .li-ring{position:relative;width:46px;height:46px;flex:none}
  .li-ring svg{transform:rotate(-90deg)}
  .li-ring-bg{fill:none;stroke:rgba(150,160,190,.16);stroke-width:4}
  .li-ring-fg{fill:none;stroke:var(--hue);stroke-width:4;stroke-linecap:round;transition:stroke-dashoffset .6s ease-out}
  .li-ring b{position:absolute;inset:0;display:grid;place-items:center;font:700 11px 'JetBrains Mono',monospace;color:#fff}
  .li-content{margin:0;padding:8px 11px;border-left:3px solid var(--hue);border-radius:0 8px 8px 0;background:rgba(0,0,0,.22);
    font:400 12.5px/1.55 'Manrope',sans-serif;color:#e6e9f2}
  .li-compare{display:grid;grid-template-columns:1fr 1fr;gap:8px}
  .li-side{display:flex;flex-direction:column;gap:5px;padding:9px 11px;border-radius:10px;border:1px solid rgba(150,160,190,.16);background:rgba(255,255,255,.02)}
  .li-with{border-color:color-mix(in srgb,#338ced 45%,transparent);background:color-mix(in srgb,#338ced 9%,transparent)}
  .li-side-h{font:700 10px 'Manrope',sans-serif;color:#b3b9cd;text-transform:uppercase;letter-spacing:.6px}
  .li-metric{display:flex;align-items:baseline;gap:3px;flex-wrap:wrap}
  .li-metric b{font:700 24px 'JetBrains Mono',monospace;color:#fff;font-variant-numeric:tabular-nums;line-height:1}
  .li-unit{font:600 12px 'JetBrains Mono',monospace;color:#8f96ad}
  .li-metric small{margin-left:4px;font:500 10px 'Manrope',sans-serif;color:#8f96ad}
  .li-bar{height:6px;border-radius:3px;background:rgba(150,160,190,.15);overflow:hidden}
  .li-bar span{display:block;height:100%;border-radius:3px;background:#7d849e;transition:width .5s ease-out}
  .li-with .li-bar span{background:#338ced}
  .li-side-f{font:500 10.5px 'JetBrains Mono',monospace;color:#a4aac0}
  .li-verdict{margin:0;display:flex;gap:8px;align-items:flex-start;padding:8px 11px;border-radius:9px;
    background:rgba(150,160,190,.08);border:1px solid rgba(150,160,190,.18);font:500 12px 'Manrope',sans-serif;color:#cfd4e3}
  .li-verdict > span:first-child{font-size:11px;margin-top:1px}
  .li-verdict b{display:block;color:#fff;font-weight:700}
  .li-verdict small{display:block;margin-top:2px;color:#a4aac0;font-size:11px;line-height:1.4}
  .li-verdict.up{background:rgba(0,168,136,.12);border-color:rgba(0,168,136,.4)}
  .li-verdict.up > span:first-child{color:#2fd1a9}
  .li-verdict.down{background:rgba(231,102,36,.12);border-color:rgba(231,102,36,.45)}
  .li-verdict.down > span:first-child{color:#f08a52}
  .li-block{display:flex;flex-direction:column;gap:6px;min-width:0}
  .li-h{font:700 10px 'Manrope',sans-serif;color:#b3b9cd;text-transform:uppercase;letter-spacing:.6px}
  .li-h em{margin-left:6px;font:500 10px 'JetBrains Mono',monospace;font-style:normal;color:#7d849e;text-transform:none;letter-spacing:0}
  .li-agents{list-style:none;margin:0;padding:0;display:flex;flex-direction:column;gap:4px}
  .li-agents li{display:grid;grid-template-columns:minmax(0,46%) 1fr auto;align-items:center;gap:8px}
  .li-an{font:500 11.5px 'Manrope',sans-serif;color:#dfe3ee;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .li-an em{margin-right:5px;font:700 9px 'JetBrains Mono',monospace;font-style:normal;color:color-mix(in srgb,var(--hue) 60%,white)}
  .li-ab{height:8px;border-radius:4px;background:rgba(150,160,190,.12);overflow:hidden}
  .li-ab span{display:block;height:100%;border-radius:4px;background:#338ced}
  .li-agents li.own .li-ab span{background:var(--hue)}
  .li-av{font:600 10.5px 'JetBrains Mono',monospace;color:#cfd4e3;font-variant-numeric:tabular-nums}
  .li-more{font:500 10px 'Manrope',sans-serif;color:#8f96ad}
  .li-note{margin:0;font:400 11px 'Manrope',sans-serif;color:#8f96ad}
  .li-foot{display:flex;justify-content:space-between;align-items:center;font:500 10px 'JetBrains Mono',monospace;color:#8f96ad}
  .li-q{background:none;border:1px solid rgba(150,160,190,.35);color:#cfd4e3;border-radius:5px;padding:2px 8px;font:600 10px 'JetBrains Mono',monospace;cursor:pointer}
  .li-q:hover{background:rgba(150,160,190,.12)}
  .li-q:focus-visible{outline:2px solid #9887ef;outline-offset:2px}
  .li-cypher{margin:0;padding:8px;border-radius:6px;background:rgba(0,0,0,.35);font:400 10px/1.5 'JetBrains Mono',monospace;color:#cfd3e2;white-space:pre-wrap;overflow-x:auto}
  @media (max-width:420px){ .li-compare{grid-template-columns:1fr} }
  @media (prefers-reduced-motion: reduce){ .sk{animation:none} .li-ring-fg,.li-bar span{transition:none} }
</style>
