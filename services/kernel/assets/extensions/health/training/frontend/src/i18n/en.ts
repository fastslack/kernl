import type { Dict } from "$shared/i18n";

const en: Dict = {
  // Tabs
  "tab.overview": "Overview",
  "tab.workout": "Workout",
  "tab.cardio": "Cardio",
  "tab.prs": "PRs",
  "tab.programs": "Programs",

  // Module not ready
  "empty.loading.title": "Training module loading...",
  "empty.loading.sub": "Start logging workouts to see your progress here.",

  // Overview — KPIs
  "kpi.total": "Total",
  "kpi.week": "This Week",
  "kpi.prs": "PRs",
  "kpi.noprogram": "No Program",

  // Overview — weekly volume
  "vol.title": "Weekly Volume",
  "vol.sub.one": "Last {n} week",
  "vol.sub.other": "Last {n} weeks",
  "vol.tip.workouts.one": "{n} workout",
  "vol.tip.workouts.other": "{n} workouts",
  "vol.tip.sets.one": "{n} set",
  "vol.tip.sets.other": "{n} sets",
  "vol.legend.workouts": "Workouts",
  "vol.legend.sets": "Sets",
  "vol.week": "W{n}",

  // Overview — recent activity
  "recent.workouts": "Recent Workouts",
  "recent.cardio": "Recent Cardio",
  "recent.title": "Recent",
  "recent.inprogress": "in progress",
  "recent.none.workouts": "No workouts yet",
  "recent.none.cardio": "No cardio sessions",
  "recent.delete": "Delete workout",
  "prs.latest": "Latest PRs",

  // Workout tab
  "start.title": "Ready to train?",
  "start.sub": "Start a workout to log sets in real-time",
  "start.cta": "Start Workout",
  "live.badge": "LIVE",
  "pr.flash": "NEW PR — {exercise}",
  "set.exercise": "Exercise",
  "set.reps": "Reps",
  "set.warmup.title": "Warmup set",
  "set.warmup.short": "W",
  "set.pr.short": "PR",
  "set.count.one": "{n} set",
  "set.count.other": "{n} sets",
  "set.number": "S{n}",
  "set.reps.one": "{n} rep",
  "set.reps.other": "{n} reps",
  "set.empty": "Log your first set above",
  "finish.cta": "Finish Workout",

  // Programs
  "prog.perweek": "{n}d/wk",
  "prog.meta": "{goal} · {difficulty} · {days}d/wk × {weeks}wks",
  "prog.empty.title": "No programs",
  "prog.empty.sub": "Create a training program via MCP tools to structure your workouts",

  // Modals
  "modal.cancel": "Cancel",
  "modal.start.title": "Start Workout",
  "modal.start.name": "Name *",
  "modal.start.name.placeholder": "Push Day A, Leg Day, Full Body...",
  "modal.start.type": "Type",
  "modal.start.feeling": "How are you feeling?",
  "modal.start.mood.tip": "Mood: {n}/10",
  "modal.start.fatigue": "Fatigue level",
  "modal.start.fatigue.tip": "Fatigue: {n}/10",
  "modal.start.go": "Start",
  "modal.finish.title": "Finish Workout",
  "modal.finish.sub.one": "{time} · {n} set logged",
  "modal.finish.sub.other": "{time} · {n} sets logged",
  "modal.finish.feeling": "How do you feel now?",
  "modal.finish.calories": "Estimated calories (optional)",
  "modal.finish.go": "Complete",
  "modal.delete.title": "Delete Workout?",
  "modal.delete.text": "This will permanently remove the workout and all its sets. This cannot be undone.",
  "modal.delete.go": "Delete",

  // Cardio tab
  "cardio.log.title": "Log Cardio Session",
  "cardio.sport": "Sport",
  "cardio.duration": "Duration (min)*",
  "cardio.distance": "Distance (m)",
  "cardio.avghr": "Avg HR (bpm)",
  "cardio.maxhr": "Max HR (bpm)",
  "cardio.calories": "Calories",
  "cardio.elevation": "Elevation (m)",
  "cardio.saving": "Saving...",
  "cardio.saved": "Saved!",
  "cardio.log.cta": "Log Session",
  "cardio.history": "History",
  "cardio.stat.time": "Time",
  "cardio.stat.dist": "Dist",
  "cardio.stat.pace": "Pace",
  "cardio.stat.hr": "HR",
  "cardio.none": "No cardio sessions yet",

  // PRs tab
  "prs.empty.title": "No records yet",
  "prs.empty.sub": "Log workouts and sets to track your personal records",

  // Sports / workout types
  "sport.strength": "Strength",
  "sport.cardio": "Cardio",
  "sport.running": "Running",
  "sport.cycling": "Cycling",
  "sport.swimming": "Swimming",
  "sport.rowing": "Rowing",
  "sport.hiking": "Hiking",
  "sport.walking": "Walking",
  "sport.elliptical": "Elliptical",
  "sport.jump_rope": "Jump Rope",
  "sport.yoga": "Yoga",
  "sport.boxing": "Boxing",
  "sport.sport": "Sport",
  "sport.football": "Football",
  "sport.basketball": "Basketball",
  "sport.tennis": "Tennis",
  "sport.crossfit": "CrossFit",
  "sport.calisthenics": "Calisthenics",
  "sport.other": "Other",

  // Exercise categories
  "category.strength": "strength",
  "category.cardio": "cardio",
  "category.flexibility": "flexibility",
  "category.balance": "balance",
  "category.sport": "sport",
  "category.custom": "custom",

  // PR types
  "prtype.weight": "weight",
  "prtype.reps": "reps",
  "prtype.time": "time",
  "prtype.distance": "distance",
  "prtype.volume": "volume",

  // Program fields
  "status.active": "active",
  "status.completed": "completed",
  "status.paused": "paused",
  "status.archived": "archived",
  "goal.strength": "strength",
  "goal.hypertrophy": "hypertrophy",
  "goal.endurance": "endurance",
  "goal.weight_loss": "weight loss",
  "goal.sport": "sport",
  "goal.general": "general",
  "goal.rehab": "rehab",
  "difficulty.beginner": "beginner",
  "difficulty.intermediate": "intermediate",
  "difficulty.advanced": "advanced",
  "difficulty.elite": "elite",

  // Errors
  "err.network": "Network error",
  "err.request": "Request failed: {status}",
};

export default en;
