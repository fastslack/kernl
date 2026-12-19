<script lang="ts">
  import { locale } from '$lib/i18n';
  import { agentSkinId } from './office3d/types.js';

  export let agent: { id: string; name: string; builtin_handler?: string; skin_id?: string; description?: string };
  export let color: string;
  export let running: boolean;
  export let activity: string;

  $: skin = agentSkinId(agent);
  $: labels = $locale === 'es' ? ['En actividad', 'Último resultado', 'En espera']
    : $locale === 'nl' ? ['Actief', 'Laatste resultaat', 'In rust'] : ['Working', 'Last result', 'Idle'];

  function renderAgent(canvas: HTMLCanvasElement) {
    let closed = false;
    let dispose: (() => void) | undefined;
    const id = agent.id;
    const skinId = skin;
    const tint = color;
    void import('./office3d/portrait.js').then(({ mountPortrait }) => {
      if (!closed) dispose = mountPortrait(canvas, id, skinId, tint, () => running);
    }).catch(() => { canvas.hidden = true; });
    return { destroy() { closed = true; dispose?.(); } };
  }
</script>

<div class="portrait" style="--tint: {color}">
  {#key JSON.stringify([agent.id, skin, color])}
    <canvas use:renderAgent width="320" height="200" aria-label="{agent.name} · 3D"></canvas>
  {/key}
  <div class="activity">
    <strong class:running><i></i>{running ? labels[0] : activity ? labels[1] : labels[2]}</strong>
    <p>{activity || agent.description || agent.name}</p>
  </div>
</div>

<style>
  .portrait { flex: none; display: flex; align-items: center; gap: 14px; margin: 10px 14px 0; background: linear-gradient(105deg, color-mix(in srgb, var(--tint) 14%, transparent), transparent); border: 1px solid var(--border); border-radius: 11px; overflow: hidden; }
  canvas { width: 160px; max-width: 32%; height: auto; background: radial-gradient(ellipse at 50% 80%, color-mix(in srgb, var(--tint) 24%, transparent), transparent 75%); }
  .activity { flex: 1; min-width: 0; padding: 7px 12px 7px 0; }
  strong { display: flex; align-items: center; gap: 7px; font-size: 10px; letter-spacing: .1em; text-transform: uppercase; color: var(--text-2); }
  i { width: 6px; height: 6px; background: currentColor; border-radius: 50%; }
  .running { color: #6ee7b7; }
  p { margin: 5px 0 0; font-size: 12px; line-height: 1.45; display: -webkit-box; -webkit-line-clamp: 3; line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; overflow-wrap: anywhere; }
  @media (max-height: 680px) { canvas { width: 108px; } p { -webkit-line-clamp: 2; line-clamp: 2; } }
</style>
