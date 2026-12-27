<script lang="ts">
  /*
    KernlPlayer — the one video component for cinema, torrents and TV.

    It replaces the browser's native controls with our own bar, because the
    native one can't express what these players need:

      · TV is a BROADCAST. You cannot pause a broadcast, you cannot seek it,
        and a scrubber that pretends otherwise is a lie. Live mode shows a
        read-only progress of the current programme, a LIVE badge, and a
        "rejoin" action instead of transport controls.
      · cinema/torrents are ON DEMAND: full transport, scrubbing, speed.

    Captions are part of the bar — a real CC control next to volume, not a
    floating box bolted on top of the picture.

    Everything is opt-in via props, so a host enables exactly what its medium
    supports.
  */
  import { onDestroy, onMount } from 'svelte';
  import type { SubsController, SubTrack, TranslateModelOption } from './subs-client';
  import { fmtEta, translateModelKey } from './subs-client';
  import { playerT, langName } from './player-i18n';
  import { Card, Chip, Btn } from '../components/page/index';
  import {
    loadCaptionStyle, saveCaptionStyle, captionInlineStyle,
    type CaptionStyle,
  } from './caption-style';

  /** Media source. Changing it reloads the element. */
  export let src = '';
  export let poster = '';
  /** Live broadcast: no pause, no seek. */
  export let live = false;
  /** Seconds into `src` the broadcast currently is (live only). */
  export let liveOffset = 0;
  /** Programme/track duration in seconds, for the live progress read-out. */
  export let liveDuration = 0;
  /** Caption controller. Omit to hide the CC control entirely. */
  export let ctl: SubsController | null = null;
  /** Bumped by the host on controller changes. */
  export let tick = 0;
  export let allowTranslate = true;
  export let allowManage = true;
  /** Playback speeds offered on demand. Empty disables the control. */
  export let speeds: number[] = [0.5, 1, 1.25, 1.5, 2];
  export let autoplay = true;
  /**
   * Is there anything to control yet?
   *
   * False hides the transport bar and the centre play affordance while the
   * host is still getting the media on screen — connecting, buffering, or
   * waiting on a transcode. Showing them early is worse than showing nothing:
   * a bar reading `0:00 / 0:00` and a play button that does nothing look like
   * a player that has finished loading and broken, which is precisely the
   * moment the user gives up. The `overlay` slot still renders, so the host
   * can put its own progress card in the space.
   *
   * Defaults true — a host that says nothing gets the old behaviour.
   */
  export let ready = true;
  /** Passed through for CORS-sensitive sources (torrent streams need it). */
  export let crossorigin: string | null = null;

  export let video: HTMLVideoElement | null = null;
  /** UI language of the host page ("es", "en", "nl"). The player owns its copy. */
  export let locale = 'en';
  $: tr = playerT(locale);

  let shell: HTMLDivElement | null = null;
  let playing = false;
  let muted = false;
  let volume = 1;
  let current = 0;
  let duration = 0;
  let buffered = 0;
  let rate = 1;
  let fullscreen = false;
  let menu: '' | 'cc' | 'speed' | 'style' = '';

  // Captions are painted by US, not the browser: the track stays hidden and we
  // render `ctl.cueText` into an overlay, which is the only way to give the
  // viewer real control over font, size, colour and placement.
  let caption: CaptionStyle = loadCaptionStyle();
  $: cueText = (tick, ctl?.cueText ?? '');
  $: capStyle = captionInlineStyle(caption);
  function updateCaption(patch: Partial<CaptionStyle>): void {
    caption = { ...caption, ...patch };
    saveCaptionStyle(caption);
  }
  let hideTimer: ReturnType<typeof setTimeout> | null = null;
  let idle = false;

  $: job = (tick, ctl?.job ?? null);
  $: tracks = (tick, ctl?.tracks ?? []);
  $: languages = (tick, ctl?.languages ?? []);
  $: activeTrack = (tick, ctl?.active ?? null);
  $: showing = (tick, ctl?.showing ?? false);
  $: subsRunning = job?.status === 'running';
  $: subsFailed = job?.status === 'error';
  $: subsPct = Math.round((job?.progress ?? 0) * 100);
  $: jobEta = fmtEta(job?.etaMs);
  /** "354 de 863 líneas · quedan 1:18" — whichever halves the backend reported. */
  $: jobDetail = [
    job?.cuesTotal ? tr('job.cues', { done: job.cuesDone ?? 0, total: job.cuesTotal }) : '',
    jobEta ? tr('job.left', { eta: jobEta }) : '',
  ].filter(Boolean).join(' · ');
  $: jobModel = (tick, ctl?.jobModel ?? null);
  $: jobPhase = phaseText(job?.phase ?? '', tr);

  // ── Choosing the model before a translation ───────────────────────
  $: pending = (tick, ctl?.pendingTranslate ?? null);
  $: options = (tick, ctl?.translateOptions ?? []) as TranslateModelOption[];
  $: optionsLoading = (tick, ctl?.translateOptionsLoading ?? false);
  $: optionsError = (tick, ctl?.translateOptionsError ?? '');
  $: pick = (tick, ctl?.translatePick ?? '');
  $: picked = options.find((o) => translateModelKey(o) === pick) ?? null;
  $: pendingCues = pending && ctl ? ctl.cueStats().cues : 0;
  // Re-read whenever a new pick opens: the last confirmed choice is stored by the controller.
  $: lastPick = pending ? readLastPick() : '';
  function readLastPick(): string {
    try { return globalThis.localStorage?.getItem('kernl.subs.translateModel') ?? ''; } catch { return ''; }
  }

  function phaseText(phase: string, t: typeof tr): string {
    if (!phase) return t('phase.working');
    const k = `phase.${phase}`;
    const v = t(k);
    return v === k ? phase[0].toUpperCase() + phase.slice(1) : v;
  }
  function money(usd: number): string {
    const digits = usd < 0.01 ? 4 : usd < 1 ? 3 : 2;
    try {
      return new Intl.NumberFormat(locale, { style: 'currency', currency: 'USD', maximumFractionDigits: digits, minimumFractionDigits: 2 }).format(usd);
    } catch { return `US$ ${usd.toFixed(digits)}`; }
  }
  function fmtDuration(sec: number): string {
    return sec >= 60 ? tr('est.min', { n: Math.ceil(sec / 60) }) : tr('est.sec', { n: Math.max(5, Math.round(sec)) });
  }
  function costText(o: TranslateModelOption): string {
    if (o.billing === 'local' || o.billing === 'subscription' || o.billing === 'free') return tr('est.free');
    if (o.estimate.costUsd === null) return tr('est.unknownCost');
    return tr('est.cost', { cost: money(o.estimate.costUsd) });
  }
  const REASON_COLOR: Record<string, string> = {
    best_value: '#D4A84B', cheapest: '#3DD68C', fastest: '#22D3EE', best_quality: '#A78BFA',
    primary: '#5B9BF7', in_chain: '#5B9BF7', configured: '#94A3B8',
    free_tier: '#3DD68C', runs_locally: '#3DD6C8', in_your_plan: '#F472B6',
  };
  function age(epochMs: number | undefined): string {
    if (!epochMs) return '';
    const sec = Math.floor((Date.now() - epochMs) / 1000);
    if (sec < 60) return tr('age.now');
    if (sec < 3600) return tr('age.m', { n: Math.floor(sec / 60) });
    if (sec < 86400) return tr('age.h', { n: Math.floor(sec / 3600) });
    return tr('age.d', { n: Math.floor(sec / 86400) });
  }
  $: offerable = languages.filter((l) => !tracks.some((t) => t.lang === l.code));
  $: models = (tick, ctl?.models ?? []);
  $: pickedModel = (tick, ctl?.model ?? '');
  $: trials = (tick, ctl?.trials ?? []);
  $: benchmarking = (tick, ctl?.benchmarking ?? false);

  // Live: progress is the BROADCAST's, not the element's — the file may have
  // started downloading at any point, but the programme's clock is absolute.
  $: liveElapsed = live ? Math.min(liveOffset, liveDuration || liveOffset) : 0;
  $: progressPct = live
    ? (liveDuration > 0 ? (liveElapsed / liveDuration) * 100 : 0)
    : (duration > 0 ? (current / duration) * 100 : 0);
  $: bufferedPct = duration > 0 ? (buffered / duration) * 100 : 0;

  function clock(sec: number): string {
    if (!Number.isFinite(sec) || sec < 0) sec = 0;
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = Math.floor(sec % 60);
    const mm = String(m).padStart(h > 0 ? 2 : 1, '0');
    return `${h > 0 ? h + ':' : ''}${mm}:${String(s).padStart(2, '0')}`;
  }

  // ── Transport (no-ops in live mode, by design) ──────────────────
  function togglePlay(): void {
    if (!video || live) return;
    if (video.paused) void video.play(); else video.pause();
  }
  function seekTo(fraction: number): void {
    if (!video || live || !duration) return;
    video.currentTime = Math.max(0, Math.min(duration, fraction * duration));
  }
  function onScrub(e: MouseEvent): void {
    if (live) return;
    const el = e.currentTarget as HTMLElement;
    const r = el.getBoundingClientRect();
    seekTo((e.clientX - r.left) / r.width);
  }
  function nudge(by: number): void {
    if (!video || live) return;
    video.currentTime = Math.max(0, Math.min(duration || 0, video.currentTime + by));
  }
  function toggleMute(): void {
    if (!video) return;
    video.muted = !video.muted;
    muted = video.muted;
  }
  function setVolume(v: number): void {
    if (!video) return;
    video.volume = Math.max(0, Math.min(1, v));
    volume = video.volume;
    if (volume > 0 && video.muted) { video.muted = false; muted = false; }
  }
  function setRate(r: number): void {
    if (!video) return;
    video.playbackRate = r;
    rate = r;
    menu = '';
  }
  async function toggleFullscreen(): Promise<void> {
    if (!shell) return;
    if (document.fullscreenElement) await document.exitFullscreen().catch(() => {});
    else await shell.requestFullscreen().catch(() => {});
  }

  function onKey(e: KeyboardEvent): void {
    const t = e.target as HTMLElement | null;
    if (t && /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName)) return;
    switch (e.key) {
      case ' ': case 'k': if (!live) { e.preventDefault(); togglePlay(); } break;
      case 'ArrowLeft': if (!live) { e.preventDefault(); nudge(-5); } break;
      case 'ArrowRight': if (!live) { e.preventDefault(); nudge(5); } break;
      case 'm': toggleMute(); break;
      case 'f': void toggleFullscreen(); break;
      case 'c': if (ctl) ctl.toggle(); break;
    }
  }

  function wake(): void {
    idle = false;
    if (hideTimer) clearTimeout(hideTimer);
    hideTimer = setTimeout(() => { if (playing && !menu) idle = true; }, 2600);
  }

  async function run(fn: () => Promise<void>): Promise<void> {
    try { await fn(); } catch { /* the controller records the error */ }
  }
  /** "Inglés" for a source track, "Inglés → español" for a translation. */
  function trackLabel(t: SubTrack, _loc: string): string {
    const name = langName(t.lang, locale);
    const cap = name.charAt(0).toLocaleUpperCase(locale) + name.slice(1);
    if (t.kind === 'translation' && t.srcLang && t.srcLang !== t.lang) {
      const src = langName(t.srcLang, locale);
      return `${src.charAt(0).toLocaleUpperCase(locale) + src.slice(1)} → ${name}`;
    }
    return cap;
  }

  /** Where a track came from, in one word. */
  function kindLabel(kind: SubTrack['kind'], t: typeof tr): string {
    return kind ? t(`kind.${kind}`) : '';
  }
  const KIND_COLOR: Record<string, string> = {
    shipped: '#5B9BF7', transcribe: '#D4A84B', translation: '#3DD6C8', federated: '#A78BFA',
  };

  /**
   * Can this track be deleted?
   *
   * Only the ones we produced and cached locally. A `shipped` track is a file
   * that came with the media — on archive.org it is part of the item, listed
   * upstream. There is nothing on our side to remove, so the bin either 404s
   * or quietly does nothing, and either way the row is still there afterwards.
   * Offering an action that cannot work is worse than not offering it.
   */
  function deletable(t: SubTrack): boolean {
    return t.kind !== 'shipped';
  }

  onMount(() => {
    const onFs = () => { fullscreen = Boolean(document.fullscreenElement); };
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  });
  onDestroy(() => { if (hideTimer) clearTimeout(hideTimer); });
