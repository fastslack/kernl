<script lang="ts">
  /**
   * First-run setup wizard — 7 steps (indexes live in `S` below):
   *   language (ES / EN / NL, persisted via setUserLocale)
   *   edition  (personal or business: which free extensions start active)
   *   AI provider: pick one from the kernel catalog, then connect it
   *       (tested with a real tool call before anything is saved)
   *   hire a team (depends on the edition)
   *   mail (optional)
   *   WhatsApp (optional)
   *   done
   *
   * Completion is recorded in localStorage as `kernl.setupComplete=1`,
   * which +layout.svelte checks to skip re-prompting on subsequent visits.
   */
  import { onMount } from 'svelte';
  import OfficeStep from '$lib/components/setup/OfficeStep.svelte';
  import { t, locale, setUserLocale, type Locale } from '$lib/i18n/index.js';
  import SetupChecklist from '$lib/components/settings/SetupChecklist.svelte';
  import MailConnectCard from '$lib/components/mail/MailConnectCard.svelte';
  import WhatsAppCard from '$lib/components/whatsapp/WhatsAppCard.svelte';
  import ProviderGrid from '$lib/components/llm/ProviderGrid.svelte';
  import ProviderConnect from '$lib/components/llm/ProviderConnect.svelte';
  import { fetchCatalog, type CatalogResponse, type ProbeResult } from '$lib/llm-connect.js';
  import EditionStep from '$lib/components/setup/EditionStep.svelte';
  import { fetchEdition, type EditionMode } from '$lib/edition.js';
  import { session, loadSession } from '$lib/session.js';
  import { SETUP_STEPS, visibleSetupSteps, canDoSetupStep, canSeeSetupChecklist } from '$lib/setup-steps.js';

  // ── Wizard state ──────────────────────────────────────────────
  // 7 steps: language -> edition -> provider -> hire a team -> mail -> WhatsApp
  // -> done. The team step exists because finishing setup on an empty 3D floor
  // is the worst first impression this product can make.
  // Named steps: inserting one used to mean hunting every numeric literal.
  const S = { lang: 0, edition: 1, llm: 2, team: 3, mail: 4, whatsapp: 5, done: 6 } as const;
  let edition: EditionMode = 'personal';
  let step = 0;

  // Step 0 — language
  type Lang = 'es' | 'en' | 'nl';
  $: chosenLang = $locale === 'es' || $locale === 'nl' ? $locale : 'en';
  $: chosenLangLabel = chosenLang === 'es' ? $t('setup.lang_es') : chosenLang === 'nl' ? $t('setup.lang_nl') : $t('setup.lang_en');
  async function pickLang(l: Lang): Promise<void> {
    await setUserLocale(l as Locale); // persists in localStorage immediately
  }

  // Step 1 — connect your AI
  let catalog: CatalogResponse | null = null;
  let catalogError = '';
  let chosenSlug = '';
  let connectedName = '';
  /** Set when the user leaves the AI step without a provider. */
  let aiSkipped = false;
  /** Why the kernel says no agent can run yet. Empty when it can. */
  let readinessMsg = '';

  $: chosenProvider = catalog?.providers.find((p) => p.slug === chosenSlug) ?? null;

  async function loadCatalog(): Promise<void> {
    try {
      catalog = await fetchCatalog();
      catalogError = '';
    } catch (e) {
      catalogError = e instanceof Error ? e.message : String(e);
    }
  }

  /**
   * The connect call already proved this provider answers with a tool call.
   * Readiness is rechecked anyway: it is the kernel's own verdict on the whole
   * chain, and the next step hires agents that depend on it.
   */
  async function onConnected(_e: CustomEvent<ProbeResult>): Promise<void> {
    connectedName = chosenProvider?.name ?? '';
    readinessMsg = '';
    const verdict = await recheckReadiness();
    if (!verdict.ok) {
      readinessMsg = verdict.detail || $t('setup.llm_not_agent_ready');
      return;
    }
    setTimeout(next, 700);
  }

  /**
   * Ask the kernel to run a real tool call against the configured chain.
   *
   * Separate from `connectProvider`'s own probe on purpose: that one proves
   * the provider just connected can run a tool call, this one is the kernel's
   * verdict on the whole chain (fallbacks included), which is what the next
   * step's agents actually depend on.
   */
  async function recheckReadiness(): Promise<{ ok: boolean; detail?: string }> {
    try {
      const r = await fetch('/api/llm/readiness/recheck', { method: 'POST', headers: { 'Content-Type': 'application/json' } });
      if (!r.ok) return { ok: false, detail: $t('setup.readiness_http', { status: String(r.status) }) };
      return (await r.json()) as { ok: boolean; detail?: string };
    } catch (e) {
      return { ok: false, detail: e instanceof Error ? e.message : String(e) };
    }
  }

  // ── Who is walking the wizard ─────────────────────────────────
  // /setup runs without the shell, so nothing else loads the session here.
  // Most steps configure the install (edition, AI, mail, WhatsApp) and a user
  // without those grants would only reach a 403; they are left out of the
  // walk instead (lib/setup-steps.ts). The kernel still refuses on its own.
  let llmReady: boolean | null = null;
  let whoReady: Promise<unknown> = Promise.resolve();

  async function loadLlmReady(): Promise<void> {
    try {
      const r = await fetch('/api/llm/readiness');
      if (!r.ok) return;
      const v = await r.json();
      if (v && typeof v.ok === 'boolean') llmReady = v.ok;
    } catch { /* unknown stays unknown */ }
  }

  $: visible = visibleSetupSteps($session, { aiSkipped, llmReady });
  $: position = Math.max(0, visible.indexOf(SETUP_STEPS[step])) + 1;
  $: total = visible.length;
  $: canConfigureAi = canDoSetupStep($session, 'llm');

  function scrollTop(): void {
    if (typeof window !== 'undefined') document.querySelector('.wizard .content')?.scrollTo({ top: 0, behavior: 'smooth' });
  }

  // ── Step transitions ──────────────────────────────────────────
  // Steps move over the visible list only, so a skipped step is never landed
  // on going forward or back. A skipped AI step also drops the team step
  // (see setup-steps.ts), so back from mail lands on the AI step again.
  async function next(): Promise<void> {
    await whoReady;
    const later = SETUP_STEPS.slice(step + 1).find((id) => visible.includes(id));
    if (later) step = SETUP_STEPS.indexOf(later);
    scrollTop();
  }
  function back(): void {
    const earlier = SETUP_STEPS.slice(0, step).reverse().find((id) => visible.includes(id));
    if (earlier) step = SETUP_STEPS.indexOf(earlier);
    scrollTop();
  }

  /**
   * Leave the AI step without a provider. The team step needs a model to hire
   * and greet, so it is skipped too; mail and WhatsApp still run.
   */
  function skipAi(): void {
    aiSkipped = true;
    chosenSlug = '';
    void next();
  }

  function finish(dest = '/settings?welcome=1'): void {
    try {
      localStorage.setItem('kernl.setupComplete', '1');
      // Mirror the legacy welcomeSeen flag so /welcome doesn't re-trigger.
      localStorage.setItem('kernl.welcomeSeen', '1');
    } catch { /* private browsing */ }
    // The kernel remembers it too, so no other browser walks into the wizard.
    void fetch('/api/setup/complete', { method: 'POST', keepalive: true }).catch(() => {});
    // Hard navigation, like /login does on success — not goto(). The wizard
    // runs in the shell-less layout, and a full load guarantees the dashboard
    // comes up against the post-setup server state instead of whatever the
    // pre-setup session had (or had not) fetched.
    window.location.href = dest;
  }

  onMount(() => {
    whoReady = Promise.all([loadSession(), loadLlmReady()]);
    // The provider catalog is a system read; only load it for whoever may
    // configure the AI (a null session is the pre-users install: everyone).
    void whoReady.then(() => { if (canDoSetupStep($session, 'llm')) void loadCatalog(); });
    // A repeated setup starts from the edition already chosen.
    fetchEdition().then((s) => { if (s.mode) edition = s.mode; }).catch(() => {});
  });

  $: stepLabel =
    step === S.lang ? $t('setup.step_language')
    : step === S.edition ? $t('setup.step_edition')
    : step === S.llm ? $t('setup.step_llm')
    : step === S.team ? $t('ux.team')
    : step === S.mail ? $t('setup.step_mail')
    : step === S.whatsapp ? $t('setup.step_whatsapp')
    : $t('setup.step_done');
