import type { Dict } from "$shared/i18n";

const nl: Dict = {
  // Tabs
  "tab.overview": "Overzicht",
  "tab.workout": "Training",
  "tab.cardio": "Cardio",
  "tab.prs": "PR's",
  "tab.programs": "Programma's",

  // Module not ready
  "empty.loading.title": "Trainingsmodule laden...",
  "empty.loading.sub": "Leg trainingen vast om hier je voortgang te zien.",

  // Overview — KPIs
  "kpi.total": "Totaal",
  "kpi.week": "Deze week",
  "kpi.prs": "PR's",
  "kpi.noprogram": "Geen programma",

  // Overview — weekly volume
  "vol.title": "Volume per week",
  "vol.sub.one": "Afgelopen week",
  "vol.sub.other": "Afgelopen {n} weken",
  "vol.tip.workouts.one": "{n} training",
  "vol.tip.workouts.other": "{n} trainingen",
  "vol.tip.sets.one": "{n} set",
  "vol.tip.sets.other": "{n} sets",
  "vol.legend.workouts": "Trainingen",
  "vol.legend.sets": "Sets",
  "vol.week": "W{n}",

  // Overview — recent activity
  "recent.workouts": "Recente trainingen",
  "recent.cardio": "Recente cardio",
  "recent.title": "Recent",
  "recent.inprogress": "bezig",
  "recent.none.workouts": "Nog geen trainingen",
  "recent.none.cardio": "Geen cardiosessies",
  "recent.delete": "Training verwijderen",
  "prs.latest": "Nieuwste PR's",

  // Workout tab
  "start.title": "Klaar om te trainen?",
  "start.sub": "Start een training om sets in realtime vast te leggen",
  "start.cta": "Training starten",
  "live.badge": "LIVE",
  "pr.flash": "NIEUW PR — {exercise}",
  "set.exercise": "Oefening",
  "set.reps": "Reps",
  "set.warmup.title": "Warming-upset",
  "set.warmup.short": "W",
  "set.pr.short": "PR",
  "set.count.one": "{n} set",
  "set.count.other": "{n} sets",
  "set.number": "S{n}",
  "set.reps.one": "{n} rep",
  "set.reps.other": "{n} reps",
  "set.empty": "Leg hierboven je eerste set vast",
  "finish.cta": "Training afronden",

  // Programs
  "prog.perweek": "{n} d/wk",
  "prog.meta": "{goal} · {difficulty} · {days} d/wk × {weeks} wkn",
  "prog.empty.title": "Geen programma's",
  "prog.empty.sub": "Maak een trainingsprogramma via de MCP-tools om structuur in je trainingen te brengen",

  // Modals
  "modal.cancel": "Annuleren",
  "modal.start.title": "Training starten",
  "modal.start.name": "Naam *",
  "modal.start.name.placeholder": "Push-dag A, beendag, full body...",
  "modal.start.type": "Type",
  "modal.start.feeling": "Hoe voel je je?",
  "modal.start.mood.tip": "Stemming: {n}/10",
  "modal.start.fatigue": "Vermoeidheid",
  "modal.start.fatigue.tip": "Vermoeidheid: {n}/10",
  "modal.start.go": "Starten",
  "modal.finish.title": "Training afronden",
  "modal.finish.sub.one": "{time} · {n} set vastgelegd",
  "modal.finish.sub.other": "{time} · {n} sets vastgelegd",
  "modal.finish.feeling": "Hoe voel je je nu?",
  "modal.finish.calories": "Geschatte calorieën (optioneel)",
  "modal.finish.go": "Afronden",
  "modal.delete.title": "Training verwijderen?",
  "modal.delete.text": "De training en alle bijbehorende sets worden definitief verwijderd. Dit kan niet ongedaan worden gemaakt.",
  "modal.delete.go": "Verwijderen",

  // Cardio tab
  "cardio.log.title": "Cardiosessie vastleggen",
  "cardio.sport": "Sport",
  "cardio.duration": "Duur (min)*",
  "cardio.distance": "Afstand (m)",
  "cardio.avghr": "Gem. hartslag (bpm)",
  "cardio.maxhr": "Max. hartslag (bpm)",
  "cardio.calories": "Calorieën",
  "cardio.elevation": "Hoogtemeters (m)",
  "cardio.saving": "Opslaan...",
  "cardio.saved": "Opgeslagen!",
  "cardio.log.cta": "Sessie vastleggen",
  "cardio.history": "Geschiedenis",
  "cardio.stat.time": "Tijd",
  "cardio.stat.dist": "Afst.",
  "cardio.stat.pace": "Tempo",
  "cardio.stat.hr": "HS",
  "cardio.none": "Nog geen cardiosessies",

  // PRs tab
  "prs.empty.title": "Nog geen records",
  "prs.empty.sub": "Leg trainingen en sets vast om je persoonlijke records bij te houden",

  // Sports / workout types
  "sport.strength": "Kracht",
  "sport.cardio": "Cardio",
  "sport.running": "Hardlopen",
  "sport.cycling": "Fietsen",
  "sport.swimming": "Zwemmen",
  "sport.rowing": "Roeien",
  "sport.hiking": "Hiken",
  "sport.walking": "Wandelen",
  "sport.elliptical": "Crosstrainer",
  "sport.jump_rope": "Touwtjespringen",
  "sport.yoga": "Yoga",
  "sport.boxing": "Boksen",
  "sport.sport": "Sport",
  "sport.football": "Voetbal",
  "sport.basketball": "Basketbal",
  "sport.tennis": "Tennis",
  "sport.crossfit": "CrossFit",
  "sport.calisthenics": "Calisthenics",
  "sport.other": "Overig",

  // Exercise categories
  "category.strength": "kracht",
  "category.cardio": "cardio",
  "category.flexibility": "flexibiliteit",
  "category.balance": "balans",
  "category.sport": "sport",
  "category.custom": "aangepast",

  // PR types
  "prtype.weight": "gewicht",
  "prtype.reps": "herhalingen",
  "prtype.time": "tijd",
  "prtype.distance": "afstand",
  "prtype.volume": "volume",

  // Program fields
  "status.active": "actief",
  "status.completed": "voltooid",
  "status.paused": "gepauzeerd",
  "status.archived": "gearchiveerd",
  "goal.strength": "kracht",
  "goal.hypertrophy": "spiergroei",
  "goal.endurance": "uithoudingsvermogen",
  "goal.weight_loss": "afvallen",
  "goal.sport": "sport",
  "goal.general": "algemeen",
  "goal.rehab": "revalidatie",
  "difficulty.beginner": "beginner",
  "difficulty.intermediate": "gemiddeld",
  "difficulty.advanced": "gevorderd",
  "difficulty.elite": "elite",

  // Errors
  "err.network": "Netwerkfout",
  "err.request": "Verzoek mislukt: {status}",
};

export default nl;