</script>

<svelte:window on:keydown={onKey} />

<!-- svelte-ignore a11y-no-static-element-interactions a11y-click-events-have-key-events -->
<div
  class="kp"
  class:kp-not-ready={!ready}
  class:idle
  class:live
  class:kp-sheet-open={menu === 'cc' && !!ctl}
  bind:this={shell}
  on:mousemove={wake}
  on:mouseleave={() => { if (playing) idle = true; }}
>
  <!-- svelte-ignore a11y-media-has-caption -->
  <video
    bind:this={video}
    {src}
    {poster}
    {autoplay}
    crossorigin={crossorigin}
    playsinline
    class="kp-video"
    on:click={() => { if (menu) menu = ''; else togglePlay(); }}
    on:play={() => { playing = true; wake(); }}
    on:pause={() => { playing = false; idle = false; }}
    on:timeupdate={() => { if (video) current = video.currentTime; }}
    on:durationchange={() => { if (video) duration = video.duration || 0; }}
    on:volumechange={() => { if (video) { volume = video.volume; muted = video.muted; } }}
    on:progress={() => {
      if (video && video.buffered.length) buffered = video.buffered.end(video.buffered.length - 1);
    }}
  ></video>

  <!-- Big centre affordance, on demand only — and never before there is
       something to play. -->
  {#if ready && !live && !playing}
    <button class="kp-big" on:click={togglePlay} aria-label={tr('play')}>▶</button>
  {/if}

  <!-- Caption overlay: our own render of the hidden track's active cues.
       While the subtitle sheet is open the captions move into the space left
       of it (and to the top on a narrow player), so the panel never covers
       the line you are reading. -->
  {#if cueText && showing}
    <div class="kp-caps" class:top={caption.position === 'top'}>
      <div class="kp-caps-box" style={capStyle}>
        {#each cueText.split('\n') as line}
          <div class="kp-caps-line">{line}</div>
        {/each}
      </div>
    </div>
  {/if}

  <slot name="overlay" />

  <!-- ── Subtitle sheet ────────────────────────────────────────────
       A card docked to the right edge, above the bar: tracks, the running
       job, translating (with the model picker) and the host's own sources. -->
  {#if menu === 'cc' && ctl}
    <div class="kp-sheet" role="dialog" aria-label={tr('subtitles')}>
      <Card title={tr('subtitles')} count={tracks.length > 0 && !pending ? tracks.length : ''} color="#D4A84B">
        <button slot="head" type="button" class="kp-close" aria-label={tr('close')} title={tr('close')}
                on:click={() => (menu = '')}>✕</button>

        {#if subsRunning && job}
          <!-- The one place the running job is reported in detail; the chip in
               the bar is the glanceable summary of the same `ctl.job`. -->
          <section class="kp-job-card" aria-live="polite">
            <div class="kp-job-top">
              <span class="ol-st live" style="--sc:#D4A84B"><i></i>{jobPhase}</span>
              {#if job.route}<span class="kp-job-route">{job.route}</span>{/if}
              <b class="kp-job-pct">{subsPct}%</b>
            </div>
            <div class="ol-meter" style="--oc:#D4A84B"><i style="width:{Math.max(3, subsPct)}%"></i></div>
            {#if jobDetail || jobModel}
              <p class="kp-job-detail">
                {jobDetail}{#if jobModel}{jobDetail ? ' · ' : ''}{tr('job.with', { model: jobModel.model })}{/if}
              </p>
            {/if}
            {#if job.hint && !job.route}<p class="kp-muted">{job.hint}</p>{/if}
            <div class="kp-job-actions">
              <Btn variant="danger" small on:click={() => run(() => ctl.cancel())}>{tr('job.cancel')}</Btn>
            </div>
          </section>
        {/if}

        {#if pending}
          <!-- ── Which model translates ──────────────────────────────
               Five that LifeKernl picked from Settings → AI, best first, each
               with why and what it costs for this film. -->
          <section class="kp-pick" aria-label={tr('pick.title', { lang: langName(pending.to, locale) })}>
            <h3 class="kp-pick-title">{tr('pick.title', { lang: langName(pending.to, locale) })}</h3>
            <p class="kp-muted">
              {pendingCues > 0 ? tr('pick.sub', { cues: pendingCues.toLocaleString(locale) }) : tr('pick.subUnknown')}
            </p>

            {#if optionsLoading}
              <div class="kp-pick-loading"><span class="kp-spin"></span>{tr('pick.loading')}</div>
            {:else if optionsError}
              <p class="kp-err">{tr('pick.error', { error: optionsError })}</p>
            {:else if options.length === 0}
              <p class="kp-muted kp-pick-empty">{tr('pick.empty')}</p>
            {:else}
              <ul class="ol-list kp-opts" role="radiogroup" aria-label={tr('pick.title', { lang: langName(pending.to, locale) })}>
                {#each options as o (translateModelKey(o))}
                  {@const key = translateModelKey(o)}
                  {@const on = key === pick}
                  <li>
                    <button type="button" class="ol-row kp-opt" class:on role="radio" aria-checked={on}
                            style="--oc:{o.recommended ? '#D4A84B' : '#22D3EE'}"
                            on:click={() => ctl.pickTranslateModel(key)}>
                      <span class="kp-mark" aria-hidden="true"></span>
                      <span class="kp-opt-main">
                        <span class="kp-opt-name">
                          <b>{o.model}</b>
                          {#if o.recommended}<span class="ol-chip" style="--c:#D4A84B">{tr('pick.recommended')}</span>{/if}
                        </span>
                        <span class="kp-opt-prov">
                          {o.providerName}{#if key === lastPick}&nbsp;·&nbsp;{tr('pick.last')}{/if}
                        </span>
                        <span class="kp-opt-why">
                          {#each o.reasons.filter((r) => r !== 'best_value' || !o.recommended).slice(0, 3) as r (r)}
                            <span class="ol-chip soft" style="--c:{REASON_COLOR[r] ?? '#94A3B8'}">{tr(`reason.${r}`)}</span>
                          {/each}
                          {#if o.recommended}
                            <span class="ol-chip soft" style="--c:#D4A84B">{tr('reason.best_value')}</span>
                          {/if}
                        </span>
                        {#if on && o.warnings.length > 0}
                          <span class="kp-opt-warn">{o.warnings.map((w) => tr(`warn.${w}`)).join(' · ')}</span>
                        {/if}
                      </span>
                      <span class="kp-opt-est">
                        <b>{costText(o)}</b>
                        <small>{tr('est.time', { time: fmtDuration(o.estimate.seconds) })}</small>
                      </span>
                    </button>
                  </li>
                {/each}
              </ul>
            {/if}

            <div class="kp-pick-actions">
              <Btn variant="ghost" small on:click={() => ctl.cancelTranslatePick()}>{tr('pick.back')}</Btn>
              <Btn small disabled={optionsLoading || !picked}
                   on:click={() => run(() => ctl.confirmTranslate())}>
                {tr('pick.start')}{#if picked}&nbsp;·&nbsp;{picked.model}{/if}
              </Btn>
            </div>
          </section>
        {:else}
          {#if tracks.length > 0}
            <!-- Mutually exclusive choices: radio semantics and a visible mark. -->
            <h3 class="kp-sec">{tr('cc.tracks')}</h3>
            <ul class="ol-list" role="radiogroup" aria-label={tr('cc.tracks')}>
              <li>
                <button type="button" class="ol-row kp-track" class:on={!showing} role="radio" aria-checked={!showing}
                        style="--oc:#94A3B8" on:click={() => ctl.off()}>
                  <span class="kp-mark" aria-hidden="true"></span>
                  <span class="ol-row-txt"><b>{tr('cc.off')}</b></span>
                </button>
              </li>
              {#each tracks as t (t.id)}
                {@const on = showing && activeTrack?.id === t.id}
                <li class="kp-track-li">
                  <button type="button" class="ol-row kp-track" class:on role="radio" aria-checked={on}
                          style="--oc:{KIND_COLOR[t.kind] ?? '#22D3EE'}"
                          on:click={() => run(() => ctl.show(t))}>
                    <span class="kp-mark" aria-hidden="true"></span>
                    <span class="ol-row-txt">
                      <b>{trackLabel(t, locale)}</b>
                      <small>
                        <span class="kp-kind" style="--c:{KIND_COLOR[t.kind] ?? '#94A3B8'}">{kindLabel(t.kind, tr)}</span>
                        {#if t.createdAt} · {age(t.createdAt)}{/if}
                      </small>
                    </span>
                  </button>
                  {#if allowManage && deletable(t)}
                    <button type="button" class="kp-del" title={tr('cc.delete', { name: trackLabel(t, locale) })}
                            aria-label={tr('cc.delete', { name: trackLabel(t, locale) })}
                            on:click={() => run(() => ctl.remove(t))}>
                      <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true"><path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>
                    </button>
                  {/if}
                </li>
              {/each}
            </ul>
          {/if}

          {#if !subsRunning}
            {#if tracks.length === 0}
              <p class="kp-muted">{tr('cc.empty')}</p>
              <div class="kp-gen">
                <Btn on:click={() => run(() => ctl.generate())}>{subsFailed ? tr('cc.retry') : tr('cc.generate')}</Btn>
                <small>{tr('cc.generate.hint')}</small>
              </div>
            {:else if allowTranslate && offerable.length > 0}
              <h3 class="kp-sec">{tr('cc.translateTo')}</h3>
              {#if !ctl.picksModel && models.length > 0}
                <!-- Hosts without the model picker keep the plain list. -->
                <select class="kp-model" value={pickedModel} on:change={(e) => ctl.setModel((e.currentTarget).value)}>
                  <option value="">{tr('cc.defaultModel')}</option>
                  {#each models as m (m.provider + ':' + m.id)}
                    <option value={m.id}>{m.label}{m.provider ? ` (${m.provider})` : ''}</option>
                  {/each}
                </select>
                {#if models.length > 1}
                  <Btn variant="ghost" small disabled={benchmarking} on:click={() => run(() => ctl.benchmark())}>
                    {benchmarking ? tr('cc.benchmarking') : tr('cc.benchmark')}
                  </Btn>
                {/if}
                {#each trials as t, i (t.model)}
                  <div class="kp-trial" class:win={i === 0 && t.score > 0}>
                    <span>{t.model}</span><b>{t.score > 0 ? t.score.toFixed(2) : '—'}</b><em>{t.note}</em>
                  </div>
                {/each}
              {/if}
              <div class="kp-langs">
                {#each offerable as l (l.code)}
                  <Chip label={langName(l.code, locale)} color="#22D3EE"
                        on:click={() => run(() => ctl.askTranslate(l.code, activeTrack?.lang))} />
                {/each}
              </div>
            {/if}
            {#if subsFailed && job?.error}<p class="kp-err">{job.error}</p>{/if}
          {/if}

          <!-- Host-supplied sources (cinema: the community layer over Nostr). -->
          <slot name="cc-extra" />
        {/if}
      </Card>
    </div>
  {/if}

  <div class="kp-bar">
    <!-- Progress. Live is READ-ONLY: a broadcast can't be scrubbed. -->
    <!-- svelte-ignore a11y-no-static-element-interactions a11y-click-events-have-key-events -->
    <div class="kp-seek" class:ro={live} on:click={onScrub}>
      {#if !live}<span class="kp-buf" style="width:{bufferedPct}%"></span>{/if}
      <span class="kp-fill" style="width:{progressPct}%"></span>
      {#if !live}<span class="kp-knob" style="left:{progressPct}%"></span>{/if}
    </div>

    <div class="kp-row">
      {#if live}
        <span class="ol-chip" style="--c:#F04770"><i></i>{tr('live')}</span>
      {:else}
        <button class="kp-btn kp-icon" on:click={togglePlay} aria-label={playing ? tr('pause') : tr('play')} title={playing ? tr('pause') : tr('play')}>
          {#if playing}
            <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><rect x="3.5" y="2.5" width="3" height="11" rx="1" fill="currentColor"/><rect x="9.5" y="2.5" width="3" height="11" rx="1" fill="currentColor"/></svg>
          {:else}
            <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M4 2.6v10.8a.6.6 0 0 0 .9.5l8.6-5.4a.6.6 0 0 0 0-1L4.9 2.1a.6.6 0 0 0-.9.5z" fill="currentColor"/></svg>
          {/if}
        </button>
      {/if}

      <span class="kp-time">
        {#if live}
          {clock(liveElapsed)} <em>/ {clock(liveDuration)}</em>
        {:else}
          {clock(current)} <em>/ {clock(duration)}</em>
        {/if}
      </span>

      <button class="kp-btn kp-icon" on:click={toggleMute} aria-label={muted ? tr('unmute') : tr('mute')} title={muted ? tr('unmute') : tr('mute')}>
        <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
          <path d="M2.5 6h2.2L8 3.2v9.6L4.7 10H2.5z" fill="currentColor"/>
          {#if muted || volume === 0}
            <path d="M10.5 6l3.5 4M14 6l-3.5 4" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>
          {:else}
            <path d="M10.4 5.6a3.2 3.2 0 0 1 0 4.8" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>
            {#if volume >= 0.5}<path d="M12.2 3.9a5.6 5.6 0 0 1 0 8.2" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>{/if}
          {/if}
        </svg>
      </button>
      <input
        class="kp-vol" type="range" min="0" max="1" step="0.02"
        value={muted ? 0 : volume}
        style="--v:{(muted ? 0 : volume) * 100}%"
        on:input={(e) => setVolume(+(e.currentTarget).value)}
        aria-label={tr('volume')}
      />

      <span class="kp-grow"></span>

      {#if subsRunning}
        <!-- Glanceable summary of the running job; the sheet has the detail. -->
        <button class="ol-chip soft kp-job-chip" style="--c:#D4A84B" title={jobDetail || job?.hint || ''}
                on:click={() => (menu = 'cc')}>
          <span class="kp-spin"></span>{jobPhase} · {subsPct}%{jobEta ? ` · ${tr('job.left', { eta: jobEta })}` : ''}
        </button>
      {/if}

      {#if ctl}
        <button
          class="kp-btn kp-cc" class:on={showing} class:open={menu === 'cc'}
          on:click={() => (menu = menu === 'cc' ? '' : 'cc')}
          aria-label={showing && activeTrack ? tr('subtitles.on', { lang: langName(activeTrack.lang, locale) }) : tr('subtitles')}
          aria-expanded={menu === 'cc'}
          title={showing && activeTrack ? tr('subtitles.on', { lang: langName(activeTrack.lang, locale) }) : tr('subtitles')}
        >
          <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><rect x="1.5" y="3" width="13" height="10" rx="2" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M4.5 9.5h3M9 9.5h2.5M4.5 7h7" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/></svg>
          {#if showing && activeTrack}<span>{activeTrack.lang.toUpperCase()}</span>{/if}
        </button>
      {/if}

      {#if ctl}
        <button class="kp-btn kp-aa" class:open={menu === 'style'} title={tr('captionStyle')} aria-label={tr('captionStyle')}
                on:click={() => (menu = menu === 'style' ? '' : 'style')}>Aa</button>
      {/if}

      {#if !live && speeds.length > 0}
        <button class="kp-btn kp-rate" class:open={menu === 'speed'} title={tr('speed')} aria-label={tr('speed')}
                on:click={() => (menu = menu === 'speed' ? '' : 'speed')}>
          {rate}×
        </button>
      {/if}

      <slot name="actions" />

      <button class="kp-btn kp-icon" on:click={toggleFullscreen}
              aria-label={fullscreen ? tr('exitFullscreen') : tr('fullscreen')} title={fullscreen ? tr('exitFullscreen') : tr('fullscreen')}>
        <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true">
          {#if fullscreen}
            <path d="M6 2.5V6H2.5M10 2.5V6h3.5M6 13.5V10H2.5M10 13.5V10h3.5" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>
          {:else}
            <path d="M2.5 6V2.5H6M13.5 6V2.5H10M2.5 10v3.5H6M13.5 10v3.5H10" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>
          {/if}
        </svg>
      </button>
    </div>

    {#if menu === 'speed'}
      <div class="kp-pop">
        <h3 class="ol-h">{tr('speed')}</h3>
        <div class="ol-seg kp-seg-col">
          {#each speeds as sp (sp)}
            <button class:on={rate === sp} on:click={() => setRate(sp)}>{sp}×</button>
          {/each}
        </div>
      </div>
    {/if}

    {#if menu === 'style'}
      <div class="kp-pop kp-pop-style">
        <h3 class="ol-h">{tr('captionStyle')}</h3>

        <label class="kp-srow">
          <span>{tr('style.size')}</span>
          <input type="range" min="14" max="72" step="1"
                 value={caption.fontSize}
                 on:input={(e) => updateCaption({ fontSize: +(e.currentTarget).value })} />
          <em>{caption.fontSize}px</em>
        </label>

        <div class="kp-srow">
          <span>{tr('style.font')}</span>
          <div class="ol-seg">
            {#each ['sans', 'serif', 'mono'] as f (f)}
              <button class:on={caption.fontFamily === f} on:click={() => updateCaption({ fontFamily: f })}>{tr(`style.font.${f}`)}</button>
            {/each}
          </div>
        </div>

        <label class="kp-srow">
          <span>{tr('style.color')}</span>
          <input type="color" value={caption.textColor}
                 on:input={(e) => updateCaption({ textColor: (e.currentTarget).value })} />
          <em>{caption.textColor}</em>
        </label>

        <label class="kp-srow">
          <span>{tr('style.backdrop')}</span>
          <input type="range" min="0" max="1" step="0.05"
                 value={caption.bgOpacity}
                 on:input={(e) => updateCaption({ bgOpacity: +(e.currentTarget).value })} />
          <em>{Math.round(caption.bgOpacity * 100)}%</em>
        </label>

        <div class="kp-srow">
          <span>{tr('style.edge')}</span>
          <div class="ol-seg">
            {#each ['none', 'outline', 'shadow'] as ed (ed)}
              <button class:on={caption.edge === ed} on:click={() => updateCaption({ edge: ed })}>{tr(`style.edge.${ed}`)}</button>
            {/each}
          </div>
        </div>

        <div class="kp-srow">
          <span>{tr('style.position')}</span>
          <div class="ol-seg">
            {#each ['bottom', 'top'] as pos (pos)}
              <button class:on={caption.position === pos} on:click={() => updateCaption({ position: pos })}>{tr(`style.position.${pos}`)}</button>
            {/each}
          </div>
        </div>
      </div>
    {/if}
  </div>
</div>

<style>
  .kp {
    --kp-sheet-w: min(380px, calc(100% - 24px));
    --kp-gold: var(--gold, #D4A84B);
    position:relative; width:100%; height:100%; background:#000; overflow:hidden;
    font-family: var(--font-body, system-ui);
  }
  .kp-video { width:100%; height:100%; display:block; object-fit:contain; background:#000; cursor:pointer }
  .kp.live .kp-video { cursor:default }

  .kp-big {
    position:absolute; inset:0; margin:auto; width:68px; height:68px; border-radius:50%;
    background:color-mix(in srgb, var(--surface-1, #17181B) 78%, transparent);
    border:1px solid var(--border-h, #41454D); color:var(--text-1, #F0F0ED);
    font-size:22px; cursor:pointer; backdrop-filter:blur(8px);
    transition: border-color .15s, color .15s, transform .15s;
  }
  .kp-big:hover { border-color:var(--kp-gold); color:var(--kp-gold); transform:scale(1.04) }

  /* ── Control bar ────────────────────────────────────────────── */
  .kp-bar {
    position:absolute; left:0; right:0; bottom:0; z-index:6; padding:0 14px 10px;
    background:linear-gradient(to top, rgba(10,11,13,.94) 0%, rgba(10,11,13,.7) 55%, transparent 100%);
    transition:opacity .25s ease, transform .25s ease;
  }
  .kp.idle .kp-bar { opacity:0; transform:translateY(8px); pointer-events:none }
  /* Nothing to control yet: hidden as a whole (and out of the a11y tree). */
  .kp.kp-not-ready .kp-bar { opacity:0; visibility:hidden; transform:translateY(8px); pointer-events:none }

  .kp-seek { position:relative; height:5px; border-radius:3px; background:rgba(255,255,255,.16); cursor:pointer; margin:0 0 8px }
  .kp-seek:hover { height:6px }
  .kp-seek.ro { cursor:default }
  .kp-buf { position:absolute; inset:0 auto 0 0; background:rgba(255,255,255,.2); border-radius:3px }
  .kp-fill {
    position:absolute; inset:0 auto 0 0; border-radius:3px;
    background:linear-gradient(90deg, #FBBF24, var(--kp-gold)); box-shadow:0 0 10px color-mix(in srgb, var(--kp-gold) 55%, transparent);
  }
  .kp-knob {
    position:absolute; top:50%; width:13px; height:13px; margin-left:-6.5px; border-radius:50%;
    background:var(--kp-gold); transform:translateY(-50%) scale(0); transition:transform .15s ease;
  }
  .kp-seek:hover .kp-knob { transform:translateY(-50%) scale(1) }

  .kp-row { display:flex; align-items:center; gap:6px; color:var(--text-1, #F0F0ED); line-height:1.2 }
  .kp-grow { flex:1 }
  .kp-btn {
    display:inline-flex; align-items:center; justify-content:center; gap:6px;
    min-width:34px; height:34px; padding:0 9px; border-radius:9px;
    background:none; border:1px solid transparent; color:var(--text-1, #F0F0ED); cursor:pointer;
    font:600 13px var(--font-body, system-ui); line-height:1;
    transition: background .15s, border-color .15s, color .15s;
  }
  .kp-btn:hover { background:rgba(255,255,255,.1) }
  .kp-btn.open { background:var(--surface-2, #1E2024); border-color:var(--border-h, #41454D) }
  .kp-btn:focus-visible { outline:2px solid var(--kp-gold); outline-offset:1px }
  .kp-cc.on { color:var(--kp-gold); border-color:color-mix(in srgb, var(--kp-gold) 50%, transparent) }
  .kp-cc span { font-size:11.5px; font-weight:800; letter-spacing:.04em }
  .kp-aa { font-family: Georgia, 'Times New Roman', serif; font-size:15px }
  .kp-rate { font-variant-numeric:tabular-nums }

  .kp-time { font-size:13px; font-variant-numeric:tabular-nums; white-space:nowrap; margin:0 4px; color:var(--text-1, #F0F0ED) }
  .kp-time em { font-style:normal; color:var(--text-3, #858A95) }

  .kp-vol {
    -webkit-appearance:none; appearance:none; width:84px; height:4px; border-radius:3px; cursor:pointer;
    background:linear-gradient(90deg, var(--text-1, #F0F0ED) var(--v, 100%), rgba(255,255,255,.2) var(--v, 100%));
  }
  .kp-vol::-webkit-slider-thumb { -webkit-appearance:none; width:12px; height:12px; border-radius:50%; background:var(--text-1, #F0F0ED); border:0 }
  .kp-vol::-moz-range-thumb { width:12px; height:12px; border-radius:50%; background:var(--text-1, #F0F0ED); border:0 }

  .kp-job-chip { height:26px; cursor:pointer; font-size:12px; gap:7px }
  .kp-spin {
    flex:none; width:10px; height:10px; border-radius:50%;
    border:1.6px solid color-mix(in srgb, var(--kp-gold) 25%, transparent); border-top-color:var(--kp-gold);
    animation:kp-spin .8s linear infinite;
  }
  @keyframes kp-spin { to { transform:rotate(360deg) } }

  /* ── Subtitle sheet ─────────────────────────────────────────── */
  .kp-sheet {
    position:absolute; z-index:7; top:12px; right:12px; bottom:66px; width:var(--kp-sheet-w);
    display:flex; flex-direction:column; min-height:0;
    /* The host may zero line-height around the <video>; the sheet is text. */
    line-height:1.4; text-align:left;
    color:var(--text-1, #F0F0ED);
    filter: drop-shadow(0 18px 40px rgba(0,0,0,.55));
  }
  .kp-sheet :global(.ol-card) {
    flex:1 1 auto; max-height:100%;
    background:
      radial-gradient(120% 120% at 0% 0%, color-mix(in srgb, var(--oc) 8%, transparent), transparent 55%),
      color-mix(in srgb, var(--surface-1, #17181B) 96%, transparent);
    backdrop-filter: blur(14px);
    gap:10px;
  }
  .kp-sheet :global(.ol-card > div:last-child) { gap:8px; overscroll-behavior:contain }
  /* The count sits right after the title; the close button takes the far end. */
  .kp-sheet :global(.ol-card > div:first-child > em) { margin-left:2px; color:var(--text-3, #858A95) }
  .kp-close {
    margin-left:auto; order:3; flex:none; width:28px; height:28px; border-radius:8px; cursor:pointer;
    border:1px solid var(--border-h, #41454D); background:var(--surface-2, #1E2024);
    color:var(--text-2, #B1B4BC); font-size:12px;
  }
  .kp-close:hover { color:var(--text-1, #F0F0ED) }

  .kp-sec { margin:6px 0 2px; font:800 11px var(--font-body, system-ui); text-transform:uppercase; letter-spacing:.08em; color:var(--text-3, #858A95) }
  .kp-muted { margin:0; font-size:13px; line-height:1.45; color:var(--text-2, #B1B4BC) }
  .kp-err { margin:4px 0 0; font-size:13px; line-height:1.45; color:#ffb4c2 }

  /* Track rows: the office-look row with a radio mark. */
  .kp-track-li { display:flex; align-items:center; gap:6px }
  .kp-track { min-height:44px; padding:7px 10px }
  .kp-track .ol-row-txt b { font-size:14.5px; font-family:var(--font-body, system-ui) }
  .kp-track .ol-row-txt small { font-size:12px; margin-top:2px }
  .kp-mark {
    flex:none; width:15px; height:15px; border-radius:50%; position:relative;
    border:1.6px solid color-mix(in srgb, var(--text-1, #F0F0ED) 35%, transparent);
  }
  .on > .kp-mark { border-color:var(--oc) }
  .on > .kp-mark::after { content:""; position:absolute; inset:2.6px; border-radius:50%; background:var(--oc); box-shadow:0 0 8px var(--oc) }
  .kp-kind { color:color-mix(in srgb, var(--c) 78%, white); font-weight:700 }
  .kp-del {
    flex:none; width:34px; height:34px; border-radius:9px; cursor:pointer;
    display:grid; place-items:center;
    border:1px solid var(--border, #2B2E34); background:var(--surface-2, #1E2024); color:var(--text-3, #858A95);
  }
  .kp-del:hover { color:#F43F5E; border-color:color-mix(in srgb, #F43F5E 50%, var(--border, #2B2E34)) }

  .kp-gen { display:flex; flex-direction:column; align-items:flex-start; gap:6px; margin-top:4px }
  .kp-gen small { font-size:12px; color:var(--text-3, #858A95) }
  .kp-langs { display:flex; flex-wrap:wrap; gap:6px }
  .kp-langs :global(.ol-chip) { height:30px; padding:0 12px; font-size:13px }

  /* The running job. */
  .kp-job-card {
    display:flex; flex-direction:column; gap:8px; padding:11px 12px; border-radius:12px;
    background:linear-gradient(160deg, color-mix(in srgb, var(--kp-gold) 12%, var(--surface-2, #1E2024)), var(--surface-2, #1E2024) 70%);
    border:1px solid color-mix(in srgb, var(--kp-gold) 30%, transparent);
  }
  .kp-job-top { display:flex; align-items:center; gap:8px; min-width:0 }
  .kp-job-top .ol-st { font-size:13px }
  .kp-job-route { font-size:12px; color:var(--text-3, #858A95); white-space:nowrap; overflow:hidden; text-overflow:ellipsis }
  .kp-job-pct { margin-left:auto; font-size:18px; font-weight:800; font-variant-numeric:tabular-nums; color:color-mix(in srgb, var(--kp-gold) 80%, white) }
  .kp-job-card .ol-meter { height:6px }
  .kp-job-card .ol-meter i { background:linear-gradient(90deg, #FBBF24, var(--kp-gold)); box-shadow:0 0 8px var(--kp-gold) }
  .kp-job-detail { margin:0; font-size:13px; color:var(--text-2, #B1B4BC); font-variant-numeric:tabular-nums }
  .kp-job-actions { display:flex; justify-content:flex-end }

  /* The model picker. */
  .kp-pick { display:flex; flex-direction:column; gap:10px }
  .kp-pick-title { margin:0; font:700 16px/1.3 var(--font-display, system-ui); color:var(--text-1, #F0F0ED) }
  .kp-pick-loading { display:flex; align-items:center; gap:10px; padding:16px 4px; font-size:13.5px; color:var(--text-2, #B1B4BC) }
  .kp-pick-empty { padding:10px 0 }
  .kp-opts { gap:6px }
  .kp-opt { align-items:flex-start; gap:10px; padding:10px 11px; min-height:64px }
  .kp-opt .kp-mark { margin-top:3px }
  .kp-opt-main { flex:1; min-width:0; display:flex; flex-direction:column; gap:3px }
  .kp-opt-name { display:flex; align-items:center; gap:7px; min-width:0 }
  .kp-opt-name b { font:700 14.5px/1.25 var(--font-body, system-ui); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; min-width:0 }
  .kp-opt-name .ol-chip { height:19px; padding:0 7px; font-size:9px; flex:none }
  .kp-opt-prov { font-size:12.5px; color:var(--text-2, #B1B4BC) }
  .kp-opt-why { display:flex; flex-wrap:wrap; gap:4px; margin-top:3px }
  .kp-opt-why .ol-chip { height:20px; padding:0 7px; font-size:10.5px }
  .kp-opt-warn { font-size:12px; color:#fbbf77; line-height:1.4 }
  .kp-opt-est { flex:none; display:flex; flex-direction:column; align-items:flex-end; gap:2px; text-align:right }
  .kp-opt-est b { font-size:13.5px; font-weight:800; font-variant-numeric:tabular-nums; color:color-mix(in srgb, var(--oc) 70%, white); white-space:nowrap }
  .kp-opt-est small { font-size:12px; color:var(--text-3, #858A95); white-space:nowrap }
  .kp-pick-actions { display:flex; justify-content:flex-end; gap:8px; position:sticky; bottom:-1px; padding-top:6px;
    background:linear-gradient(to top, var(--surface-1, #17181B) 70%, transparent) }

  .kp-model {
    width:100%; height:34px; padding:0 10px; border-radius:9px;
    background:var(--surface-2, #1E2024); border:1px solid var(--border-h, #41454D); color:var(--text-1, #F0F0ED);
    font:13px var(--font-body, system-ui); cursor:pointer;
  }
  .kp-trial { display:grid; grid-template-columns:1fr auto; gap:2px 8px; padding:6px 8px; border-radius:8px; background:var(--surface-2, #1E2024); font-size:12.5px; color:var(--text-2, #B1B4BC) }
  .kp-trial.win { color:var(--kp-gold) }
  .kp-trial em { grid-column:1 / -1; font-style:normal; font-size:11.5px; color:var(--text-3, #858A95) }

  /* ── Small popovers (speed, caption style) ───────────────────── */
  .kp-pop {
    position:absolute; right:14px; bottom:58px; z-index:7;
    min-width:220px; max-width:340px; padding:12px 14px; border-radius:14px;
    display:flex; flex-direction:column; gap:8px; line-height:1.4; text-align:left;
    background:color-mix(in srgb, var(--surface-1, #17181B) 96%, transparent); backdrop-filter:blur(14px);
    border:1px solid var(--border, #2B2E34); box-shadow:0 18px 44px -18px #000;
  }
  .kp-pop-style { width:340px }
  .kp-seg-col { flex-direction:column; align-items:stretch }
  .kp-seg-col button { justify-content:flex-start; font-variant-numeric:tabular-nums }
  .kp-srow { display:flex; align-items:center; gap:10px; font-size:13px; color:var(--text-1, #F0F0ED) }
  .kp-srow > span { flex:0 0 76px; color:var(--text-2, #B1B4BC); font-size:12.5px }
  .kp-srow input[type="range"] { flex:1; accent-color:var(--kp-gold); cursor:pointer; min-width:0 }
  .kp-srow input[type="color"] { width:32px; height:22px; padding:0; border:0; background:none; cursor:pointer }
  .kp-srow em { font-style:normal; font-variant-numeric:tabular-nums; font-size:12px; color:var(--text-3, #858A95); min-width:3.4em; text-align:right }
  .kp-srow .ol-seg { flex:1 }
  .kp-srow .ol-seg button { flex:1; justify-content:center; padding:0 8px; height:26px }

  /* ── Caption overlay (we paint it, so it can be styled) ─────── */
  .kp-caps {
    position:absolute; left:0; right:0; bottom:14%; z-index:5;
    display:flex; justify-content:center; align-items:flex-end;
    padding:0 8%; pointer-events:none;
    transition: right .2s ease, padding .2s ease;
  }
  .kp-caps.top { bottom:auto; top:6%; align-items:flex-start }
  /* The sheet is open: the captions centre in what is left of the picture. */
  .kp.kp-sheet-open .kp-caps { right:calc(var(--kp-sheet-w) + 24px); padding:0 3% }
  @media (max-width: 760px) {
    .kp.kp-sheet-open .kp-caps { right:0; bottom:auto; top:5%; padding:0 4% }
  }
  .kp-caps-box {
    display:inline-block; max-width:100%; text-align:center;
    line-height:1.25; font-weight:500; padding:.15em .65em;
  }
  .kp-caps-line { display:block }

  @media (prefers-reduced-motion: reduce) {
    .kp-caps, .kp-bar, .kp-btn, .kp-big { transition:none }
    .kp-spin { animation:none }
  }
</style>
