import type { Dict } from "$shared/i18n";

const es: Dict = {
  // Tabs
  "tab.overview": "Resumen",
  "tab.workout": "Entreno",
  "tab.cardio": "Cardio",
  "tab.prs": "Récords",
  "tab.programs": "Programas",

  // Module not ready
  "empty.loading.title": "Cargando el módulo de entrenamiento...",
  "empty.loading.sub": "Empezá a registrar entrenos para ver tu progreso acá.",

  // Overview — KPIs
  "kpi.total": "Total",
  "kpi.week": "Esta semana",
  "kpi.prs": "Récords",
  "kpi.noprogram": "Sin programa",

  // Overview — weekly volume
  "vol.title": "Volumen semanal",
  "vol.sub.one": "Última semana",
  "vol.sub.other": "Últimas {n} semanas",
  "vol.tip.workouts.one": "{n} entreno",
  "vol.tip.workouts.other": "{n} entrenos",
  "vol.tip.sets.one": "{n} serie",
  "vol.tip.sets.other": "{n} series",
  "vol.legend.workouts": "Entrenos",
  "vol.legend.sets": "Series",
  "vol.week": "S{n}",

  // Overview — recent activity
  "recent.workouts": "Entrenos recientes",
  "recent.cardio": "Cardio reciente",
  "recent.title": "Recientes",
  "recent.inprogress": "en curso",
  "recent.none.workouts": "Todavía no hay entrenos",
  "recent.none.cardio": "No hay sesiones de cardio",
  "recent.delete": "Eliminar entreno",
  "prs.latest": "Últimos récords",

  // Workout tab
  "start.title": "¿Listo para entrenar?",
  "start.sub": "Iniciá un entreno para registrar series en tiempo real",
  "start.cta": "Iniciar entreno",
  "live.badge": "EN VIVO",
  "pr.flash": "NUEVO RÉCORD — {exercise}",
  "set.exercise": "Ejercicio",
  "set.reps": "Reps",
  "set.warmup.title": "Serie de calentamiento",
  "set.warmup.short": "C",
  "set.pr.short": "PR",
  "set.count.one": "{n} serie",
  "set.count.other": "{n} series",
  "set.number": "S{n}",
  "set.reps.one": "{n} rep",
  "set.reps.other": "{n} reps",
  "set.empty": "Registrá tu primera serie arriba",
  "finish.cta": "Terminar entreno",

  // Programs
  "prog.perweek": "{n} d/sem",
  "prog.meta": "{goal} · {difficulty} · {days} d/sem × {weeks} sem",
  "prog.empty.title": "Sin programas",
  "prog.empty.sub": "Creá un programa de entrenamiento con las herramientas MCP para organizar tus entrenos",

  // Modals
  "modal.cancel": "Cancelar",
  "modal.start.title": "Iniciar entreno",
  "modal.start.name": "Nombre *",
  "modal.start.name.placeholder": "Empuje A, día de piernas, cuerpo completo...",
  "modal.start.type": "Tipo",
  "modal.start.feeling": "¿Cómo te sentís?",
  "modal.start.mood.tip": "Ánimo: {n}/10",
  "modal.start.fatigue": "Nivel de fatiga",
  "modal.start.fatigue.tip": "Fatiga: {n}/10",
  "modal.start.go": "Iniciar",
  "modal.finish.title": "Terminar entreno",
  "modal.finish.sub.one": "{time} · {n} serie registrada",
  "modal.finish.sub.other": "{time} · {n} series registradas",
  "modal.finish.feeling": "¿Cómo te sentís ahora?",
  "modal.finish.calories": "Calorías estimadas (opcional)",
  "modal.finish.go": "Completar",
  "modal.delete.title": "¿Eliminar el entreno?",
  "modal.delete.text": "Se van a eliminar para siempre el entreno y todas sus series. No se puede deshacer.",
  "modal.delete.go": "Eliminar",

  // Cardio tab
  "cardio.log.title": "Registrar sesión de cardio",
  "cardio.sport": "Deporte",
  "cardio.duration": "Duración (min)*",
  "cardio.distance": "Distancia (m)",
  "cardio.avghr": "FC media (bpm)",
  "cardio.maxhr": "FC máx. (bpm)",
  "cardio.calories": "Calorías",
  "cardio.elevation": "Desnivel (m)",
  "cardio.saving": "Guardando...",
  "cardio.saved": "¡Guardado!",
  "cardio.log.cta": "Registrar sesión",
  "cardio.history": "Historial",
  "cardio.stat.time": "Tiempo",
  "cardio.stat.dist": "Dist.",
  "cardio.stat.pace": "Ritmo",
  "cardio.stat.hr": "FC",
  "cardio.none": "Todavía no hay sesiones de cardio",

  // PRs tab
  "prs.empty.title": "Todavía no hay récords",
  "prs.empty.sub": "Registrá entrenos y series para seguir tus récords personales",

  // Sports / workout types
  "sport.strength": "Fuerza",
  "sport.cardio": "Cardio",
  "sport.running": "Correr",
  "sport.cycling": "Ciclismo",
  "sport.swimming": "Natación",
  "sport.rowing": "Remo",
  "sport.hiking": "Senderismo",
  "sport.walking": "Caminar",
  "sport.elliptical": "Elíptico",
  "sport.jump_rope": "Saltar la soga",
  "sport.yoga": "Yoga",
  "sport.boxing": "Boxeo",
  "sport.sport": "Deporte",
  "sport.football": "Fútbol",
  "sport.basketball": "Básquet",
  "sport.tennis": "Tenis",
  "sport.crossfit": "CrossFit",
  "sport.calisthenics": "Calistenia",
  "sport.other": "Otro",

  // Exercise categories
  "category.strength": "fuerza",
  "category.cardio": "cardio",
  "category.flexibility": "flexibilidad",
  "category.balance": "equilibrio",
  "category.sport": "deporte",
  "category.custom": "personalizado",

  // PR types
  "prtype.weight": "peso",
  "prtype.reps": "repeticiones",
  "prtype.time": "tiempo",
  "prtype.distance": "distancia",
  "prtype.volume": "volumen",

  // Program fields
  "status.active": "activo",
  "status.completed": "completado",
  "status.paused": "en pausa",
  "status.archived": "archivado",
  "goal.strength": "fuerza",
  "goal.hypertrophy": "hipertrofia",
  "goal.endurance": "resistencia",
  "goal.weight_loss": "bajar de peso",
  "goal.sport": "deporte",
  "goal.general": "general",
  "goal.rehab": "rehabilitación",
  "difficulty.beginner": "principiante",
  "difficulty.intermediate": "intermedio",
  "difficulty.advanced": "avanzado",
  "difficulty.elite": "élite",

  // Errors
  "err.network": "Error de red",
  "err.request": "Falló la solicitud: {status}",
};

export default es;
