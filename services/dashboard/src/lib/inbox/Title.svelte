<script lang="ts">
  /*
    A title in its voices: the ticket in mono, the kind of work in heavy capitals with its colour, the text in the
    reader's own size. The weight and the size of the text come from where it is placed.
  */
  import { titleParts } from './title.js';
  export let title: string;
  $: p = titleParts(title);
</script>

{#if p.ref}<span class="ref">{p.ref}{#if p.part}<i>:{p.part}</i>{/if}</span>{' '}{/if}{#if p.kind}<span class="kind k-{p.tone}">{p.kind}</span>{' '}{/if}{p.text}

<style>
  .ref { font-family: var(--font-mono); font-size: .92em; font-weight: 600; letter-spacing: 0; margin-right: .15em; color: #93c5fd; white-space: nowrap; }
  .ref i { font-style: normal; font-weight: 400; opacity: .7; }
  .kind { --k: #A5ABC0; padding: 0 4px; border-radius: 3px; font: 800 .74em/1.5 var(--font-display); letter-spacing: .05em; vertical-align: .1em; white-space: nowrap;
    color: color-mix(in srgb, var(--k) 80%, var(--text-1)); background: color-mix(in srgb, var(--k) 20%, transparent); }
  .k-bug { --k: #F43F5E; } .k-fix { --k: #FB923C; } .k-new { --k: #34D399; } .k-info { --k: #38BDF8; }
</style>
