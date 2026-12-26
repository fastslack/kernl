<script lang="ts">
  // The detail panel of a suggestion: everything known about it, seen whole and decided on the spot — the same panel
  // Growth opens on its proposals. A fixed head (where it comes from, the full title, its state), a body that scrolls
  // on its own (why it is suggested, the mail itself, the other suggestions of that sender, the data), and the actions
  // — in a rail beside the body when the panel is wide, at its foot when narrow — main one first, the destructive last.
  import { createEventDispatcher, tick } from 'svelte';
  import { fly } from 'svelte/transition';
  import type { Translate } from '$shared/i18n';

  export let open = false;
  export let detail: any = null;      // { task, origin, related } from tasks.detail
  export let loading = false;
  export let busy = false;
  export let position = '';           // "3 / 27"
  export let t: Translate;
  export let fmtDue: (d: string) => string;
  export let ago: (iso: string) => string;
  export let locale = 'es';

  const dispatch = createEventDispatcher<{
    close: void; accept: { start: boolean }; dismiss: void; priority: string; due: string; open: string; prev: void; next: void;
  }>();

  const HUE = { cyan: '#22D3EE', violet: '#A78BFA', pink: '#F472B6', gold: '#FBBF24', emerald: '#34D399', sky: '#60A5FA', orange: '#FB923C', lime: '#A3E635', red: '#F43F5E', slate: '#94A3B8' };
  const PRIORITY_HUE: Record<string, string> = { urgent: HUE.red, high: HUE.orange, medium: HUE.gold, low: HUE.slate };
  const URGENCY_HUE: Record<string, string> = { high: HUE.red, urgent: HUE.red, medium: HUE.gold, low: HUE.slate };
  const PRIORITIES = ['urgent', 'high', 'medium', 'low'];

  let panel: HTMLElement;
  let pw = 900;
  let top = 0;
  let tab: 'detail' | 'design' = 'detail';
  let showAll = false;
  let shownId = '';

  $: task = detail?.task ?? null;
  $: o = detail?.origin ?? null;
  $: mail = o?.kind === 'mail' ? o : null;
  $: office = o?.kind === 'office' ? o : null;
  $: related = (detail?.related ?? []) as any[];
  $: hue = office ? HUE.gold : HUE.violet;
  $: layout = pw >= 760 ? 'rail' : 'foot';
  $: text = mail?.text ?? '';
  $: longText = text.length > 1200 || text.split('\n').length > 16;
  $: late = !!task?.due_date && task.due_date < new Date().toISOString().slice(0, 10);

  // A new suggestion: back to its details, measured under the dashboard bar, focus on the panel.
  $: if (open && task && task.id !== shownId) {
    shownId = task.id; tab = 'detail'; showAll = false;
    top = Math.max(0, Math.round(document.querySelector('.tk')?.getBoundingClientRect().top ?? 0));
    void tick().then(() => panel?.focus());
  }
  $: if (!open) shownId = '';

  const fmtDate = (iso: string) => {
    if (!iso) return '';
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? iso : d.toLocaleString(locale, { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  };
  const close = () => dispatch('close');
  function onKey(e: KeyboardEvent) {
    if (!open) return;
    const typing = (e.target as HTMLElement)?.closest?.('input, textarea, select');
    if (e.key === 'Escape') close();
    else if (!typing && (e.key === 'ArrowDown' || e.key === 'j')) { e.preventDefault(); dispatch('next'); }
    else if (!typing && (e.key === 'ArrowUp' || e.key === 'k')) { e.preventDefault(); dispatch('prev'); }
  }
</script>

<svelte:window on:keydown={onKey} />

{#if open}
  <div class="veil" style="top: {top}px" on:click={close} aria-hidden="true"></div>
  <aside class="dp" style="--hue: {hue}; top: {top}px" role="dialog" aria-modal="true" aria-label={task?.title ?? t('suggest.title')} tabindex="-1"
    bind:this={panel} bind:clientWidth={pw} transition:fly={{ x: 24, duration: 200 }}>
    <header class="head">
      <div class="crumbs">
        <span class="glyph" aria-hidden="true">{office ? '◆' : '✉'}</span>
        <span class="crumb-t">
          <b>{t('header.title')}</b>
          <span>{t('drawer.kind')}</span>
        </span>
        {#if position}
          <span class="dp-nav">
            <button class="x" on:click={() => dispatch('prev')} aria-label={t('drawer.prev')} title="{t('drawer.prev')} (↑)">
              <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path d="M6 15l6-6 6 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" /></svg>
            </button>
            <span class="pos">{position}</span>
            <button class="x" on:click={() => dispatch('next')} aria-label={t('drawer.next')} title="{t('drawer.next')} (↓)">
              <svg viewBox="0 0 24 24" width="15" height="15" aria-hidden="true"><path d="M6 9l6 6 6-6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" /></svg>
            </button>
          </span>
        {/if}
        <button class="x" on:click={close} aria-label={t('drawer.close')} title="{t('drawer.close')} (Esc)">
          <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2" stroke-linecap="round" /></svg>
        </button>
      </div>
      {#if task}
        <h2 class="title">{task.title}</h2>
        <div class="pills">
          <span class="pill state" style="--c: {hue}"><i aria-hidden="true"></i>{t('drawer.kind')}</span>
          {#if mail}<span class="pill" style="--c: {HUE.sky}">{t('source.mail')}</span>{/if}
          {#if office}<span class="pill" style="--c: {HUE.gold}">{t('source.office')}</span>{/if}
          <span class="pill" style="--c: {PRIORITY_HUE[task.priority] ?? HUE.slate}">{t('priority.' + task.priority)}</span>
          {#if task.due_date}<span class="pill" style="--c: {late ? HUE.red : HUE.cyan}">{late ? t('drawer.overdue') : t('drawer.due')} {fmtDue(task.due_date)}</span>{/if}
          {#if mail?.urgency}<span class="pill" style="--c: {URGENCY_HUE[mail.urgency] ?? HUE.slate}">{t('drawer.urgency')}: {t('drawer.urgency.' + mail.urgency)}</span>{/if}
          {#if mail?.attachments}<span class="pill" style="--c: {HUE.lime}">{t('drawer.attachments')}</span>{/if}
        </div>
        {#if mail?.html}
          <div class="tabs" role="tablist">
            <button role="tab" aria-selected={tab === 'detail'} class:on={tab === 'detail'} on:click={() => (tab = 'detail')}>{t('drawer.tab.detail')}</button>
            <button role="tab" aria-selected={tab === 'design'} class:on={tab === 'design'} on:click={() => (tab = 'design')}>{t('drawer.tab.design')}</button>
          </div>
        {/if}
      {/if}
    </header>

    <div class="grid {layout}">
      <div class="body" class:design={tab === 'design'}>
        {#if loading}
          <p class="muted">{t('state.loading')}</p>
        {:else if task}
          {#if tab === 'design' && mail?.html}
            <div class="frame"><iframe title={mail.subject} sandbox="" srcdoc={mail.html}></iframe></div>
          {:else}
            {#if mail}
              <section class="lead">
                <p class="impact">{t('drawer.lead', { from: mail.from_name || mail.from || t('drawer.lead.someone') })}{' '}{#if mail.subject}<b>«{mail.subject}»</b>{/if}{mail.evidence ? ' ' + t('drawer.lead.found') : ''}</p>
                {#if mail.evidence}<blockquote class="quote">“{mail.evidence}”</blockquote>{/if}
                <p class="impact">{task.due_date ? t('drawer.lead.due', { due: fmtDue(task.due_date) }) : t('drawer.lead.nodue')}</p>
                <p class="ask">{t('drawer.ask')}</p>
              </section>
              {#if mail.summary}
                <section><h3>{t('drawer.summary')}</h3><p class="impact">{mail.summary}</p></section>
              {/if}
            {/if}

            {#if mail}
              <section>
                <h3>{t('drawer.mail')}</h3>
                <div class="mail-head">
                  {#if mail.from || mail.from_name}<div><span>{t('drawer.from')}</span><b>{mail.from_name || mail.from}</b>{#if mail.from_name && mail.from}<i>{mail.from}</i>{/if}</div>{/if}
                  {#if mail.to}<div><span>{t('drawer.to')}</span><i>{mail.to}</i></div>{/if}
                  {#if mail.subject}<div><span>{t('drawer.subject')}</span><b>{mail.subject}</b></div>{/if}
                  {#if mail.date}<div><span>{t('drawer.date')}</span><i>{fmtDate(mail.date)}</i></div>{/if}
                </div>
                {#if text}
                  <div class="propose"><pre class="text" class:clamp={longText && !showAll}>{text}</pre></div>
                  {#if longText}<button class="link" on:click={() => (showAll = !showAll)}>{showAll ? t('drawer.less') : t('drawer.more')}</button>{/if}
                {:else}
                  <p class="muted">{t('drawer.mail.gone')}</p>
                {/if}
              </section>
            {/if}

            {#if office}
              <section>
                <h3>{t('drawer.question')}</h3>
                <div class="propose"><pre class="text">{office.question}</pre></div>
                {#if office.context}<p class="impact">{office.context}</p>{/if}
                {#if office.answer}<p class="impact"><b>{t('drawer.answer')}:</b> {office.answer}{office.note ? ` — ${office.note}` : ''}</p>{/if}
                <a class="link" href="/agents-flow">{t('drawer.office.open')} →</a>
              </section>
            {/if}

            {#if !mail && !office && task.description}
              <section><h3>{t('drawer.description')}</h3><div class="propose"><pre class="text">{task.description}</pre></div></section>
            {/if}

            {#if related.length}
              <section>
                <h3>{t('drawer.related')}<small>{related.length}</small></h3>
                <div class="rows">
                  {#each related as r (r.id)}
                    <button class="row" style="--c: {HUE.violet}" on:click={() => dispatch('open', r.id)}>
                      <span class="ico" aria-hidden="true">✉</span>
                      <span class="rt"><b>{r.title}</b><small>{r.due_date ? `${t('drawer.due')} ${fmtDue(r.due_date)} · ` : ''}{ago(r.created_at)}</small></span>
                      <span class="go" aria-hidden="true">→</span>
                    </button>
                  {/each}
                </div>
              </section>
            {/if}

            <section>
              <h3>{t('drawer.data')}</h3>
              <dl class="props">
                <div><dt>{t('drawer.created')}</dt><dd>{fmtDate(task.created_at)} · {ago(task.created_at)}</dd></div>
                {#if task.due_date}<div><dt>{t('field.due')}</dt><dd>{fmtDue(task.due_date)}</dd></div>{/if}
                <div><dt>{t('field.priority')}</dt><dd>{t('priority.' + task.priority)}</dd></div>
                {#if mail}<div><dt>{t('drawer.inbox')}</dt><dd>{mail.in_inbox ? t('drawer.inbox.yes') : t('drawer.inbox.no')}</dd></div>{/if}
                {#if task.context}<div><dt>{t('field.context')}</dt><dd>{task.context}</dd></div>{/if}
              </dl>
            </section>
          {/if}
        {/if}
      </div>

      {#if task}
        <div class="side">
          <div class="acts">
            <button class="act primary" disabled={busy} on:click={() => dispatch('accept', { start: false })}>
              <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M3 8.5l3.2 3.2L13 4.8" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" /></svg>
              {t('drawer.accept')}
            </button>
            <p class="hint">{t('drawer.accept.hint')}</p>

            <span class="gl sep">{t('drawer.adjust')}</span>
            <div class="grp">
              <span class="gl">{t('field.priority')}</span>
              <div class="seg">
                {#each PRIORITIES as p}
                  <button class:on={task.priority === p} style="--tone: {PRIORITY_HUE[p]}" disabled={busy} on:click={() => dispatch('priority', p)}>{t('priority.' + p)}</button>
                {/each}
              </div>
            </div>
            <label class="grp">
              <span class="gl">{t('field.due')}</span>
              <input class="in" type="date" value={task.due_date ?? ''} disabled={busy} on:change={(e) => dispatch('due', e.currentTarget.value)} />
            </label>

            <button class="act danger" disabled={busy} on:click={() => dispatch('dismiss')}>{t('drawer.dismiss')}</button>
          </div>
        </div>
      {/if}
    </div>
  </aside>
{/if}

<style>
  .veil { position: fixed; left: 0; right: 0; bottom: 0; z-index: 1000; background: rgba(4, 6, 12, 0.5); }
  .dp { position: fixed; right: 0; bottom: 0; z-index: 1001; width: min(900px, 72vw); min-width: min(560px, 100vw); display: flex; flex-direction: column;
    background: linear-gradient(180deg, #10131f, #0b0d16 40%); border-left: 1px solid rgba(120, 130, 160, 0.18); box-shadow: -24px 0 60px -20px rgba(0, 0, 0, 0.8); outline: none; }
  .dp::before { content: ''; position: absolute; inset: 0 auto 0 0; width: 2px; background: linear-gradient(180deg, var(--hue), transparent 70%); opacity: 0.8; pointer-events: none; }

  .head { flex: none; padding: 14px 20px 12px; border-bottom: 1px solid rgba(120, 130, 160, 0.14);
    background: radial-gradient(120% 140% at 0% 0%, color-mix(in srgb, var(--hue) 12%, transparent), transparent 60%); }
  .crumbs { display: flex; align-items: center; gap: 10px; min-width: 0; }
  .glyph { width: 40px; height: 40px; border-radius: 12px; display: grid; place-items: center; flex: none; font: 800 15px var(--font-display); color: color-mix(in srgb, var(--hue) 60%, white); background: color-mix(in srgb, var(--hue) 22%, var(--surface-2, #1E2024)); box-shadow: 0 0 14px -4px var(--hue), inset 0 0 0 1px color-mix(in srgb, var(--hue) 40%, transparent); }
  .crumb-t { flex: 1 1 auto; min-width: 0; display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 8px; font: 700 10px/1.4 var(--font-display); letter-spacing: 0.14em; text-transform: uppercase; color: var(--gold, #D4A84B); }
  .crumb-t b { color: var(--gold, #D4A84B); font-weight: 700; }
  .crumb-t span::before { content: '·'; margin-right: 8px; color: color-mix(in srgb, var(--gold, #D4A84B) 50%, transparent); }
  .crumb-t .sub { overflow-wrap: anywhere; color: var(--text-3, #858A95); letter-spacing: 0.04em; text-transform: none; font-size: 11px; }
  .dp-nav { display: flex; flex-direction: row; align-items: center; gap: 4px; flex: none; }
  .pos { font: 600 11px var(--font-mono); color: #8a8fa8; min-width: 44px; text-align: center; }
  .x { width: 34px; height: 34px; flex: none; display: grid; place-items: center; border-radius: 9px; border: 1px solid rgba(120, 130, 160, 0.2); background: none; color: #b8bccb; cursor: pointer; }
  .x:hover { background: rgba(255, 255, 255, 0.06); color: #fff; }
  .x:focus-visible, button:focus-visible, input:focus-visible { outline: 2px solid #22d3ee; outline-offset: 2px; }
  .title { margin: 10px 0 0; font: 700 21px/1.25 var(--font-display); letter-spacing: -0.02em; overflow-wrap: anywhere; background: linear-gradient(90deg, #FBBF24, #F472B6 50%, #A78BFA); -webkit-background-clip: text; background-clip: text; color: transparent; display: -webkit-box; -webkit-line-clamp: 4; line-clamp: 4; -webkit-box-orient: vertical; overflow: hidden; }
  .pills { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 9px; }
  .pill { display: inline-flex; align-items: center; gap: 5px; height: 22px; padding: 0 9px; border-radius: 999px; white-space: nowrap; font: 800 9.5px var(--font-display); text-transform: uppercase; letter-spacing: 0.05em; color: color-mix(in srgb, var(--c) 72%, white); background: color-mix(in srgb, var(--c) 16%, transparent); border: 1px solid color-mix(in srgb, var(--c) 42%, transparent); }
  .pill i { width: 6px; height: 6px; border-radius: 50%; background: var(--c); box-shadow: 0 0 8px var(--c); }
  .tabs { display: inline-flex; gap: 2px; padding: 3px; margin-top: 12px; border-radius: 10px; background: color-mix(in srgb, var(--surface-1, #17181B) 70%, #000); border: 1px solid var(--border, #2B2E34); }
  .tabs button { height: 28px; padding: 0 11px; border: 0; border-radius: 7px; background: transparent; color: var(--text-2, #B1B4BC); font: 600 12px var(--font-display); cursor: pointer; }
  .tabs button.on { color: var(--text-1, #F0F0ED); background: linear-gradient(180deg, color-mix(in srgb, var(--gold, #D4A84B) 22%, var(--surface-2, #1E2024)), color-mix(in srgb, var(--gold, #D4A84B) 10%, var(--surface-2, #1E2024))); box-shadow: inset 0 -2px 0 var(--gold, #D4A84B); }

  .grid { flex: 1; min-height: 0; display: grid; }
  .grid.rail { grid-template-columns: minmax(0, 1fr) 252px; }
  .grid.foot { grid-template-rows: minmax(0, 1fr) auto; }
  .body { min-height: 0; overflow-y: auto; padding: 16px 20px 24px; display: flex; flex-direction: column; gap: 20px; scrollbar-width: thin; }
  .body.design { padding: 12px; }
  .side { min-height: 0; overflow-y: auto; padding: 16px; scrollbar-width: thin; }
  .rail .side { border-left: 1px solid rgba(120, 130, 160, 0.12); background: rgba(255, 255, 255, 0.012); }
  .foot .side { border-top: 1px solid rgba(120, 130, 160, 0.14); padding: 10px 16px 12px; max-height: 44vh; }

  section { display: flex; flex-direction: column; gap: 9px; }
  h3 { margin: 0; display: flex; align-items: center; gap: 8px; font: 800 11px var(--font-display); letter-spacing: 0.08em; text-transform: uppercase; color: var(--text-2, #B1B4BC); }
  h3::before { content: ''; flex: none; width: 3px; height: 12px; border-radius: 2px; background: linear-gradient(#FBBF24, #F472B6 50%, #A78BFA); }
  h3 small { font: 600 10.5px var(--font-mono); color: #5d6276; letter-spacing: 0; }
  .muted { margin: 0; color: #8a8fa8; font: 500 12.5px var(--font-display); }
  .quote { margin: 0; padding: 8px 14px; border-left: 3px solid var(--hue); border-radius: 0 10px 10px 0; font: italic 500 14px/1.6 var(--font-display); color: #e4e7f0; background: color-mix(in srgb, var(--hue) 8%, transparent); overflow-wrap: anywhere; }
  .impact { margin: 0; font: 400 14px/1.68 var(--font-display); color: #c9cdd9; overflow-wrap: anywhere; }
  .propose { padding: 10px 14px; border-radius: 10px; border-left: 3px solid var(--hue); background: color-mix(in srgb, var(--hue) 6%, rgba(255, 255, 255, 0.02)); }
  .text { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; font: 400 13.5px/1.65 var(--font-display); color: #c9cdd9; }
  .text.clamp { max-height: 20em; overflow: hidden; -webkit-mask-image: linear-gradient(180deg, #000 72%, transparent); mask-image: linear-gradient(180deg, #000 72%, transparent); }
  .link { align-self: flex-start; padding: 0; border: 0; background: none; color: #22d3ee; font: 700 12px var(--font-display); cursor: pointer; text-decoration: none; }
  .link:hover { text-decoration: underline; }

  .mail-head { display: flex; flex-direction: column; gap: 3px; padding: 10px 12px; border-radius: 10px; background: rgba(255, 255, 255, 0.025); border: 1px solid rgba(120, 130, 160, 0.14); }
  .mail-head div { display: flex; gap: 8px; align-items: baseline; min-width: 0; font: 500 12.5px var(--font-display); flex-wrap: wrap; }
  .mail-head span { flex: none; width: 64px; color: #8a8fa8; font-size: 11px; }
  .mail-head b { color: #f0f2f7; font-weight: 600; overflow-wrap: anywhere; }
  .mail-head i { font-style: normal; color: #a0a5b8; overflow-wrap: anywhere; }

  .rows { display: grid; gap: 6px; }
  .row { display: flex; align-items: center; gap: 10px; min-height: 44px; padding: 7px 10px; border-radius: 10px; cursor: pointer; text-align: left; min-width: 0; color: #dde0ea;
    background: rgba(255, 255, 255, 0.025); border: 1px solid rgba(120, 130, 160, 0.14); }
  .row:hover { background: color-mix(in srgb, var(--c) 10%, transparent); border-color: color-mix(in srgb, var(--c) 45%, transparent); }
  .ico { width: 28px; height: 28px; border-radius: 8px; display: grid; place-items: center; flex: none; font: 600 12px var(--font-mono); color: var(--c);
    background: color-mix(in srgb, var(--c) 12%, transparent); border: 1px solid color-mix(in srgb, var(--c) 32%, transparent); }
  .rt { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 1px; }
  .rt b { font: 600 12.5px/1.3 var(--font-display); color: #f0f2f7; overflow-wrap: anywhere; }
  .rt small { font: 500 10.5px var(--font-mono); color: #8a8fa8; overflow-wrap: anywhere; }
  .go { color: #6a6f82; } .row:hover .go { color: var(--c); }

  .props { margin: 0; display: grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); gap: 1px; border-radius: 10px; overflow: hidden; background: rgba(120, 130, 160, 0.12); }
  .props div { padding: 8px 12px; background: #0d1019; min-width: 0; }
  .props dt { font: 700 10px var(--font-display); letter-spacing: 0.08em; text-transform: uppercase; color: #6d7285; }
  .props dd { margin: 2px 0 0; font: 600 12.5px/1.4 var(--font-display); color: #e4e7f0; overflow-wrap: anywhere; }

  .frame { height: 100%; min-height: 360px; display: flex; border-radius: 10px; background: #e9edf3; overflow: hidden; }
  .frame iframe { width: 100%; height: 100%; border: 0; background: #fff; }

  /* actions: the main one first, the destructive last */
  .acts { display: flex; flex-direction: column; gap: 8px; }
  .foot .acts { display: grid; grid-template-columns: 1fr 1fr; }
  .foot .hint, .foot .grp, .foot .gl, .foot .act.primary { grid-column: span 2; }
  .act { display: flex; align-items: center; justify-content: center; gap: 7px; min-height: 40px; padding: 0 12px; border-radius: 10px; cursor: pointer;
    font: 700 12.5px var(--font-display); color: #dde0ea; background: rgba(255, 255, 255, 0.03); border: 1px solid rgba(120, 130, 160, 0.25); transition: transform .15s, box-shadow .2s, border-color .2s; }
  .act:hover:not(:disabled) { transform: translateY(-1px); border-color: rgba(34, 211, 238, 0.5); }
  .act.primary { color: #06202a; border-color: transparent; background: linear-gradient(90deg, #34D399, #22D3EE); }
  .act.primary:hover:not(:disabled) { box-shadow: 0 10px 22px -14px #22D3EE; }
  .act.danger { margin-top: 10px; color: #fda4af; border-color: rgba(244, 63, 94, 0.35); background: rgba(244, 63, 94, 0.06); }
  .foot .act.danger { margin-top: 0; grid-column: span 2; }
  .act.danger:hover:not(:disabled) { border-color: #F43F5E; box-shadow: 0 10px 22px -16px #F43F5E; }
  .act:disabled { opacity: .45; cursor: default; }
  .lead { gap: 8px; padding: 12px 14px; border-radius: 12px; background: color-mix(in srgb, var(--hue) 7%, rgba(255, 255, 255, 0.02)); border: 1px solid color-mix(in srgb, var(--hue) 28%, transparent); }
  .lead b { color: #f0f2f7; font-weight: 600; }
  .ask { margin: 2px 0 0; font: 700 14px var(--font-display); color: #a5f3fc; }
  .gl.sep { margin-top: 8px; padding-top: 10px; border-top: 1px solid rgba(120, 130, 160, 0.14); }
  .hint { margin: -2px 0 4px; font: 500 11px/1.45 var(--font-display); color: #7d8296; }
  .grp { display: flex; flex-direction: column; gap: 5px; }
  .gl { font: 800 9.5px var(--font-display); text-transform: uppercase; letter-spacing: .06em; color: #6d7285; }
  .seg { display: flex; flex-wrap: wrap; gap: 4px; }
  .seg button { font: 700 10.5px var(--font-display); padding: 4px 9px; border-radius: 999px; cursor: pointer; color: #a0a5b8; background: transparent; border: 1px solid rgba(120, 130, 160, 0.25); }
  .seg button.on, .seg button:hover:not(:disabled) { color: color-mix(in srgb, var(--tone) 70%, white); background: color-mix(in srgb, var(--tone) 18%, transparent); border-color: color-mix(in srgb, var(--tone) 50%, transparent); }
  .in { background: rgba(15, 18, 30, 0.9); color: #e2e6f5; border: 1px solid rgba(120, 130, 160, 0.28); border-radius: 8px; padding: 6px 9px; font: 500 12.5px var(--font-display); color-scheme: dark; }
  @media (prefers-reduced-motion: reduce) { .act, .act:hover:not(:disabled) { transition: none; transform: none; } }
</style>
