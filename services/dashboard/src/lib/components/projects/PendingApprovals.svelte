<script lang="ts">
  /*
    «Esperan tu OK» for one project: the drafts waiting in Aprobaciones, grouped
    by what they are and which office made them, with an example, what
    approving does (a mail goes out for real; a site change becomes a request
    to Development) and one button that opens Aprobaciones already filtered to
    that group. The bare number in the list ("17 por aprobar") said none of it.
  */
  import { goto } from '$app/navigation';
  import { apiFetchRaw } from '$lib/api.js';
  import { t } from '$lib/i18n';

  export let projectId: string;
  /** The project's offices, to name who made each draft. */
  export let offices: Array<{ flow_id: string; name: string }> = [];

  type Item = { id: string; channel: string; flow_id: string; payload: string | Record<string, unknown>; created_at: string };
  let items: Item[] = [];
  let loadedFor = '';

  async function load(id: string) {
    try {
      const r = await apiFetchRaw(`/api/outbox?status=draft&project_id=${encodeURIComponent(id)}`);
      if (!r.ok || id !== projectId) return;
      items = ((await r.json()).items ?? []) as Item[];
    } catch { /* the panel just stays hidden */ }
  }
  $: if (projectId && projectId !== loadedFor) { loadedFor = projectId; items = []; void load(projectId); }

  // What each kind is, in plain words, and what approving it does.
  // The channels with wording of their own (`projects.pa.kind.<channel>.*`) and their icon.
  const KIND_ICON: Record<string, string> = {
    email: '✉', email_campaign: '✉', web_change: '◇', x_post: '✦', linkedin_post: '✦', tiktok_post: '▶', reddit_post: '✦', whatsapp: '✆',
  };
  $: kind = (c: string, n: number) => KIND_ICON[c]
    ? { icon: KIND_ICON[c], count: $t(`projects.pa.kind.${c}.${n === 1 ? 'one' : 'other'}`, { n }), does: $t(`projects.pa.kind.${c}.does`) }
    : { icon: '•', count: $t('projects.pa.kind.default.count', { n, kind: c.replace(/_/g, ' ') }), does: $t('projects.pa.kind.default.does') };
  const office = (flow: string) => offices.find((o) => o.flow_id === flow)?.name ?? '';
  const parse = (p: Item['payload']): Record<string, any> => { if (typeof p !== 'string') return p ?? {}; try { return JSON.parse(p); } catch { return {}; } };
  $: sample = (it: Item) => {
    const p = parse(it.payload);
    const to = Array.isArray(p.to) ? p.to[0] : p.to;
    const what = p.subject || p.title || (typeof p.text === 'string' ? p.text.slice(0, 80) : '');
    if (what && to) return $t('projects.pa.sample.to', { what: `«${what}»`, to });
    return what ? `«${what}»` : to ? $t('projects.pa.sample.to_only', { to }) : '';
  };

  $: groups = Object.values(items.reduce((acc, it) => {
    const k = `${it.channel}|${it.flow_id}`;
    (acc[k] ??= { channel: it.channel, flow: it.flow_id, items: [] as Item[] }).items.push(it);
    return acc;
  }, {} as Record<string, { channel: string; flow: string; items: Item[] }>)).sort((a, b) => b.items.length - a.items.length);

  const review = (channel: string) => goto(`/inbox?kind=approve&project=${encodeURIComponent(projectId)}&channel=${encodeURIComponent(channel)}`);
</script>

{#if groups.length}
  <section class="pa" aria-label={$t('projects.pa.aria')}>
    <header>
      <h3>{$t('projects.pa.title')} <span class="n">{items.length}</span></h3>
      <p>{$t('projects.pa.sub')}</p>
    </header>
    <ul>
      {#each groups as g (g.channel + g.flow)}
        {@const k = kind(g.channel, g.items.length)}
        <li class="ch-{g.channel}">
          <span class="ic" aria-hidden="true">{k.icon}</span>
          <span class="what">
            <b>{k.count}{#if office(g.flow)}{' '}<i>{$t('projects.pa.from_office', { office: office(g.flow) })}</i>{/if}</b>
            <small title={sample(g.items[0])}>{g.items.length > 1 ? $t('projects.pa.sample.more', { sample: sample(g.items[0]), n: g.items.length - 1 }) : sample(g.items[0])}</small>
            <small class="does">{k.does}</small>
          </span>
          <button class="go" on:click={() => review(g.channel)}>{$t(g.items.length === 1 ? 'projects.pa.review.one' : 'projects.pa.review.many')}</button>
        </li>
      {/each}
    </ul>
  </section>
{/if}

<style>
  .pa { margin: 0 0 8px; padding: 8px 10px; border-radius: 14px; border: 1px solid rgba(251, 191, 36, 0.45);
    background: linear-gradient(160deg, rgba(251, 191, 36, 0.1), transparent 70%); }
  header { display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; margin-bottom: 8px; }
  h3 { margin: 0; font-size: 14px; font-weight: 700; color: #fde68a; display: flex; align-items: center; gap: 8px; }
  .n { font-size: 12px; font-weight: 800; color: #1b1302; background: #fbbf24; border-radius: 999px; padding: 1px 8px; }
  header p { margin: 0; font-size: 12.5px; color: var(--text-2); }
  ul { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
  li { --c: #fbbf24; display: flex; align-items: center; gap: 12px; padding: 8px 10px; border-radius: 10px;
    background: color-mix(in srgb, var(--c) 6%, var(--surface-1)); border: 1px solid color-mix(in srgb, var(--c) 30%, var(--border)); }
  li.ch-email, li.ch-email_campaign { --c: #f472b6; }
  li.ch-web_change { --c: #60a5fa; }
  .ic { flex: none; width: 30px; height: 30px; border-radius: 9px; display: grid; place-items: center; font-size: 14px;
    color: color-mix(in srgb, var(--c) 80%, white); background: color-mix(in srgb, var(--c) 18%, transparent); border: 1px solid color-mix(in srgb, var(--c) 45%, transparent); }
  .what { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
  .what b { font-size: 13.5px; color: var(--text-1); }
  .what i { font-style: normal; font-weight: 500; color: var(--text-2); }
  .what small { font-size: 12px; color: var(--text-2); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .what .does { color: color-mix(in srgb, var(--c) 55%, var(--text-2)); }
  .go { flex: none; min-height: 34px; padding: 0 14px; border-radius: 10px; border: 0; cursor: pointer; font: 700 12.5px/1 var(--font-body);
    color: #120a02; background: var(--c); box-shadow: 0 8px 18px -12px var(--c); transition: transform 100ms, filter 150ms; }
  .go:hover { filter: brightness(1.08); }
  .go:active { transform: translateY(1px); }
  .go:focus-visible { outline: 2px solid var(--c); outline-offset: 2px; }
  @media (max-width: 720px) { li { flex-wrap: wrap; } .go { width: 100%; } }
</style>
