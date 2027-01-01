<script lang="ts">
  /*
    One draft of the outbox, whole: who asks, what, and where it goes. Where it goes is one choice, shown as cards: the
    channel's own destinations (an issue, an office, by hand — the draft's `choice`) or its plain send, and «another
    office or project» (the hand-off, to any office for any project). The main button does what the chosen card says;
    reject, schedule and a test copy sit beside it. Below, the draft as it would go out (rendered, editable, or the
    designed mail). The Bandeja mounts it keyed by the draft, so its state starts over with each one.
    Keys: A does the main action (twice: it is final) · P schedule · R reject · 1–9 pick a card · O another office.
  */
  import { createEventDispatcher, onDestroy } from 'svelte';
  import { apiFetchRaw, readApiError } from '$lib/api.js';
  import { confirm as confirmDialog } from '$shared/feedback';
  import { formatMd } from '$lib/chat-md.js';
  import { t, locale } from '$lib/i18n/index.js';
  import SendTo from '$shared/send-to/SendTo.svelte';
  import Title from '$lib/inbox/Title.svelte';
  import WhereTags from '$lib/inbox/Where.svelte';
  import { whereOfDraft } from '$lib/inbox/where.js';
  import { officeTargets, orderTargets, type SendTarget } from '$shared/send-to/targets.js';
  import TrackSteps from './TrackSteps.svelte';
  import { issueOf } from './track.js';
  import type { Follow, Opener, SentTo, Unsaved } from './open.js';
  import { isTemplated, isRehearsal, editedPayload, previewDoc } from './review.js';
  import { glance, hasOwnText, bodyOf, ago, fmtDate, initials, intentLabel, CHANNEL_HUE, type OutboxItem, type OutboxProject } from './view.js';
  import { destinationsOf, defaultDest, draftTargets, HANDOFF_ID, primaryLabel, isConfidential, officeRoute, officeFlows, issueOffice, withNote, type Dest, type OfficeFlow } from './destinations.js';

  export let item: OutboxItem;
  export let projects: OutboxProject[] = [];
  export let agentName = '';
  export let hue = '#22D3EE';

  /** The decision on this draft that the server has not answered yet, in words; empty when there is none. */
  export let working = '';
  /** What a decision that failed left behind. */
  export let unsaved: Unsaved | null = null;

  // A decision can outlive this component: `start` lets the page move on, and `done` or `fail` names its draft.
  const dispatch = createEventDispatcher<{ start: { id: string; label: string }; done: { id: string; notice: string; sent?: SentTo }; fail: { id: string; title: string; unsaved: Unsaved }; changed: void }>();

  $: REASONS = [$t('inbox.reason.tone'), $t('inbox.reason.fact'), $t('inbox.reason.promise'), $t('inbox.reason.timing'), $t('inbox.reason.long')];
  // A failed send is dropped for what happened around it, not for what it says: the agent learns nothing from these.
  $: DISCARD_REASONS = [$t('inbox.discard_reason.solved'), $t('inbox.discard_reason.unneeded'), $t('inbox.discard_reason.self'), $t('inbox.discard_reason.duplicate')];

  let error = unsaved?.error ?? '';
  let notice = '';
  let busy = false;
  const textKey = (it: OutboxItem): 'text' | 'body' => (typeof it.payload.text === 'string' || typeof it.payload.body !== 'string' ? 'text' : 'body');
  let text = unsaved?.dirty ? unsaved.text : String(item.payload[textKey(item)] ?? '');
  let dirty = unsaved?.dirty ?? false;
  let editing = false;
  let view: 'design' | 'phone' | 'text' = 'design';
  let rejecting = unsaved?.rejecting ?? false;
  let rejectNote = unsaved?.rejectNote ?? '';
  let handFlow = unsaved?.handFlow ?? '';
  /** What the operator adds for whoever receives it. */
  let sendNote = unsaved?.sendNote ?? '';
  let handProject = unsaved?.handProject ?? item.project_id ?? '';
  export let flows: OfficeFlow[] = [];
  /** Where the sent request is and who has it; null when there is nothing to follow. */
  export let follow: Follow | null = null;
  /** Opens the page's side panels (agent, office, project). */
  export let open: Opener;
  let scheduling = false;
  let scheduleAt = '';
  let testTo = '';
  try { testTo = localStorage.getItem('outbox.testTo') ?? ''; } catch { /* storage off */ }
  if (!testTo && typeof item.payload.test_of === 'string' && Array.isArray(item.payload.to)) testTo = String(item.payload.to[0] ?? '');
  // "A" sends publicly, so the shortcut arms on the first press and only fires on a second press within a few seconds.
  let sendArmed = false;
  let armTimer: ReturnType<typeof setTimeout> | undefined;
  const disarm = () => { sendArmed = false; clearTimeout(armTimer); };
  onDestroy(disarm);

  $: g = glance(item, agentName, $t);
  $: actionable = !working && (item.status === 'draft' || item.status === 'failed');
  $: viaIssue = issueOffice(item, flows, projects);
  $: issue = issueOf(item.sent_ref);
  $: dests = destinationsOf(item, g.intent, g.ch.kind, $t, viaIssue, flows);
  // The chosen card: the draft's own choice until the operator picks another one.
  let destId = unsaved?.destId ?? '';
  /** The operator (or the form, off one that cannot take it) moved it: until then it follows the project's main office. */
  let moved = false;
  $: if (!moved || !dests.some((d) => d.id === destId)) destId = defaultDest(dests, item, flows, projects);
  $: dest = dests.find((d) => d.id === destId);
  /** The open picker (another project); an office of the list is a plain destination. */
  $: handing = dest?.kind === 'handoff' && !dest.flowId;
  $: handOffice = flows.find((f) => f.id === handFlow)?.name ?? '';
  $: handRoute = ((f) => (f ? officeRoute(f, projects, handProject, item) : 'none'))(flows.find((f) => f.id === handFlow));
  $: handProjectName = projects.find((p) => p.id === handProject)?.name ?? '';
  /** A request for work: its destinations are offices, short enough to show them all at once. */
  $: choosingOffice = dests.some((d) => d.office);
  /** The same list in the shared form: this project's destinations, or the offices when another project is chosen. */
  $: targets = choosingOffice ? draftTargets(dests, item, flows, projects, handProject) : officeTargets(flows, projects, handProject);
  $: targetId = !choosingOffice ? handFlow : handing ? (handFlow ? `hand:${handFlow}` : '') : destId;
  // Another project: the item is handed over. Back to its own: the draft's own destination again.
  let lastProject = handProject;
  $: if (choosingOffice && handProject !== lastProject) {
    lastProject = handProject;
    handFlow = '';
    moved = handProject !== (item.project_id ?? '');
    destId = moved ? HANDOFF_ID : defaultDest(dests, item, flows, projects);
  }
  function pickTargetOf(x: SendTarget, auto = false) {
    if (!choosingOffice) { handFlow = x.id; return; }
    if (handProject !== (item.project_id ?? '')) { handFlow = x.id.replace(/^hand:/, ''); return; }
    const d = dests.find((y) => y.id === x.id);
    // The form moved off a destination that cannot take it: shown now, saved only when the operator approves.
    if (d && auto) { moved = true; destId = d.id; }
    else if (d) void pickDest(d);
  }
  let sendTo: SendTo | null = null;
  $: homeHref = ((p) => (p && !p.home_flow_id ? `/projects?project=${encodeURIComponent(p.slug)}&tab=offices` : ''))(projects.find((p) => p.id === handProject));
  /** What it is for, with the office picked now: the form's choice shows at the top before it is saved. */
  $: base = whereOfDraft(item, projects, flows);
  $: goes = !actionable || dest?.kind === 'retry' ? null : handing ? flows.find((f) => f.id === handFlow)
    : flows.find((f) => (dest?.flowId ? f.id === dest.flowId : dest?.value === 'issue' ? f.id === viaIssue?.id : !!dest?.value && dest.value === `office:${f.id}`));
  $: where = goes ? { ...base, office: { id: goes.id, name: goes.name, role: 'to' as const } } : base;
  $: secret = isConfidential(item.payload);
  /** What the main button does now, in one line («Al aprobar …»). */
  $: outcome = handing
    ? (handOffice
      ? (handProjectName
        ? $t('inbox.draft.outcome.handoff_project', { office: handOffice, project: handProjectName, office2: handOffice })
        : $t('inbox.draft.outcome.handoff', { office: handOffice, office2: handOffice }))
      : $t('inbox.draft.outcome.pick'))
    : dest?.office ? $t('inbox.draft.outcome.office', { office: dest.office, hint: dest.hint })
    : dest?.kind === 'option' ? (dest.hint ? `${dest.label}: ${dest.hint}` : dest.label)
    : g.intent;
  $: outcomeLabel = handing || dest?.office ? $t('inbox.outcome.handoff') : intentLabel(item.status, $t);
  $: mainLabel = primaryLabel(dest, g.ch.kind, $t, handOffice, item.channel);
  /** Handing a publish over publishes nothing: said on the card, and it needs the note of what to change. */
  $: returning = handing && item.channel === 'site_publish';
  $: mainBlocked = !dest || !dest.ready || (handing && handRoute !== 'lead') || (returning && !sendNote.trim()) || (dest.kind !== 'handoff' && isRehearsal(item) && item.status === 'draft');

  async function call(path: string, init: RequestInit = {}): Promise<any> { // eslint-disable-line @typescript-eslint/no-explicit-any
    const r = await apiFetchRaw(path, { ...init, headers: { 'Content-Type': 'application/json', ...(init.headers ?? {}) } });
    if (!r.ok) throw new Error((await readApiError(r)) ?? `HTTP ${r.status}`);
    return r.json();
  }
  async function act(fn: () => Promise<void>) {
    busy = true;
    try { await fn(); error = ''; } catch (e) { error = e instanceof Error ? e.message : String(e); } finally { busy = false; }
  }
  // The failure can also arrive while this draft is open: put back what was written and say why.
  let restored = unsaved;
  $: if (unsaved && unsaved !== restored) {
    restored = unsaved;
    ({ error, text, dirty, destId, rejecting, rejectNote, sendNote, handFlow, handProject } = unsaved);
    lastProject = handProject;
  }
  /** A decision on the draft: the page moves on at once, and hears how it ended. */
  async function decide(label: string, fn: () => Promise<{ notice: string; sent?: SentTo }>) {
    if (busy || working) return;
    const id = item.id, title = g.title;
    const kept = { text, dirty, destId, rejecting, rejectNote, sendNote, handFlow, handProject };
    busy = true;
    const ending = fn(); // it reads the form before the page moves on
    dispatch('start', { id, label });
    try { const r = await ending; dispatch('done', { ...r, id, notice: r.notice && `${r.notice} · ${title}` }); } // by then another one may be open
    catch (e) { dispatch('fail', { id, title, unsaved: { ...kept, error: e instanceof Error ? e.message : String(e) } }); }
    finally { busy = false; }
  }
  async function saveEdit() {
    if (!dirty) return;
    await call(`/api/outbox/${item.id}`, { method: 'PUT', body: JSON.stringify({ payload: editedPayload(item.payload, textKey(item), text) }) });
    dirty = false;
  }

  // The draft's own decision (choice): saved at once, so what approving does is what the server will do.
  const choose = (field: string, value: string) => act(async () => {
    const base = dirty ? editedPayload(item.payload, textKey(item), text) : item.payload;
    await call(`/api/outbox/${item.id}`, { method: 'PUT', body: JSON.stringify({ payload: { ...base, [field]: value } }) });
    dirty = false;
    dispatch('changed');
  });

  const approve = (when: string | null = null) => decide($t('inbox.approving'), async () => {
    if (isRehearsal(item)) throw new Error($t('inbox.draft.err.rehearsal'));
    const c = item.preview.choice;
    const unsaved = dest?.kind === 'option' && c && dest.value !== undefined && dest.value !== c.value ? { [c.field]: dest.value } : null;
    // Whoever receives it reads its text: the note travels there.
    const noted = dest?.kind === 'option' && dest.value !== 'manual' && !!sendNote.trim();
    if (unsaved || noted) {
      const base = { ...(dirty ? editedPayload(item.payload, textKey(item), text) : item.payload), ...unsaved };
      await call(`/api/outbox/${item.id}`, { method: 'PUT', body: JSON.stringify({ payload: noted ? withNote(base, sendNote, $t) : base }) });
      dirty = false;
    } else await saveEdit();
    const res = await call(`/api/outbox/${item.id}/approve`, { method: 'POST', body: JSON.stringify(when ? { scheduled_for: new Date(when).toISOString() } : {}) });
    if (res?.item?.status === 'failed') {
      throw new Error($t('inbox.draft.err.send_failed', { error: res.item.error || $t('inbox.draft.channel_rejected') }));
    }
    if (dest?.office && !when) {
      return { notice: '', sent: { id: item.id, office: dest.office, flowId: viaIssue && dest.value === 'issue' ? viaIssue.id : (dest.value ?? '').replace(/^office:/, ''), title: g.title, ref: String(res?.item?.sent_ref ?? '') } };
    }
    const where = dest?.kind === 'option' ? ` · ${dest.label}` : '';
    return { notice: when ? `${$t('inbox.draft.notice.scheduled', { date: fmtDate(new Date(when).toISOString()) })}${where}` : `${$t('inbox.draft.notice.approved')}${where}${res?.item?.sent_ref ? ` (${res.item.sent_ref})` : ''}` };
  });

  const reject = () => !rejectNote.trim() ? undefined : decide($t('inbox.rejecting'), async () => {
    await call(`/api/outbox/${item.id}/reject`, { method: 'POST', body: JSON.stringify({ note: rejectNote.trim() }) });
    return { notice: item.status === 'failed' ? $t('inbox.draft.notice.discarded') : $t('inbox.draft.notice.rejected') };
  });

  /** A scheduled approval goes back to draft (the operator's pause); once it is sending, it is too late. */
  const withdraw = () => decide($t('inbox.working'), async () => {
    await call(`/api/outbox/${item.id}/withdraw`, { method: 'POST', body: '{}' });
    return { notice: $t('inbox.draft.notice.withdrawn') };
  });

  const retry = () => decide($t('inbox.draft.retrying'), async () => {
    const res = await call(`/api/outbox/${item.id}/retry`, { method: 'POST', body: '{}' });
    if (res?.item?.status === 'failed') { throw new Error($t('inbox.draft.err.retry_failed', { error: res.item.error || $t('inbox.draft.channel_rejected') })); }
    return { notice: $t('inbox.draft.notice.sent') };
  });

  async function loadFlows() {
    if (flows.length) return;
    const fl = await call('/api/agents/flows').catch(() => null);
    flows = officeFlows(fl);
  }

  /** Pick a card: a channel destination is saved on the draft at once; the hand-off only opens its picker. */
  async function pickDest(d: Dest) {
    rejecting = scheduling = false;
    disarm();
    if (busy || d.id === destId) return;
    moved = true;
    destId = d.id;
    if (d.kind === 'handoff') { if (!d.flowId) await loadFlows(); return; }
    const c = item.preview.choice;
    if (d.kind === 'option' && c && d.value !== undefined && d.value !== item.payload[c.field]) await choose(c.field, d.value);
  }

  const handoff = () => !handFlow ? undefined : decide($t('inbox.handing'), async () => {
    const name = handOffice || $t('inbox.handoff.the_office');
    const where = handProjectName && handProject !== item.project_id ? $t('inbox.handoff.where_project', { office: name, project: handProjectName }) : name;
    await call(`/api/outbox/${item.id}/handoff`, { method: 'POST', body: JSON.stringify({ flow_id: handFlow, note: sendNote.trim(), ...(handProject ? { project_id: handProject } : {}) }) });
    return { notice: '', sent: { id: item.id, office: where, flowId: handFlow, title: g.title, ref: '' } };
  });

  /** A letter to an office of the list, for the draft's own project. */
  const handTo = (flowId: string, office: string) => decide($t('inbox.handing'), async () => {
    await call(`/api/outbox/${item.id}/handoff`, { method: 'POST', body: JSON.stringify({ flow_id: flowId, note: sendNote.trim(), ...(item.project_id ? { project_id: item.project_id } : {}) }) });
    return { notice: '', sent: { id: item.id, office, flowId, title: g.title, ref: '' } };
  });

  /** The main button: what the chosen card says. */
  function main() {
    disarm();
    if (mainBlocked || busy) return;
    if (dest?.flowId) void handTo(dest.flowId, dest.office ?? '');
    else if (handing) void handoff();
    else if (item.status === 'failed') void retry();
    else void approve();
  }

  /** A copy to the operator's own inbox; the draft keeps waiting for the ok. */
  const sendTest = () => act(async () => {
    try { localStorage.setItem('outbox.testTo', testTo.trim()); } catch { /* storage off */ }
    await saveEdit();
    await call(`/api/outbox/${item.id}/test-send`, { method: 'POST', body: JSON.stringify({ to: testTo.trim() }) });
    notice = $t('inbox.draft.notice.test_sent', { to: testTo.trim() });
  });

  /** The first edit of a designed mail asks first: it turns into plain text. */
  async function onEdit() {
    if (!dirty && isTemplated(item)) {
      const ok = await confirmDialog({ title: $t('inbox.draft.edit_confirm') });
      if (!ok) { text = String(item.payload[textKey(item)] ?? ''); return; }
    }
    dirty = true;
  }

  function quickWhen(kind: 'tomorrow' | 'monday' | 'twohours'): string {
    const d = new Date();
    if (kind === 'twohours') d.setHours(d.getHours() + 2, 0, 0, 0);
    else {
      if (kind === 'tomorrow') d.setDate(d.getDate() + 1);
      else d.setDate(d.getDate() + (((8 - d.getDay()) % 7) || 7));
      d.setHours(9, 0, 0, 0);
    }
    const p = (n: number) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  $: canSchedule = item.status === 'draft' && dest?.kind !== 'handoff' && !isRehearsal(item) && !!dest?.ready;

  function onKey(e: KeyboardEvent) {
    if (open.busy()) return; // an open panel owns the keyboard
    const t = e.target as HTMLElement;
    if (e.metaKey || e.ctrlKey || e.altKey || (t && (['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName) || t.isContentEditable))) return;
    if (!actionable || rejecting || scheduling) return;
    const n = Number(e.key);
    if (choosingOffice) {
      const x = Number.isInteger(n) && n >= 1 ? orderTargets(targets)[n - 1] : undefined;
      if (x) { e.preventDefault(); if (x.ready && !busy) pickTargetOf(x); return; }
      if (e.key === 'o') { e.preventDefault(); sendTo?.focusProject(); return; }
    }
    if (Number.isInteger(n) && n >= 1 && n <= dests.length) { e.preventDefault(); void pickDest(dests[n - 1]); return; }
    if (e.key === 'o') { e.preventDefault(); void pickDest(dests[dests.length - 1]); return; }
    if (e.key === 'a') {
      if (mainBlocked) return;
      if (sendArmed) main();
      else { sendArmed = true; clearTimeout(armTimer); armTimer = setTimeout(() => (sendArmed = false), 4000); }
    } else if (e.key === 'r') { rejecting = true; scheduling = false; disarm(); }
    else if (e.key === 'p' && canSchedule) { scheduling = true; rejecting = false; disarm(); }
  }
</script>

<svelte:window on:keydown={onKey} />

<div class="dd" style="--oc:{hue}">
  <div class="dtop">
    <div class="ol-mhead">
      <span class="ol-mark lg" title={g.who}>{initials(g.who)}</span>
      <div class="ol-ttl">
        <div class="dmeta">
          <!-- The sentence comes whole from the dictionary; who asks and the project open their panels. -->
          <p class="ol-eyebrow">{#each $t('inbox.draft.eyebrow').split(/(\{\w+\})/) as part}{#if part === '{who}'}{#if item.agent_id}<button type="button" class="lk" title={$t('inbox.open.agent')} on:click={() => open.agent(item.agent_id)}>{g.who}</button>{:else}{g.who}{/if}{:else if part === '{ago}'}{ago(item.created_at, $t)}{:else}{part}{/if}{/each}</p>
          <!-- Where it goes is the form's to say while it can still be chosen. -->
          <WhereTags where={actionable && choosingOffice ? { ...where, office: null } : where} {open} {hue} />
          <span class="chips">
            {#if secret}<span class="ol-chip lock" style="--c:#FBBF24" title={$t('inbox.draft.confidential_title')}>
              <svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="10" rx="2" /><path d="M8 11V7a4 4 0 0 1 8 0v4" /></svg>{$t('inbox.confidential')}</span>{/if}
            <span class="ol-chip" style="--c:{CHANNEL_HUE[g.ch.kind]}">{g.ch.label}</span>
          </span>
        </div>
        <h2 class="dtitle" title={g.title}>{#if isRehearsal(item)}<span class="ensayo">{$t('inbox.rehearsal')}</span>{/if}<Title title={g.title} /></h2>
      </div>
    </div>
    {#if !(actionable && (choosingOffice || handing))}
      <p class="dintent"><b>{actionable ? outcomeLabel : intentLabel(item.status, $t)}</b> {actionable ? outcome : g.intent}</p>
    {/if}

    {#if error && !(item.status === 'failed' && item.error && error.includes(item.error))}<p class="banner err" role="alert">{error}</p>{/if}
    {#if notice}<p class="banner ok" aria-live="polite">{notice}</p>{/if}
    {#if working}
      <p class="banner info" aria-live="polite">{working} {$t('inbox.working.go_on')}</p>
    {:else if item.status === 'failed'}
      <p class="banner err">{$t('inbox.draft.banner.failed', { error: item.error || $t('inbox.draft.channel_rejected') })}</p>
    {:else if item.status === 'approved' || item.status === 'sending'}
      <div class="banner info withdraw">
        <span>{item.status === 'sending' ? $t('inbox.draft.banner.sending') : item.scheduled_for ? $t('inbox.draft.banner.scheduled', { date: fmtDate(item.scheduled_for) }) : $t('inbox.draft.banner.queued')}</span>
        {#if item.status === 'approved'}<button class="ol-btn ghost sm" disabled={busy} on:click={withdraw}>{$t('inbox.draft.withdraw')}</button>{/if}
      </div>
    {:else if item.status === 'sent'}
      <p class="banner ok">{item.sent_at ? $t('inbox.draft.banner.sent_on', { date: fmtDate(item.sent_at) }) : $t('inbox.draft.notice.sent')}{#if issue}{' · '}<a href={issue.url} target="_blank" rel="noreferrer">issue {issue.label}</a>{:else if item.sent_ref}{` · ${item.sent_ref}`}{/if}</p>
      {#if follow}<TrackSteps {...follow} {issue} />{/if}
    {:else if item.status === 'rejected'}
      <p class="banner muted">{item.review_note ? $t('inbox.draft.banner.rejected_note', { note: item.review_note }) : $t('inbox.draft.banner.rejected')}</p>
    {/if}

    {#if actionable}
      {#if choosingOffice}
        <SendTo bind:this={sendTo} inline keys {homeHref} {projects} bind:project={handProject} {targets} target={targetId} avoid={item.flow_id} bind:note={sendNote} noteHint={returning ? $t('inbox.draft.publish_back_note') : ''} {busy} locale={$locale}
          onPick={pickTargetOf} onSend={main} />
      {:else}
      <div class="dests" role="radiogroup" aria-label={item.preview.choice?.label ?? $t('inbox.draft.where')}>
        {#each dests as d, n (d.id)}
          <button type="button" role="radio" aria-checked={d.id === destId} class="dcard k-{d.kind}" class:on={d.id === destId} class:off={!d.ready}
            disabled={busy} title={d.ready ? d.hint : $t('inbox.draft.unavailable_hint', { hint: d.hint })} on:click={() => pickDest(d)}>
            <span class="dot" aria-hidden="true"></span>
            <span class="dtxt">
              <b>{d.label}{#if !d.ready}<em>{$t('inbox.draft.unavailable')}</em>{/if}</b>
              <small>{d.hint}</small>
            </span>
            {#if n < 9}<kbd class="num" aria-hidden="true">{d.id === 'handoff' ? 'O' : n + 1}</kbd>{/if}
          </button>
        {/each}
      </div>
      {#if handing}
        <SendTo inline {homeHref} {projects} bind:project={handProject} {targets} bind:target={handFlow} avoid={item.flow_id} bind:note={sendNote} noteHint={returning ? $t('inbox.draft.publish_back_note') : ''} {busy} locale={$locale} onSend={main} />
      {/if}
      {/if}

      {#if rejecting}
        <form class="choice" on:submit|preventDefault={reject}>
          <label for="dd-rej">{item.status === 'failed' ? $t('inbox.draft.reject.why_failed') : $t('inbox.draft.reject.why')}</label>
          <div class="reasons">
            {#each item.status === 'failed' ? DISCARD_REASONS : REASONS as r}<button type="button" class="pill" class:on={rejectNote === r} on:click={() => (rejectNote = r)}>{r}</button>{/each}
          </div>
          <!-- svelte-ignore a11y-autofocus -->
          <input id="dd-rej" bind:value={rejectNote} placeholder={$t('inbox.draft.reject.placeholder')} autofocus />
          <div class="row-end">
            <button type="button" class="ol-btn ghost sm" on:click={() => (rejecting = false)}>{$t('inbox.back')}</button>
            <button class="ol-btn danger sm" disabled={busy || !rejectNote.trim()}>{item.status === 'failed' ? $t('inbox.discard') : $t('inbox.reject')}</button>
          </div>
        </form>
      {:else if scheduling}
        <form class="choice" on:submit|preventDefault={() => approve(scheduleAt)}>
          <label for="dd-at">{$t('inbox.draft.schedule.when', { outcome })}</label>
          <div class="reasons">
            <button type="button" class="pill" on:click={() => (scheduleAt = quickWhen('twohours'))}>{$t('inbox.draft.schedule.two_hours')}</button>
            <button type="button" class="pill" on:click={() => (scheduleAt = quickWhen('tomorrow'))}>{$t('inbox.draft.schedule.tomorrow')}</button>
            <button type="button" class="pill" on:click={() => (scheduleAt = quickWhen('monday'))}>{$t('inbox.draft.schedule.monday')}</button>
          </div>
          <input id="dd-at" type="datetime-local" bind:value={scheduleAt} required />
          <div class="row-end">
            <button type="button" class="ol-btn ghost sm" on:click={() => (scheduling = false)}>{$t('inbox.back')}</button>
            <button class="ol-btn go sm" disabled={busy || !scheduleAt}>{$t('inbox.draft.schedule.submit')}</button>
          </div>
        </form>
      {:else}
        <div class="acts">
          <button class="ol-btn danger sm" on:click={() => { rejecting = true; scheduling = false; disarm(); }}>{item.status === 'failed' ? $t('inbox.discard') : $t('inbox.reject')} <kbd>R</kbd></button>
          {#if item.status === 'draft' && g.ch.kind === 'mail' && dest?.kind !== 'handoff'}
            <input class="testto" type="email" bind:value={testTo} placeholder={$t('inbox.draft.test.placeholder')} aria-label={$t('inbox.draft.test.label')} />
            <button class="ol-btn ghost sm" disabled={busy || !testTo.includes('@')} on:click={sendTest}>{$t('inbox.draft.test.send')}</button>
          {/if}
          <span class="spacer"></span>
          {#if canSchedule}
            <button class="ol-btn ghost sm" on:click={() => { scheduling = true; rejecting = false; disarm(); }}>{$t('inbox.draft.schedule')} <kbd>P</kbd></button>
          {/if}
          <button class="ol-btn go main" class:handoff={handing} on:click={main} disabled={busy || mainBlocked}
            title={mainBlocked && dest && !dest.ready ? $t('inbox.draft.unavailable_title', { hint: dest.hint }) : outcome}>
            {busy ? (handing ? $t('inbox.handing') : item.status === 'failed' ? $t('inbox.draft.retrying') : $t('inbox.approving')) : sendArmed ? $t('inbox.draft.armed') : mainLabel} <kbd>A</kbd>
          </button>
        </div>
        {#if returning}<p class="why" role="note">{$t('inbox.draft.publish_back_why')}</p>{/if}
        {#if mainBlocked && dest && !dest.ready}
          <p class="why">{$t('inbox.draft.unavailable_why', { label: dest.label, hint: dest.hint })}</p>
        {:else if isRehearsal(item) && item.status === 'draft' && !handing}
          <p class="why ensayo-note">{$t('inbox.draft.rehearsal_note')}</p>
        {/if}
      {/if}
    {/if}
  </div>

  <div class="card k-{g.ch.kind}">
    {#if !working && item.status === 'draft' && hasOwnText(item) && !editing && !dirty && !(isTemplated(item) && view !== 'text')}
      <button class="ol-btn ghost sm edit" on:click={() => (editing = true)}>{$t('inbox.draft.edit')}</button>
    {/if}
    {#if g.ch.kind === 'mail' || Object.keys(item.preview.meta ?? {}).some((k) => k !== 'canal')}
      <dl class="head">
        {#if g.ch.kind === 'mail'}<dt>{$t('inbox.draft.from')}</dt><dd>{item.account_ref}</dd>{/if}
        {#each Object.entries(item.preview.meta ?? {}).filter(([k]) => k !== 'canal') as [k, v]}<dt>{k}</dt><dd>{v}</dd>{/each}
        {#if g.ch.kind === 'mail' && item.preview.title && item.preview.title !== item.channel}<dt>{$t('inbox.draft.subject')}</dt><dd>{item.preview.title}</dd>{/if}
      </dl>
    {/if}
    {#if isTemplated(item)}
      <div class="ol-seg views" role="tablist" aria-label={$t('inbox.draft.views')}>
        <button role="tab" aria-selected={view === 'design'} class:on={view === 'design'} on:click={() => (view = 'design')}>{$t('inbox.draft.view.design')}</button>
        <button role="tab" aria-selected={view === 'phone'} class:on={view === 'phone'} on:click={() => (view = 'phone')}>{$t('inbox.draft.view.phone')}</button>
        <button role="tab" aria-selected={view === 'text'} class:on={view === 'text'} on:click={() => (view = 'text')}>{$t('inbox.draft.view.text')}</button>
      </div>
      {#if typeof item.payload.preheader === 'string'}<small class="pre">{$t('inbox.draft.preheader', { text: item.payload.preheader })}</small>{/if}
    {/if}
    {#if isTemplated(item) && view !== 'text'}
      <!-- sandbox="" : no scripts, forms or navigation inside the mail -->
      <iframe title={$t('inbox.draft.frame_title')} sandbox="" class="mailframe" class:phone={view === 'phone'} srcdoc={previewDoc(item, 'design')}></iframe>
    {:else if item.status === 'draft' && hasOwnText(item) && (editing || dirty)}
      <textarea bind:value={text} on:input={onEdit} aria-label={$t('inbox.draft.text_label')}></textarea>
      <div class="foot"><small>{dirty ? $t('inbox.draft.foot.edited') : $t('inbox.draft.foot.hint')}</small><small>{$t('inbox.draft.foot.chars', { n: text.length })}</small></div>
    {:else}
      <!-- formatMd escapes the text before formatting it -->
      <div class="md">{@html formatMd(bodyOf(item))}</div>
    {/if}
  </div>
</div>

<style>
  .dd { display: flex; flex-direction: column; min-height: 100%; container-type: inline-size; }
  /* Narrow pane: who asks is already in words, the mark's room goes to the text. */
  @container (max-width: 680px) { .ol-mhead .ol-mark { display: none; } }
  @media (max-width: 900px) { .acts kbd { display: none; } }
  .dtop {
    position: sticky; top: 0; z-index: 3; padding: 8px 12px; display: flex; flex-direction: column; gap: 6px;
    background: radial-gradient(120% 140% at 0% 0%, color-mix(in srgb, var(--oc) 13%, transparent), transparent 60%), color-mix(in srgb, var(--surface-1) 96%, transparent);
    backdrop-filter: blur(10px); border-bottom: 1px solid color-mix(in srgb, var(--oc) 22%, var(--border));
  }
  .dtitle { margin: 1px 0 0; font: 750 17px/22px var(--font-display); letter-spacing: -.02em; color: var(--text-1); display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
  .dintent { margin: 0; padding: 8px 11px; border-radius: 10px; font-size: 12.5px; line-height: 1.45; color: var(--text-1);
    background: color-mix(in srgb, var(--oc) 9%, var(--surface-2)); border: 1px solid color-mix(in srgb, var(--oc) 30%, var(--border)); }
  .dintent b { margin-right: 6px; font-size: 10px; letter-spacing: .1em; text-transform: uppercase; color: color-mix(in srgb, var(--oc) 70%, white); }
  .dmeta { display: flex; flex-wrap: wrap; align-items: center; gap: 2px 10px; min-height: 18px; }
  .dd .ol-mhead { gap: 9px; } .dd .ol-chip { height: 18px; padding: 0 7px; font-size: 9px; } .dd .ol-eyebrow { font: 500 11.5px/18px var(--font-body); letter-spacing: 0; text-transform: none; color: var(--text-2); }
  .chips { display: flex; gap: 4px; margin-left: auto; }
  .ol-chip.lock { display: inline-flex; align-items: center; gap: 4px; }

  /* destinations: one card per place the item can go; the chosen one lights up, an unavailable one stays visible */
  .dests { display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); gap: 6px; }
  .dcard {
    --dc: #22D3EE;
    position: relative; display: flex; align-items: flex-start; gap: 9px; min-width: 0; padding: 8px 30px 8px 10px; border-radius: 11px; cursor: pointer;
    text-align: left; font: inherit; color: var(--text-1); background: var(--surface-2); border: 1px solid var(--border);
    transition: border-color .12s, background .12s, box-shadow .12s;
  }
  .dcard.k-handoff { --dc: #A78BFA; border-style: dashed; }
  .dcard.k-retry { --dc: #FBBF24; }
  .dcard:hover:not(:disabled) { border-color: color-mix(in srgb, var(--dc) 55%, var(--border)); }
  .dcard.on { border-style: solid; border-color: var(--dc); background: color-mix(in srgb, var(--dc) 11%, var(--surface-2)); box-shadow: 0 0 0 1px color-mix(in srgb, var(--dc) 45%, transparent), 0 10px 22px -18px var(--dc); }
  .dcard.off { --dc: #94A3B8; }
  .dcard.off .dtxt b { color: var(--text-2); }
  .dcard:disabled { cursor: default; }
  .dot { flex: none; width: 14px; height: 14px; margin-top: 1px; border-radius: 50%; border: 2px solid color-mix(in srgb, var(--dc) 60%, var(--border-h)); }
  .dcard.on .dot { border-color: var(--dc); background: radial-gradient(circle, var(--dc) 0 3.5px, transparent 4.5px); box-shadow: 0 0 8px var(--dc); }
  .dtxt { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
  .dtxt b { font-size: 12.5px; line-height: 1.3; }
  .dtxt b em { white-space: nowrap; margin-left: 6px; padding: 0 5px; border-radius: 5px; font-style: normal; font-size: 9.5px; font-weight: 800; letter-spacing: .04em; text-transform: uppercase; color: #fda4af; background: color-mix(in srgb, #F43F5E 14%, transparent); vertical-align: 1px; }
  .dtxt small { font-size: 11.5px; line-height: 1.4; color: var(--text-2); display: -webkit-box; -webkit-line-clamp: 2; line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
  .dcard.on .dtxt small { -webkit-line-clamp: 4; line-clamp: 4; }
  .num { position: absolute; top: 7px; right: 8px; color: var(--text-3); }
  .ol-btn.main { max-width: 100%; overflow: hidden; text-overflow: ellipsis; }
  .ol-btn.main.handoff { color: #160b2e; background: linear-gradient(180deg, #C4B5FD, #A78BFA); border-color: #C4B5FD; box-shadow: 0 8px 20px -12px #A78BFA; }
  .banner.withdraw { display: flex; align-items: center; justify-content: space-between; gap: 10px; }
  .why { margin: 0; font-size: 12px; color: #fda4af; text-align: right; }
  .acts { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
  .spacer { flex: 1; }
  .ol-btn.sm, .ol-btn.go { height: 26px; padding: 0 10px; border-radius: 7px; font-size: 11.5px; }
  .ol-btn.go { color: #04140C; background: linear-gradient(180deg, #4ADE80, #14B8A6); border-color: #4ADE80; box-shadow: 0 8px 20px -12px #22C55E; }
  kbd { font: 700 9.5px var(--font-mono); opacity: .7; border: 1px solid currentColor; border-radius: 4px; padding: 0 3px; }
  .testto { width: 190px; height: 26px; min-height: 0; padding: 0 8px; border-radius: 7px; border: 1px solid var(--border-h); background: var(--surface-2); color: var(--text-1); font: inherit; font-size: 12px; }
  .banner { margin: 0; border-radius: 10px; padding: 7px 11px; font-size: 12.5px; line-height: 1.45; }
  .banner.err { background: color-mix(in srgb, #F43F5E 12%, transparent); border: 1px solid color-mix(in srgb, #F43F5E 55%, transparent); color: #fda4af; }
  .banner.info { background: color-mix(in srgb, #38BDF8 12%, transparent); border: 1px solid color-mix(in srgb, #38BDF8 45%, transparent); color: var(--text-1); }
  .banner.ok { background: color-mix(in srgb, #34D399 12%, transparent); border: 1px solid color-mix(in srgb, #34D399 45%, transparent); color: var(--text-1); }
  .banner.muted { background: var(--surface-2); border: 1px solid var(--border); color: var(--text-2); }

  .card { flex: 1; position: relative; display: flex; flex-direction: column; gap: 6px; padding: 8px 12px 12px; }
  .card .edit { position: absolute; top: 6px; right: 12px; z-index: 1; }
  .head { display: grid; grid-template-columns: auto 1fr; gap: 1px 12px; margin: 0; padding: 0 100px 6px 0; font-size: 12px; line-height: 17px; border-bottom: 1px solid var(--border); }
  dt { color: #FBBF24; font: 700 11.5px/18px var(--font-display); text-transform: capitalize; } dd { margin: 0; font: 500 11.5px/18px var(--font-mono); letter-spacing: -.02em; color: var(--text-1); overflow-wrap: anywhere; }
  .k-mail dd { font-family: var(--font-body); letter-spacing: 0; }
  .k-post dt { color: #38BDF8; } .k-chat dt { color: #34D399; }
  .md { font-size: 12.5px; line-height: 1.55; color: var(--text-1); overflow-wrap: anywhere; }
  .md :global(h2), .md :global(h3), .md :global(h4) { margin: 12px 0 4px; font-family: var(--font-display); font-size: 13px; color: var(--text-1); }
  .md :global(h2) { font-size: 13.5px; }
  .md :global(ul) { margin: 4px 0; padding-left: 18px; }
  .md :global(code.ic) { font-family: var(--font-mono); font-size: 12px; padding: 0 5px; border-radius: 4px; background: var(--surface-2); }
  .md :global(pre.cb) { margin: 6px 0; padding: 8px 10px; border-radius: 8px; background: var(--surface-2); overflow: auto; font-size: 12px; }
  .md :global(a) { color: #7dd3fc; }
  textarea { flex: 1; width: 100%; min-height: 240px; box-sizing: border-box; resize: none; line-height: 1.6; font: inherit; font-size: 13.5px;
    padding: 10px 12px; border-radius: 10px; border: 1px solid var(--border-h); background: var(--surface-2); color: var(--text-1); }
  .foot { display: flex; justify-content: space-between; font-size: 11.5px; color: var(--text-3); }
  .views { align-self: flex-start; }
  .pre { color: var(--text-3); font-size: 11.5px; }
  .mailframe { flex: 1; width: 100%; min-height: 480px; border: 1px solid var(--border); border-radius: 10px; background: #fff; }
  .mailframe.phone { width: 375px; max-width: 100%; align-self: center; }

  .choice { display: flex; flex-direction: column; gap: 8px; padding: 10px 12px; border-radius: 12px; border: 1px solid var(--border); background: var(--surface-2); }
  .choice label { font-size: 12.5px; font-weight: 700; color: var(--text-1); }
  .choice input { height: 32px; padding: 0 10px; border-radius: 9px; border: 1px solid var(--border-h); background: var(--surface-1); color: var(--text-1); font: inherit; font-size: 13px; }
  .row-end { display: flex; gap: 6px; justify-content: flex-end; }
  .reasons { display: flex; flex-wrap: wrap; gap: 5px; }
  .pill { height: 26px; padding: 0 10px; border-radius: 999px; border: 1px solid var(--border); background: var(--surface-1); color: var(--text-1); font: inherit; font-size: 12px; cursor: pointer; }
  .pill:hover, .pill.on { border-color: var(--gold); background: color-mix(in srgb, var(--gold) 14%, var(--surface-1)); }
  .ensayo { display: inline-block; margin-right: 6px; padding: 0 6px; border-radius: 999px; border: 1px solid #a78bfa; color: #c4b5fd; font-size: 10px; font-weight: 700; vertical-align: 2px; }
  .ensayo-note { color: #c4b5fd; font-size: 12px; font-weight: 600; }
  .lk { padding: 0; border: 0; background: none; font: italic 400 16px/18px var(--font-serif); color: color-mix(in srgb, var(--oc) 55%, white); cursor: pointer; }
  .lk:hover { text-decoration: underline; text-underline-offset: 3px; }
  .lk:focus-visible { outline: 2px solid var(--gold); outline-offset: 2px; border-radius: 3px; }
  .banner a { color: #93c5fd; }
  input:focus-visible, textarea:focus-visible, .pill:focus-visible { outline: 2px solid var(--gold); outline-offset: 1px; }
</style>
