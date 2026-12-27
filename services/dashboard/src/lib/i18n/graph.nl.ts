import type { GraphKey } from "./graph.en.js";

// Exactly the keys of graph.en.ts: a missing or extra key is a compile error.
const nl: Record<GraphKey, string> = {
  "graph.title": "Graaf",
  "graph.sub": "Verken wat de graaf van LifeKernl bevat: kies een label of zoek, klik op een knooppunt om het te lezen en gebruik Uitvouwen om de buren erbij te halen.",
  "graph.search.placeholder": "Zoek een naam of titel…",
  "graph.search.button": "Zoeken",
  "graph.search.aria": "Zoeken in de graaf",
  "graph.results": "Resultaten",
  "graph.clear": "wissen",
  "graph.labels": "Labels",
  "graph.labels.empty": "De graaf is leeg of staat uit.",
  "graph.loading": "Laden…",
  "graph.depth": "Uitvouwdiepte",
  "graph.depth.1": "1 stap",
  "graph.depth.2": "2 stappen",
  "graph.clear_view": "Weergave wissen",
  "graph.counts": "{nodes} knooppunten · {links} verbindingen",
  "graph.no_name": "(geen naam)",
  "graph.expand": "Uitvouwen",
  "graph.focus": "Hierop focussen",
  "graph.loose": "Deze knooppunten hebben onderling geen relaties. Kies een knooppunt en vouw het uit, of probeer een ander label.",
  "graph.help": "Sleep om te draaien · scrol om te zoomen · klik met rechts op een knooppunt om het uit te vouwen",
};

export default nl;