</script>

<svelte:head>
  <title>{$t('setup.title')} — LifeKernl</title>
</svelte:head>

<div class="wizard">
  <!-- Subtle grid background -->
  <div class="bg-grid" aria-hidden="true"></div>

  <!-- Top bar: brand + lang toggle -->
  <header class="topbar">
    <div class="brand">
      <svg viewBox="0 0 64 64" aria-hidden="true">
        <defs>
          <linearGradient id="w-bg" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stop-color="#0d1020"/>
            <stop offset="100%" stop-color="#1a1f35"/>
          </linearGradient>
          <linearGradient id="w-core" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#6366f1"/>
            <stop offset="100%" stop-color="#4f46e5"/>
          </linearGradient>
          <linearGradient id="w-glow" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stop-color="#3dd6c8"/>
            <stop offset="100%" stop-color="#06b6d4"/>
          </linearGradient>
        </defs>
        <rect width="64" height="64" rx="14" fill="url(#w-bg)"/>
        <circle cx="32" cy="32" r="22" fill="none" stroke="#2a3050" stroke-width="2.5"/>
        <line x1="32" y1="10" x2="32" y2="22" stroke="#3dd6c8" stroke-width="1.5" opacity="0.6"/>
        <line x1="32" y1="42" x2="32" y2="54" stroke="#3dd6c8" stroke-width="1.5" opacity="0.6"/>
        <line x1="10" y1="32" x2="22" y2="32" stroke="#3dd6c8" stroke-width="1.5" opacity="0.6"/>
        <line x1="42" y1="32" x2="54" y2="32" stroke="#3dd6c8" stroke-width="1.5" opacity="0.6"/>
        <polygon points="32,20 42,26 42,38 32,44 22,38 22,26" fill="url(#w-core)" opacity="0.9"/>
        <text x="32" y="36" text-anchor="middle" font-family="system-ui,sans-serif" font-weight="800" font-size="14" fill="white">K</text>
        <circle cx="32" cy="10" r="3" fill="url(#w-glow)"/>
        <circle cx="32" cy="54" r="3" fill="url(#w-glow)"/>
        <circle cx="10" cy="32" r="3" fill="url(#w-glow)"/>
        <circle cx="54" cy="32" r="3" fill="url(#w-glow)"/>
      </svg>
      <div class="brand-text">
        <b>LifeKernl</b>
        <span>{$t('setup.brand_tagline')}</span>
      </div>
    </div>

    <div class="lang-toggle" role="group" aria-label={$t('setup.step_language')}>
      <button
        type="button"
        class:active={$locale === 'es'}
        aria-pressed={$locale === 'es'}
        on:click={() => pickLang('es')}>ES</button>
      <button
        type="button"
        class:active={$locale !== 'es' && $locale !== 'nl'}
        aria-pressed={$locale !== 'es' && $locale !== 'nl'}
        on:click={() => pickLang('en')}>EN</button>
      <button
        type="button"
        class:active={$locale === 'nl'}
        aria-pressed={$locale === 'nl'}
        on:click={() => pickLang('nl')}>NL</button>
    </div>
  </header>

  <!-- Progress -->
  <div class="progress-shell">
    <div class="progress-meta">
      <span class="step-label">{stepLabel}</span>
      <span class="step-count">{$t('setup.progress', { current: position, total })}</span>
    </div>
    <div class="progress-bar">
      <div class="progress-fill" style="width: {(position / total) * 100}%"></div>
    </div>
  </div>

  <main class="content">

    {#if step === S.lang}
      <!-- ─────────────────────────── Step 1 ─ Language ─── -->
      <section class="step-card">
        <h2>{$t('setup.lang_title')}</h2>
        <p class="step-lede">{$t('setup.lang_lede')}</p>

        <div class="option-grid three">
          <button
            type="button"
            class="option-card"
            class:selected={chosenLang === 'es'} aria-pressed={chosenLang === 'es'}
            on:click={() => pickLang('es')}>
            <span class="opt-radio" aria-hidden="true"></span>
            <div class="opt-body">
              <div class="opt-title">{$t('setup.lang_es')}</div>
              <div class="opt-desc">{$t('setup.lang_es_desc')}</div>
            </div>
            <span class="opt-flag" aria-hidden="true">ES</span>
          </button>

          <button
            type="button"
            class="option-card"
            class:selected={chosenLang === 'en'} aria-pressed={chosenLang === 'en'}
            on:click={() => pickLang('en')}>
            <span class="opt-radio" aria-hidden="true"></span>
            <div class="opt-body">
              <div class="opt-title">{$t('setup.lang_en')}</div>
              <div class="opt-desc">{$t('setup.lang_en_desc')}</div>
            </div>
            <span class="opt-flag" aria-hidden="true">EN</span>
          </button>

          <button
            type="button"
            class="option-card"
            class:selected={chosenLang === 'nl'} aria-pressed={chosenLang === 'nl'}
            on:click={() => pickLang('nl')}>
            <span class="opt-radio" aria-hidden="true"></span>
            <div class="opt-body">
              <div class="opt-title">{$t('setup.lang_nl')}</div>
              <div class="opt-desc">{$t('setup.lang_nl_desc')}</div>
            </div>
            <span class="opt-flag" aria-hidden="true">NL</span>
          </button>
        </div>

        <div class="step-nav end">
          <button class="btn-primary" on:click={next}>{$t('setup.btn_next')}</button>
        </div>
      </section>

    {:else if step === S.edition}
      <section class="step-card">
        <EditionStep on:done={(e) => { edition = e.detail; next(); }} />
      </section>

    {:else if step === S.llm}
      <!-- ─────────────────────────── Step 2 ─ Connect your AI ─── -->
      <section class="step-card llm-step">
        {#if !chosenProvider}
          <h2>{$t('llm.title')}</h2>
          <p class="step-lede">{$t('llm.lede')}</p>
          {#if catalogError}
            <p class="status err" role="alert">
              ⚠ {$t('setup.llm_load_error')}
              <button class="btn-ghost" on:click={() => { catalogError = ''; void loadCatalog(); }}>{$t('action.retry')}</button>
            </p>
          {:else if !catalog}
            <p class="status">{$t('welcome.setup_llm_loading')}</p>
          {:else}
            <ProviderGrid providers={catalog.providers} on:select={(e) => (chosenSlug = e.detail)} />
          {/if}
          <!-- Leaving without a provider is a legitimate way to install: the
               gate only covers the routes that call a model, and the dashboard
               banner links to the AI providers in Settings. -->
          <div class="step-nav">
            <button class="btn-ghost" on:click={back}>{$t('setup.btn_back')}</button>
            <button class="btn-ghost" on:click={skipAi} title={$t('setup.llm_later_hint')}>{$t('llm.skip')}</button>
          </div>
        {:else}
          {#key chosenProvider.slug}
            <ProviderConnect
              provider={chosenProvider}
              loginCommand={catalog?.claudeCodeLoginCommand ?? 'claude'}
              browserLogin={catalog?.claudeCodeBrowserLogin ?? false}
              pasteLogin={catalog?.claudeCodePasteLogin ?? false}
              on:back={() => (chosenSlug = '')}
              on:connected={onConnected}
            />
          {/key}
          {#if readinessMsg}
            <p class="status err" role="alert">⚠ {readinessMsg}</p>
          {/if}
        {/if}
      </section>

    {:else if step === S.team}
      <!-- ───────────────────── Step 3 ─ Hire a team ─── -->
      <section class="step-card">
        <OfficeStep mode={edition} on:done={() => { step = S.done; scrollTop(); }} />
      </section>

    {:else if step === S.mail}
      <!-- ─────────────────────── Step 4 ─ Connect mail ─── -->
      <section class="step-card llm-step">
        <button class="btn-ghost" on:click={() => { step = S.done; scrollTop(); }}>{$t('ux.later')}</button>
        <MailConnectCard mode="step" on:connected={next} on:skip={next} />
      </section>

    {:else if step === S.whatsapp}
      <!-- ─────────────────────── Step 5 ─ Connect WhatsApp ─── -->
      <section class="step-card llm-step">
        <WhatsAppCard mode="step" on:linked={next} on:skip={next} />
      </section>

    {:else}
      <!-- ─────────────────────────── Step 6 ─ Done ─── -->
      <section class="step-card done">
        <div class="done-medal" aria-hidden="true">
          <svg viewBox="0 0 64 64">
            <defs>
              <linearGradient id="medal" x1="0" y1="0" x2="1" y2="1">
                <stop offset="0%" stop-color="#3dd6c8"/>
                <stop offset="100%" stop-color="#06b6d4"/>
              </linearGradient>
            </defs>
            <circle cx="32" cy="32" r="28" fill="url(#medal)" opacity="0.15"/>
            <circle cx="32" cy="32" r="20" fill="url(#medal)" opacity="0.4"/>
            <path d="M22 32 L29 39 L43 25" stroke="#3dd6c8" stroke-width="3" fill="none" stroke-linecap="round" stroke-linejoin="round"/>
          </svg>
        </div>
        <h2>{$t('setup.done_title')}</h2>
        <p class="step-lede">{$t('setup.done_lede')}</p>

        <div class="summary">
          <div class="summary-row">
            <span class="summary-k">{$t('setup.done_lang')}</span>
            <span class="summary-v">{chosenLangLabel}</span>
          </div>
          {#if canConfigureAi}
            <div class="summary-row">
              <span class="summary-k">{$t('setup.done_llm')}</span>
              <span class="summary-v">{connectedName || $t('setup.done_llm_skipped')}</span>
            </div>
          {/if}
        </div>

        {#if aiSkipped || (!canConfigureAi && llmReady !== true)}
          {#if !canConfigureAi}<p>{$t('ux.needed')}</p>{/if}
          <details><summary>{$t('ux.demo')}</summary><p>{$t('ux.prompt')}</p><p>{$t('ux.agenda')}</p></details>
        {/if}
        {#if visible.includes('mail') || visible.includes('whatsapp')}
          <button class="btn-ghost" on:click={() => { step = visible.includes('mail') ? S.mail : S.whatsapp; scrollTop(); }}>{$t('ux.integrations')}</button>
        {/if}
        {#if canSeeSetupChecklist($session)}<SetupChecklist />{/if}

        <div class="step-nav center">
          {#if aiSkipped && canConfigureAi}
            <button class="btn-primary big" on:click={() => finish('/settings?section=ai&card=providers')}>{$t('setup.done_cta_connect_ai')}</button>
          {:else}
            <button class="btn-primary big" on:click={() => finish('/agents-flow')}>{$t('setup.done_cta_office')}</button>
          {/if}
          <button class="btn-ghost big" on:click={() => finish('/settings?welcome=1')}>{$t('setup.done_cta_settings')}</button>
        </div>

        <p class="reset-hint">
          {$t('setup.done_revisit')}
          <a href="/setup">{$t('setup.done_revisit_link')}</a>
        </p>
      </section>
    {/if}

  </main>
</div>

<style>
  .wizard {
    position: relative;
    height:100dvh; display:flex; flex-direction:column; box-sizing:border-box;
    background: radial-gradient(ellipse at top, #161a30 0%, #0d1020 50%, #07080c 100%);
    color: #e4e7f1;
    font-family: ui-sans-serif, system-ui, -apple-system, "Inter", "Segoe UI", sans-serif;
    padding: 24px 24px 96px;
    overflow-x: hidden;
  }

  .bg-grid {
    position: fixed;
    inset: 0;
    background-image:
      linear-gradient(rgba(99,102,241,0.04) 1px, transparent 1px),
      linear-gradient(90deg, rgba(99,102,241,0.04) 1px, transparent 1px);
    background-size: 48px 48px;
    pointer-events: none;
    z-index: 0;
  }

  .topbar, .progress-shell, .content { position: relative; z-index: 1; }

  /* ── Top bar ───────────────────────────────────────────── */
  .topbar {
    max-width: 1040px;
    margin: 8px auto 32px;
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
  }
  .brand { display: flex; align-items: center; gap: 12px; }
  .brand svg { width: 36px; height: 36px; flex-shrink: 0; }
  .brand-text { font-size: 13px; line-height: 1.3; }
  .brand-text b { display: block; color: #fff; font-size: 15px; }
  .brand-text span { color: #8b91a8; }

  .lang-toggle {
    display: inline-flex;
    border: 1px solid #232742;
    border-radius: 999px;
    overflow: hidden;
    font-family: ui-monospace, "SF Mono", Menlo, monospace;
  }
  .lang-toggle button {
    padding: 4px 12px;
    background: transparent;
    border: 0;
    color: #8b91a8;
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.08em;
    cursor: pointer;
    line-height: 1;
    transition: background 0.12s, color 0.12s;
  }
  .lang-toggle button:hover { color: #fff; }
  .lang-toggle button.active {
    background: linear-gradient(135deg, #6366f1, #4f46e5);
    color: #fff;
  }

  /* ── Progress bar ──────────────────────────────────────── */
  .progress-shell {
    max-width: 1040px;
    margin: 0 auto 32px;
  }
  .progress-meta {
    display: flex;
    justify-content: space-between;
    align-items: baseline;
    margin-bottom: 8px;
    font-family: ui-monospace, "SF Mono", Menlo, monospace;
  }
  .step-label {
    font-size: 13px;
    color: #fff;
    font-weight: 600;
  }
  .step-count {
    font-size: 11px;
    color: #abb2d0;
    letter-spacing: 0.08em;
    text-transform: uppercase;
  }
  .progress-bar {
    height: 3px;
    background: #1d2138;
    border-radius: 999px;
    overflow: hidden;
  }
  .progress-fill {
    height: 100%;
    background: linear-gradient(90deg, #6366f1, #3dd6c8);
    border-radius: 999px;
    transition: width 0.4s cubic-bezier(0.16, 1, 0.3, 1);
  }

  /* ── Content shell ─────────────────────────────────────── */
  .content {
    max-width: 1040px;
    margin: 0 auto;
  }

  /* ── Step card ─────────────────────────────────────────── */
  .step-card {
    background: rgba(255,255,255,0.015);
    border: 1px solid #1d2138;
    border-radius: 16px;
    padding: 36px 32px;
    box-shadow: 0 4px 32px rgba(0,0,0,0.3);
  }
  .step-card h2 {
    font-size: 24px;
    font-weight: 700;
    letter-spacing: -0.02em;
    margin: 0 0 8px;
    color: #fff;
  }
  .step-lede {
    max-width: 64ch;
    color: #b8bdd1;
    font-size: 14px;
    line-height: 1.6;
    margin: 0 0 28px;
  }

  /* The connect step has to fit one screen: grid + connect dialog, no scroll. */
  .llm-step { padding-top: 20px; padding-bottom: 20px; }
  .llm-step h2 { margin-bottom: 4px; }
  .llm-step .step-lede { margin-bottom: 10px; }

  /* ── Option cards (radio cards) ────────────────────────── */
  .option-grid {
    display: grid;
    gap: 10px;
  }
  /* The language step: three cards side by side, stacked on a narrow screen. */
  .option-grid.three { grid-template-columns: repeat(3, 1fr); }
  @media (max-width: 760px) {
    .option-grid.three { grid-template-columns: 1fr; }
  }
  .option-card {
    display: flex;
    align-items: flex-start;
    gap: 14px;
    text-align: left;
    padding: 18px 18px;
    background: rgba(99,102,241,0.04);
    border: 1px solid #232742;
    border-radius: 12px;
    cursor: pointer;
    color: inherit;
    font: inherit;
    transition: all 0.15s ease;
  }
  .option-card:hover {
    border-color: rgba(99,102,241,0.5);
    background: rgba(99,102,241,0.08);
  }
  .option-card.selected {
    border-color: #6366f1;
    background: rgba(99,102,241,0.12);
    box-shadow: 0 0 0 3px rgba(99,102,241,0.15), 0 4px 16px rgba(99,102,241,0.2);
  }
  .opt-radio {
    width: 18px;
    height: 18px;
    border-radius: 50%;
    border: 2px solid #3a3f5a;
    flex-shrink: 0;
    margin-top: 2px;
    transition: all 0.15s;
    position: relative;
  }
  .option-card.selected .opt-radio {
    border-color: #6366f1;
    background: #6366f1;
  }
  .option-card.selected .opt-radio::after {
    content: "";
    position: absolute;
    top: 3px;
    left: 3px;
    width: 8px;
    height: 8px;
    border-radius: 50%;
    background: #fff;
  }
  .opt-body { flex: 1; min-width: 0; }
  .opt-title {
    font-size: 15px;
    font-weight: 600;
    color: #fff;
    margin-bottom: 4px;
    display: flex;
    align-items: center;
    gap: 10px;
    flex-wrap: wrap;
  }
  .opt-desc {
    font-size: 13px;
    color: #b8bdd1;
    line-height: 1.5;
    margin: 0;
  }
  .opt-flag {
    font-size: 11px;
    font-weight: 700;
    letter-spacing: 0.16em;
    color: #abb2d0;
    font-family: ui-monospace, "SF Mono", Menlo, monospace;
    align-self: flex-start;
    margin-top: 4px;
  }
  /* ── Status messages ───────────────────────────────────── */
  .status {
    margin-top: 16px;
    padding: 10px 14px;
    border-radius: 8px;
    font-size: 13px;
    background: rgba(99,102,241,0.06);
    border: 1px solid #232742;
    color: #b8bdd1;
  }
  .status.err {
    background: rgba(255,100,100,0.08);
    border: 1px solid rgba(255,100,100,0.3);
    color: #ff8888;
  }

  /* ── Done step ─────────────────────────────────────────── */
  .step-card.done {
    text-align: center;
  }
  .done-medal {
    width: 80px;
    height: 80px;
    margin: 0 auto 20px;
  }
  .done-medal svg { width: 100%; height: 100%; }
  .step-card.done .step-lede { text-align: center; }
  .summary {
    text-align: left;
    margin: 0 0 16px;
    border: 1px solid #1d2138;
    border-radius: 10px;
    overflow: hidden;
  }
  .summary-row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 16px;
    padding: 12px 16px;
    font-size: 13px;
  }
  .summary-row + .summary-row { border-top: 1px solid #1d2138; }
  .summary-k {
    color: #8b91a8;
    font-family: ui-monospace, "SF Mono", Menlo, monospace;
    font-size: 11px;
    letter-spacing: 0.08em;
    text-transform: uppercase;
  }
  .summary-v { color: #fff; font-weight: 600; text-align: right; }
  .step-card.done :global(.checklist) { margin-bottom: 8px; }
  .reset-hint {
    margin-top: 28px;
    font-size: 11px;
    color: #abb2d0;
    font-family: ui-monospace, "SF Mono", Menlo, monospace;
  }
  .reset-hint a { color: #b9bdff; }
  .step-card summary { cursor: pointer; padding: 10px; }

  /* ── Buttons ───────────────────────────────────────────── */
  /* Sticks to the bottom of the card. The provider step is tall enough that
     Back/Continue fell below the fold on a laptop — the two controls that move
     the wizard forward were the ones you could not see. */
  /* Named `step-nav`, not `nav`: app.css styles `.nav` as the sidebar's
     vertical rail (column, flex: 1, its own scrollbar). This footer never set
     flex-direction, so the global one won and stacked Back above Skip in a
     153px-tall block — the single biggest reason the AI step did not fit a
     720px-tall laptop screen. */
  .step-nav {
    display: flex;
    flex-direction: row;
    justify-content: space-between;
    align-items: center;
    gap: 16px;
    margin-top: 24px;
    padding-top: 16px;
    border-top: 1px solid #1d2138;
    position: sticky;
    bottom: 0;
    background: linear-gradient(to top, #10132a 72%, rgba(16,19,42,0));
    padding-bottom: 4px;
    z-index: 2;
  }
  .step-nav > * { flex: none; }
  .step-nav.center { justify-content: center; border-top: 0; padding-top: 16px; }
  .step-nav.end { justify-content: flex-end; }

  .btn-primary, .btn-ghost {
    font-family: inherit;
    font-size: 14px;
    font-weight: 600;
    padding: 10px 20px;
    border-radius: 10px;
    cursor: pointer;
    transition: all 0.15s ease;
    border: 1px solid transparent;
  }
  .btn-primary {
    background: linear-gradient(135deg, #6366f1 0%, #4f46e5 100%);
    color: #fff;
    box-shadow: 0 4px 16px rgba(99,102,241,0.3), inset 0 1px 0 rgba(255,255,255,0.2);
  }
  .btn-primary:hover:not(:disabled) {
    transform: translateY(-1px);
    box-shadow: 0 8px 24px rgba(99,102,241,0.4), inset 0 1px 0 rgba(255,255,255,0.2);
    filter: brightness(1.05);
  }
  .btn-primary:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }
  .btn-primary.big {
    padding: 14px 32px;
    font-size: 15px;
    border-radius: 12px;
  }
  .btn-ghost {
    background: transparent;
    color: #b8bdd1;
    border-color: #232742;
  }
  .btn-ghost:hover:not(:disabled) {
    color: #fff;
    border-color: #6366f1;
    background: rgba(99,102,241,0.08);
  }
  .btn-ghost:disabled {
    opacity: 0.5;
    cursor: not-allowed;
  }

  /* ── Mobile ────────────────────────────────────────────── */
  @media (max-width: 540px) {
    .wizard { padding: 16px 16px 64px; }
    .step-card { padding: 24px 20px; }
    .topbar { flex-wrap: wrap; }
  }
  .wizard { padding:14px; }
  .wizard .content { width:100%; min-height:0; overflow:auto; flex:1; padding-bottom:24px; }
  .wizard .topbar, .wizard .progress-shell { width:100%; margin:0 auto 12px; flex:none; max-height:20%; overflow:auto; }
</style>
