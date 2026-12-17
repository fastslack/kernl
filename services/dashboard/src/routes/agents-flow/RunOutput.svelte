<script lang="ts">
  import { locale } from '$lib/i18n';
  import { formatRunOutput } from '$lib/run-format.js';
  import { resultSections } from '$lib/run-preview.js';

  export let text: string;
  const labels: Record<string, string[]> = {
    answer: ['Respuesta', 'Answer', 'Antwoord'],
    comment: ['Comentario', 'Comment', 'Opmerking'],
    summary: ['Resumen', 'Summary', 'Samenvatting'],
    reasoning: ['Fundamento', 'Reasoning', 'Onderbouwing'],
    evidence: ['Evidencia', 'Evidence', 'Bewijs'],
    unverified: ['Sin verificar', 'Unverified', 'Niet geverifieerd'],
    recommendation: ['Recomendación', 'Recommendation', 'Aanbeveling'],
    next_steps: ['Próximos pasos', 'Next steps', 'Volgende stappen'],
    text: ['Resultado', 'Result', 'Resultaat'],
    source: ['Ver original', 'View original', 'Origineel bekijken'],
  };
  $: lang = $locale === 'es' ? 0 : $locale === 'nl' ? 2 : 1;
  $: sections = resultSections(text);
</script>

{#if sections.length}
  {#each sections as section (section.key)}
    <div class="field">
      <strong>{labels[section.key][lang]}</strong>
      {#each section.lines as line, i (i)}
        <div class:bullet={section.lines.length > 1}>{line}</div>
      {/each}
    </div>
  {/each}
  {#key text}
    <details><summary>{labels.source[lang]}</summary><pre>{text}</pre></details>
  {/key}
{:else}
  {@html formatRunOutput(text)}
{/if}

<style>
  .field { margin: 0 0 9px; white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.45; }
  .field strong { display: block; color: var(--text-2); text-transform: uppercase; font: 700 10px/1.6 var(--font-body); letter-spacing: .08em; }
  .bullet { padding-left: 12px; position: relative; margin-top: 3px; }
  .bullet::before { content: '•'; position: absolute; left: 0; color: var(--oc, var(--gold)); }
  summary { cursor: pointer; color: var(--text-2); font-size: 11px; }
  pre { white-space: pre-wrap; overflow-wrap: anywhere; }
</style>
