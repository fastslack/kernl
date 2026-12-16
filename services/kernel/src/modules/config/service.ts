import { readFileSync, writeFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import type { SqliteDb } from "../../core/db/sqlite.js";
import { defaultTimezone, type KernelConfig } from "../../core/config.js";
import type { EventBus } from "../../core/event-bus.js";
import { isoNow } from "../../core/helpers.js";
import { log } from "../../core/logger.js";
import type { AppSetting, SettingCategory, SettingDef } from "./types.js";
import type { LocalizedText } from "../../core/types.js";
import { legacyCredentialTarget, legacyToStoredPatch } from "../../core/llm/credentials-legacy.js";
import { saveProviderConfig } from "../../core/llm/credentials.js";
import { parseSpeed, parseSttEngine, parseTtsEngine } from "../../voice/settings.js";
import { toKernelLanguage } from "../../sdk/lang.js";

// ── Setting catalog ────────────────────────────────────────────────────────
// Each entry describes a known env-var. The `applyToConfig` function mutates
// the live KernelConfig object so services using that reference see the change
// immediately, without restart.
const SETTING_CATALOG: SettingDef[] = [
  // ── AI ────────────────────────────────────────────────────────────────────
  {
    key: "EMBEDDINGS_PROVIDER",
    label: { en: "Embeddings provider", es: "Proveedor de embeddings", nl: "Embeddings-provider" },
    description: {
      en: "Where the vectors for semantic search come from. \"local\" (default): an in-process multilingual model, on the GPU when that is faster and on the CPU otherwise — no LM Studio or key needed. \"auto\": the providers in your model chain that offer embeddings (LM Studio, OpenAI, NVIDIA, Ollama), with the local model as the last resort. \"lmstudio\": LM Studio only. Changing it re-embeds stored memory in the background.",
      es: "De dónde salen los vectores de la búsqueda por significado. \"local\" (por defecto): un modelo multilingüe que corre dentro de Kernl, en la GPU cuando es más rápida y si no en la CPU; no necesita LM Studio ni claves. \"auto\": los proveedores de tu cadena de modelos que ofrecen embeddings (LM Studio, OpenAI, NVIDIA, Ollama), con el modelo local como último recurso. \"lmstudio\": solo LM Studio. Al cambiarlo, la memoria guardada se vuelve a procesar en segundo plano.",
      nl: "Waar de vectoren voor semantisch zoeken vandaan komen. \"local\" (standaard): een meertalig model dat binnen Kernl draait, op de GPU als die sneller is en anders op de CPU — geen LM Studio of sleutel nodig. \"auto\": de providers in je modelketen die embeddings aanbieden (LM Studio, OpenAI, NVIDIA, Ollama), met het lokale model als laatste redmiddel. \"lmstudio\": alleen LM Studio. Als je dit wijzigt, wordt het opgeslagen geheugen op de achtergrond opnieuw verwerkt.",
    },
    category: "ai",
    type: "string",
    seedDefault: "local",
    applyToConfig: (v, c) => {
      const p = v.trim().toLowerCase();
      c.embeddings.provider = p === "auto" || p === "lmstudio" ? p : "local";
    },
  },
  {
    key: "EMBEDDINGS_DEVICE",
    label: { en: "Local embeddings device", es: "Dispositivo de los embeddings locales", nl: "Apparaat voor lokale embeddings" },
    description: {
      en: "\"auto\" (default) times the GPU provider of this platform (CoreML on macOS, DirectML on Windows, CUDA on Linux) against the CPU once and keeps the faster. \"cpu\", \"coreml\", \"dml\" or \"cuda\" pin one; a pinned GPU that fails falls back to the CPU.",
      es: "\"auto\" (por defecto) compara una vez la GPU de esta plataforma (CoreML en macOS, DirectML en Windows, CUDA en Linux) con la CPU y se queda con la más rápida. \"cpu\", \"coreml\", \"dml\" o \"cuda\" fijan uno; si la GPU fijada falla, se usa la CPU.",
      nl: "\"auto\" (standaard) vergelijkt één keer de GPU-provider van dit platform (CoreML op macOS, DirectML op Windows, CUDA op Linux) met de CPU en houdt de snelste aan. \"cpu\", \"coreml\", \"dml\" of \"cuda\" leggen er één vast; als een vastgelegde GPU faalt, wordt de CPU gebruikt.",
    },
    category: "ai",
    type: "string",
    seedDefault: "auto",
  },
  {
    key: "LMSTUDIO_MODEL",
    label: { en: "LM Studio Model ID", es: "ID de modelo de LM Studio", nl: "Model-ID van LM Studio" },
    description: { en: "Model identifier as exposed by LM Studio's local server (e.g. \"qwen3-1.7b\" or \"qwen3.5-9b\"). Required to enable LM Studio as a subtitle translation engine — leave blank to disable.", es: "Identificador del modelo tal como lo expone el servidor local de LM Studio (por ejemplo \"qwen3-1.7b\" o \"qwen3.5-9b\"). Necesario para usar LM Studio como motor de traducción de subtítulos.", nl: "Model-ID zoals de lokale server van LM Studio die aanbiedt (bijv. \"qwen3-1.7b\" of \"qwen3.5-9b\"). Vereist om LM Studio als vertaalmotor voor ondertitels te gebruiken — laat leeg om uit te schakelen." },
    category: "ai",
    type: "string",
    applyToConfig: (_v, _c) => { process.env.LMSTUDIO_MODEL = _v; },
  },
  {
    key: "OLLAMA_BASE_URL",
    label: { en: "Ollama Base URL", es: "URL base de Ollama", nl: "Basis-URL van Ollama" },
    description: { en: "Default points to the docker-compose ollama-bridge sidecar (port 11435) which forwards to Ollama's loopback (127.0.0.1:11434) on the host.", es: "Por defecto apunta al sidecar ollama-bridge de docker-compose (puerto 11435), que reenvía al loopback de Ollama (127.0.0.1:11434) en el host.", nl: "Verwijst standaard naar de ollama-bridge-sidecar van docker-compose (poort 11435), die doorstuurt naar de loopback van Ollama (127.0.0.1:11434) op de host." },
    category: "ai",
    type: "string",
    applyToConfig: (_v, _c) => { process.env.OLLAMA_URL = _v; process.env.OLLAMA_BASE_URL = _v; },
  },
  {
    key: "OLLAMA_MODEL",
    label: { en: "Ollama Model ID", es: "ID de modelo de Ollama", nl: "Model-ID van Ollama" },
    description: { en: "Model identifier as it appears in `ollama list` (e.g. \"llama3.2:3b\" or \"qwen2.5:7b\"). Required to enable Ollama as a subtitle translation engine — leave blank to disable.", es: "Identificador del modelo tal como aparece en `ollama list` (por ejemplo \"llama3.2:3b\" o \"qwen2.5:7b\"). Necesario para usar Ollama como motor de traducción de subtítulos.", nl: "Model-ID zoals die in `ollama list` staat (bijv. \"llama3.2:3b\" of \"qwen2.5:7b\"). Vereist om Ollama als vertaalmotor voor ondertitels te gebruiken — laat leeg om uit te schakelen." },
    category: "ai",
    type: "string",
    applyToConfig: (_v, _c) => { process.env.OLLAMA_MODEL = _v; },
  },
  {
    key: "OLLAMA_API_KEY",
    label: { en: "Ollama API Key", es: "Clave API de Ollama", nl: "API-sleutel van Ollama" },
    description: { en: "Optional bearer token if your Ollama server requires auth. Default Ollama installs need none.", es: "Token opcional si tu servidor de Ollama pide autenticación. Las instalaciones estándar de Ollama no lo necesitan.", nl: "Optioneel bearer-token als je Ollama-server authenticatie vereist. Standaardinstallaties van Ollama hebben er geen nodig." },
    category: "ai",
    type: "secret",
    sensitive: true,
    applyToConfig: (_v, _c) => { process.env.OLLAMA_API_KEY = _v; },
  },
  {
    key: "GROK_TRANSLATE_MODEL",
    label: { en: "Grok Translation Model", es: "Modelo de traducción de Grok", nl: "Vertaalmodel van Grok" },
    description: { en: "Grok model used for subtitle translation. Cheapest: 'grok-3-mini' (~$0.01 per movie). For better quality at higher cost: 'grok-4-fast-non-reasoning' or 'grok-3'. Avoid reasoning variants — they bill thinking tokens you don't need.", es: "Modelo de Grok usado para traducir subtítulos. El más barato: 'grok-3-mini' (~USD 0,01 por película). Mejor calidad a mayor costo: 'grok-4-fast-non-reasoning'.", nl: "Grok-model voor het vertalen van ondertitels. Goedkoopst: 'grok-3-mini' (~$ 0,01 per film). Betere kwaliteit tegen hogere kosten: 'grok-4-fast-non-reasoning' of 'grok-3'. Vermijd reasoning-varianten — die rekenen denktokens af die je niet nodig hebt." },
    category: "ai",
    type: "string",
    applyToConfig: (_v, _c) => { process.env.GROK_TRANSLATE_MODEL = _v; },
  },
  // ── Voice (src/voice) — read live, so a change applies to the next utterance.
  {
    key: "VOICE_ENABLED",
    seedDefault: "true",
    label: { en: "Voice", es: "Voz", nl: "Spraak" },
    description: { en: "Talk to the Chief: mic button in the dashboard, voice notes on Telegram.", es: "Hablar con el Chief: botón de micrófono en el dashboard y notas de voz por Telegram.", nl: "Praat met de Chief: microfoonknop in het dashboard, spraakberichten via Telegram." },
    category: "ai",
    type: "boolean",
    applyToConfig: (v, c) => { c.voice.enabled = v !== "false"; },
  },
  {
    key: "VOICE_STT_ENGINE",
    seedDefault: "auto",
    label: { en: "Voice — listening engine", es: "Voz — motor para escuchar", nl: "Spraak — luistermotor" },
    description: { en: "auto (whisper.cpp → Groq → OpenAI) | whispercpp | groq | openai. whisper.cpp runs locally and reuses Cinema's models.", es: "auto (whisper.cpp → Groq → OpenAI) | whispercpp | groq | openai. whisper.cpp corre local y usa los mismos modelos que Cinema.", nl: "auto (whisper.cpp → Groq → OpenAI) | whispercpp | groq | openai. whisper.cpp draait lokaal en gebruikt dezelfde modellen als Cinema." },
    category: "ai",
    type: "string",
    applyToConfig: (v, c) => { c.voice.sttEngine = parseSttEngine(v); },
  },
  {
    key: "VOICE_WHISPER_MODEL",
    label: { en: "Voice — whisper model", es: "Voz — modelo de whisper", nl: "Spraak — whisper-model" },
    description: { en: "Empty = large-v3-turbo with a GPU, small without. Others: base, medium, large-v3.", es: "Vacío = large-v3-turbo con GPU, small sin GPU. Otros: base, medium, large-v3.", nl: "Leeg = large-v3-turbo met GPU, small zonder. Andere: base, medium, large-v3." },
    category: "ai",
    type: "string",
    applyToConfig: (v, c) => { c.voice.whisperModel = v.trim(); },
  },
  {
    key: "VOICE_LANGUAGE",
    seedDefault: "es",
    label: { en: "Voice — language", es: "Voz — idioma", nl: "Spraak — taal" },
    description: { en: "Two-letter code (es, en, pt…), or auto to detect it each time (slower, and short phrases get misdetected).", es: "Código de dos letras (es, en, pt…), o auto para detectarlo cada vez (más lento, y en frases cortas se equivoca).", nl: "Tweeletterige code (es, en, pt…), of auto om de taal elke keer te detecteren (trager, en bij korte zinnen gaat het vaker mis)." },
    category: "ai",
    type: "string",
    applyToConfig: (v, c) => { c.voice.language = v.trim().toLowerCase() || "es"; },
  },
  {
    key: "VOICE_TTS_ENGINE",
    seedDefault: "auto",
    label: { en: "Voice — speaking engine", es: "Voz — motor para hablar", nl: "Spraak — spreekmotor" },
    description: { en: "auto (Piper → OpenAI → ElevenLabs) | piper | openai | elevenlabs. Piper is local and free.", es: "auto (Piper → OpenAI → ElevenLabs) | piper | openai | elevenlabs. Piper es local y gratis.", nl: "auto (Piper → OpenAI → ElevenLabs) | piper | openai | elevenlabs. Piper is lokaal en gratis." },
    category: "ai",
    type: "string",
    applyToConfig: (v, c) => { c.voice.ttsEngine = parseTtsEngine(v); },
  },
  {
    key: "VOICE_TTS_VOICE",
    label: { en: "Voice — voice", es: "Voz — voz", nl: "Spraak — stem" },
    description: { en: "Female or male, from Argentina, Mexico, Spain… Pick it in the list and press ▶ to hear it first. Empty = the default for the language.", es: "Mujer u hombre, de Argentina, México, España… Elegila en la lista y tocá ▶ para escucharla antes. Vacío = la de cada idioma.", nl: "Vrouw of man, uit Argentinië, Mexico, Spanje… Kies er een in de lijst en druk op ▶ om hem eerst te beluisteren. Leeg = de standaardstem van de taal." },
    category: "ai",
    type: "string",
    applyToConfig: (v, c) => { c.voice.ttsVoice = v.trim(); },
  },
  {
    key: "VOICE_TTS_SPEED",
    seedDefault: "1",
    label: { en: "Voice — speed", es: "Voz — velocidad", nl: "Spraak — snelheid" },
    description: { en: "0.5 to 2. Default 1.", es: "De 0,5 a 2. Por defecto 1.", nl: "0,5 tot 2. Standaard 1." },
    category: "ai",
    type: "number",
    applyToConfig: (v, c) => { c.voice.ttsSpeed = parseSpeed(v); },
  },
  {
    key: "ELEVENLABS_API_KEY",
    label: { en: "ElevenLabs API Key", es: "Clave API de ElevenLabs", nl: "API-sleutel van ElevenLabs" },
    description: { en: "API key for ElevenLabs text-to-speech.", es: "Clave API de ElevenLabs (texto a voz).", nl: "API-sleutel voor tekst-naar-spraak van ElevenLabs." },
    category: "ai",
    type: "secret",
    sensitive: true,
    applyToConfig: (v, c) => { c.voice.elevenLabsApiKey = v; },
  },
  {
    key: "WEBINTEL_DEFAULT_LLM",
    label: { en: "Web Intelligence Default LLM", es: "LLM por defecto de Inteligencia Web", nl: "Standaard-LLM voor Web Intelligence" },
    description: { en: "Default LLM provider for web research (claude | openai | lmstudio).", es: "Proveedor LLM por defecto para investigación web (claude | openai | lmstudio).", nl: "Standaard LLM-provider voor webonderzoek (claude | openai | lmstudio)." },
    category: "ai",
    type: "string",
    applyToConfig: (v, c) => { c.webIntel.defaultLlm = v; },
  },
  {
    key: "BRAVE_API_KEY",
    label: { en: "Brave Search API Key", es: "Clave API de Brave Search", nl: "API-sleutel van Brave Search" },
    description: { en: "API key for Brave Search (web-intel module).", es: "Clave API de Brave Search (módulo web-intel).", nl: "API-sleutel voor Brave Search (module web-intel)." },
    category: "ai",
    type: "secret",
    sensitive: true,
    applyToConfig: (v, c) => { c.webIntel.braveApiKey = v; },
  },

  // ── Chat ──────────────────────────────────────────────────────────────────
  {
    key: "CHAT_DEFAULT_PROVIDER",
    label: { en: "Chat Default Provider", es: "Proveedor por defecto del chat", nl: "Standaardprovider voor chat" },
    description: { en: "Default LLM provider for chat: claude | openai | lmstudio.", es: "Proveedor LLM por defecto del chat: claude | openai | lmstudio.", nl: "Standaard LLM-provider voor chat: claude | openai | lmstudio." },
    category: "chat",
    type: "string",
    applyToConfig: (v, c) => { c.chat.defaultProvider = v; },
  },
  {
    key: "CHAT_DEFAULT_MODEL",
    label: { en: "Chat Default Model", es: "Modelo por defecto del chat", nl: "Standaardmodel voor chat" },
    description: { en: "Default model name for chat, e.g. claude-sonnet-4-5.", es: "Modelo por defecto del chat, por ejemplo claude-sonnet-4-5.", nl: "Standaardmodel voor chat, bijv. claude-sonnet-4-5." },
    category: "chat",
    type: "string",
    applyToConfig: (v, c) => { c.chat.defaultModel = v; },
  },
  {
    key: "CHAT_PREFERRED_PROVIDER",
    label: { en: "Chat Last-Picked Provider", es: "Proveedor elegido en el chat", nl: "Laatst gekozen provider in chat" },
    description: {
      en: "Provider last picked in a chat; new chats start on it. Saved automatically when you pick a model. Chat only — other LLM calls keep their own defaults.",
      es: "Proveedor elegido por última vez en un chat; los chats nuevos arrancan con él. Se guarda solo al elegir un modelo. Solo afecta al chat: las demás llamadas LLM mantienen sus valores por defecto.",
      nl: "Provider die het laatst in een chat is gekozen; nieuwe chats starten ermee. Wordt automatisch opgeslagen als je een model kiest. Alleen voor chat — andere LLM-aanroepen houden hun eigen standaardwaarden.",
    },
    category: "chat",
    type: "string",
    applyToConfig: (v, c) => { c.chat.preferredProvider = v; },
  },
  {
    key: "CHAT_PREFERRED_MODEL",
    label: { en: "Chat Last-Picked Model", es: "Modelo elegido en el chat", nl: "Laatst gekozen model in chat" },
    description: {
      en: "Model last picked in a chat; empty means the provider's own default. Saved automatically when you pick a model.",
      es: "Modelo elegido por última vez en un chat; vacío es el modelo por defecto del proveedor. Se guarda solo al elegir un modelo.",
      nl: "Model dat het laatst in een chat is gekozen; leeg betekent het standaardmodel van de provider. Wordt automatisch opgeslagen als je een model kiest.",
    },
    category: "chat",
    type: "string",
    applyToConfig: (v, c) => { c.chat.preferredModel = v; },
  },
  {
    key: "CHAT_SYSTEM_PROMPT",
    label: { en: "Chat System Prompt", es: "Prompt de sistema del chat", nl: "Systeemprompt voor chat" },
    description: { en: "System prompt prepended to every chat conversation.", es: "Prompt de sistema que se antepone a cada conversación.", nl: "Systeemprompt die aan elk chatgesprek voorafgaat." },
    category: "chat",
    type: "string",
    applyToConfig: (v, c) => { c.chat.systemPrompt = v; },
  },
  {
    key: "CHAT_CONTEXT_BUDGET",
    label: { en: "Chat Context Budget", es: "Presupuesto de contexto del chat", nl: "Contextbudget voor chat" },
    description: { en: "Max tokens of context injected per message (default 2000).", es: "Máximo de tokens de contexto inyectados por mensaje (2000 por defecto).", nl: "Maximaal aantal contexttokens dat per bericht wordt meegegeven (standaard 2000)." },
    category: "chat",
    type: "number",
    applyToConfig: (v, c) => { c.chat.contextBudget = parseInt(v, 10); },
  },
  {
    key: "CHAT_MAX_EPISODE_MESSAGES",
    label: { en: "Chat Max Episode Messages", es: "Máximo de mensajes por episodio", nl: "Max. berichten per chatepisode" },
    description: { en: "Maximum messages kept per chat episode before truncation.", es: "Máximo de mensajes que se conservan por episodio antes de truncar.", nl: "Maximaal aantal berichten dat per chatepisode wordt bewaard voordat er wordt ingekort." },
    category: "chat",
    type: "number",
    applyToConfig: (v, c) => { c.chat.maxEpisodeMessages = parseInt(v, 10); },
  },

  // ── Agents ────────────────────────────────────────────────────────────────
  {
    key: "AGENTS_DEFAULT_PROVIDER",
    label: { en: "Agents Default Provider", es: "Proveedor por defecto de los agentes", nl: "Standaardprovider voor agents" },
    description: { en: "Default LLM provider for autonomous agents.", es: "Proveedor LLM por defecto de los agentes autónomos.", nl: "Standaard LLM-provider voor autonome agents." },
    category: "agents",
    type: "string",
    applyToConfig: (v, c) => { c.agents.defaultProvider = v; },
  },
  {
    key: "AGENTS_DEFAULT_MODEL",
    label: { en: "Agents Default Model", es: "Modelo por defecto de los agentes", nl: "Standaardmodel voor agents" },
    description: { en: "Default model for autonomous agents.", es: "Modelo por defecto de los agentes autónomos.", nl: "Standaardmodel voor autonome agents." },
    category: "agents",
    type: "string",
    applyToConfig: (v, c) => { c.agents.defaultModel = v; },
  },
  {
    key: "QUESTION_OPINION_MODEL",
    label: { en: "Question opinion model", es: "Modelo de la opinión sobre preguntas", nl: "Model voor het advies bij vragen" },
    description: {
      en: "Model of the read-only investigator behind \"What would the AI answer?\" on escalated questions. It runs on Claude Code, with no fallback: if this model is unavailable, the card says so. Default claude-opus-5-5.",
      es: "Modelo del investigador de solo lectura detrás de «¿Qué contestaría la IA?» en las preguntas escaladas. Corre en Claude Code, sin fallback: si este modelo no está disponible, la tarjeta lo dice. Por defecto claude-opus-5-5.",
      nl: "Model van de alleen-lezen onderzoeker achter \"Wat zou de AI antwoorden?\" bij geëscaleerde vragen. Draait op Claude Code, zonder fallback: als dit model niet beschikbaar is, staat dat op de kaart. Standaard claude-opus-5-5.",
    },
    category: "agents",
    type: "string",
    applyToConfig: (v) => { process.env.QUESTION_OPINION_MODEL = v; },
  },
  {
    key: "AGENTS_MAX_CONCURRENT",
    label: { en: "Agents Max Concurrent Runs", es: "Máximo de corridas simultáneas", nl: "Max. gelijktijdige runs van agents" },
    description: { en: "Maximum number of agent runs that can execute concurrently.", es: "Cantidad máxima de corridas de agentes en paralelo.", nl: "Maximaal aantal runs van agents dat tegelijk kan draaien." },
    category: "agents",
    type: "number",
    applyToConfig: (v, c) => { c.agents.maxConcurrentRuns = parseInt(v, 10); },
  },

  // ── Notifications ─────────────────────────────────────────────────────────
  {
    key: "MATTERMOST_WEBHOOK_URL",
    label: { en: "Mattermost Webhook URL", es: "URL del webhook de Mattermost", nl: "Webhook-URL van Mattermost" },
    description: { en: "Incoming webhook URL for Mattermost notifications.", es: "URL del webhook entrante para notificaciones de Mattermost.", nl: "URL van de inkomende webhook voor Mattermost-meldingen." },
    category: "notifications",
    type: "secret",
    sensitive: true,
    applyToConfig: (v, c) => { c.mattermost.webhookUrl = v || null; },
  },
  {
    key: "MATTERMOST_CHANNEL_ID",
    label: { en: "Mattermost Channel ID", es: "ID de canal de Mattermost", nl: "Kanaal-ID van Mattermost" },
    description: { en: "Default Mattermost channel ID for notifications.", es: "ID del canal de Mattermost por defecto para notificaciones.", nl: "Standaard kanaal-ID van Mattermost voor meldingen." },
    category: "notifications",
    type: "string",
    applyToConfig: (v, c) => { c.mattermost.channelId = v || undefined; },
  },
  {
    key: "TELEGRAM_BOT_TOKEN",
    label: { en: "Telegram Bot Token", es: "Token del bot de Telegram", nl: "Bot-token van Telegram" },
    description: { en: "Bot token from @BotFather for Telegram integration.", es: "Token del bot obtenido de @BotFather para la integración con Telegram.", nl: "Bot-token van @BotFather voor de Telegram-integratie." },
    category: "notifications",
    type: "secret",
    sensitive: true,
    applyToConfig: (v, c) => { c.telegram.botToken = v; },
  },
  {
    key: "TELEGRAM_ENABLED",
    label: { en: "Telegram Enabled", es: "Telegram activado", nl: "Telegram ingeschakeld" },
    description: { en: "Enable the Telegram bot integration (true|false).", es: "Activar la integración con el bot de Telegram (true|false).", nl: "De integratie met de Telegram-bot inschakelen (true|false)." },
    category: "notifications",
    type: "boolean",
    applyToConfig: (v, c) => { c.telegram.enabled = v === "true"; },
  },
  {
    key: "TELEGRAM_DEFAULT_CHAT",
    label: { en: "Telegram Default Chat ID", es: "ID de chat por defecto de Telegram", nl: "Standaard chat-ID van Telegram" },
    description: { en: "Chat ID for proactive Telegram notifications.", es: "ID de chat para las notificaciones proactivas de Telegram.", nl: "Chat-ID voor proactieve Telegram-meldingen." },
    category: "notifications",
    type: "number",
    applyToConfig: (v, c) => { c.telegram.defaultChatId = v ? parseInt(v, 10) : null; },
  },
  {
    key: "PROACTIVE_ENABLED",
    label: { en: "Proactive Engine Enabled", es: "Motor proactivo activado", nl: "Proactieve engine ingeschakeld" },
    description: { en: "Enable automatic morning/evening briefings.", es: "Activar los resúmenes automáticos de mañana y noche.", nl: "Automatische ochtend- en avondbriefings inschakelen." },
    category: "notifications",
    type: "boolean",
    applyToConfig: (v, c) => { c.proactive.enabled = v !== "false"; },
  },
  {
    key: "PROACTIVE_MORNING_TIME",
    label: { en: "Morning Briefing Time", es: "Hora del resumen matutino", nl: "Tijd van de ochtendbriefing" },
    description: { en: "Time for daily morning briefing in HH:MM format.", es: "Hora del resumen matutino diario, en formato HH:MM.", nl: "Tijdstip van de dagelijkse ochtendbriefing, in de notatie HH:MM." },
    category: "notifications",
    type: "string",
    applyToConfig: (v, c) => { c.proactive.morningTime = v; },
  },
  {
    key: "PROACTIVE_EVENING_TIME",
    label: { en: "Evening Summary Time", es: "Hora del resumen nocturno", nl: "Tijd van de avondsamenvatting" },
    description: { en: "Time for daily evening summary in HH:MM format.", es: "Hora del resumen nocturno diario, en formato HH:MM.", nl: "Tijdstip van de dagelijkse avondsamenvatting, in de notatie HH:MM." },
    category: "notifications",
    type: "string",
    applyToConfig: (v, c) => { c.proactive.eveningTime = v; },
  },

  // ── Integrations ──────────────────────────────────────────────────────────
  {
    key: "GOOGLE_CLIENT_ID",
    label: { en: "Google OAuth Client ID", es: "ID de cliente OAuth de Google", nl: "OAuth-client-ID van Google" },
    description: { en: "Google Cloud OAuth 2.0 client ID for Contacts/Gmail sync.", es: "ID de cliente OAuth 2.0 de Google Cloud para sincronizar Contactos/Gmail.", nl: "OAuth 2.0-client-ID van Google Cloud voor het synchroniseren van Contacten/Gmail." },
    category: "integrations",
    type: "secret",
    sensitive: true,
    applyToConfig: (v, c) => { c.google.clientId = v; },
  },
  {
    key: "GOOGLE_CLIENT_SECRET",
    label: { en: "Google OAuth Client Secret", es: "Secreto de cliente OAuth de Google", nl: "OAuth-clientgeheim van Google" },
    description: { en: "Google Cloud OAuth 2.0 client secret.", es: "Secreto de cliente OAuth 2.0 de Google Cloud.", nl: "OAuth 2.0-clientgeheim van Google Cloud." },
    category: "integrations",
    type: "secret",
    sensitive: true,
    applyToConfig: (v, c) => { c.google.clientSecret = v; },
  },
  {
    key: "RESEND_API_KEY",
    label: { en: "Resend API Key", es: "Clave API de Resend", nl: "API-sleutel van Resend" },
    description: { en: "API key for Resend email sending service.", es: "Clave API del servicio de envío de correo Resend.", nl: "API-sleutel voor de e-mailverzenddienst Resend." },
    category: "integrations",
    type: "secret",
    sensitive: true,
    applyToConfig: (v, c) => { c.resend.apiKey = v; },
  },
  {
    key: "GOOGLE_PLACES_API_KEY",
    label: { en: "Google Places API key", es: "Clave de Google Places", nl: "API-sleutel van Google Places" },
    description: {
      en: "Lets agents search businesses on Google Maps. Google Cloud console → enable Places API (New) → create an API key restricted to it.",
      es: "Permite que los agentes busquen negocios en Google Maps. En la consola de Google Cloud activá Places API (New) y creá una clave de API restringida a esa API.",
      nl: "Laat agents bedrijven zoeken op Google Maps. Google Cloud-console → schakel Places API (New) in → maak een API-sleutel die tot die API is beperkt.",
    },
    category: "integrations",
    type: "secret",
    sensitive: true,
  },

  // ── Life ──────────────────────────────────────────────────────────────────
  {
    key: "LIFE_LAT",
    label: { en: "Home Latitude", es: "Latitud de casa", nl: "Breedtegraad van thuis" },
    description: { en: "Latitude for weather/sun/AQI data (e.g. 52.3676).", es: "Latitud para los datos de clima/sol/calidad del aire (por ejemplo 52.3676).", nl: "Breedtegraad voor weer-, zon- en luchtkwaliteitsgegevens (bijv. 52.3676)." },
    category: "life",
    type: "number",
    applyToConfig: (v, c) => { c.life.lat = parseFloat(v); },
  },
  {
    key: "LIFE_LON",
    label: { en: "Home Longitude", es: "Longitud de casa", nl: "Lengtegraad van thuis" },
    description: { en: "Longitude for weather/sun/AQI data (e.g. 4.9041).", es: "Longitud para los datos de clima/sol/calidad del aire (por ejemplo 4.9041).", nl: "Lengtegraad voor weer-, zon- en luchtkwaliteitsgegevens (bijv. 4.9041)." },
    category: "life",
    type: "number",
    applyToConfig: (v, c) => { c.life.lon = parseFloat(v); },
  },
  {
    key: "LIFE_CITY",
    label: { en: "Home City", es: "Ciudad de casa", nl: "Woonplaats" },
    description: { en: "City name shown in the Life dashboard.", es: "Nombre de la ciudad que se muestra en el panel de Vida.", nl: "Plaatsnaam die in het Life-dashboard wordt getoond." },
    category: "life",
    type: "string",
    applyToConfig: (v, c) => { c.life.city = v; },
  },
  {
    key: "LIFE_CURRENCIES",
    label: { en: "Currency Pairs", es: "Pares de divisas", nl: "Valutaparen" },
    description: { en: "Comma-separated currencies to show vs EUR (e.g. USD,GBP,JPY).", es: "Divisas separadas por coma para comparar contra el EUR (por ejemplo USD,GBP,JPY).", nl: "Door komma's gescheiden valuta's om tegenover de EUR te tonen (bijv. USD,GBP,JPY)." },
    category: "life",
    type: "string",
    applyToConfig: (v, c) => { c.life.currencies = v; },
  },
  {
    key: "LIFE_WATER_GOAL",
    label: { en: "Daily Water Goal", es: "Meta diaria de agua", nl: "Dagelijks waterdoel" },
    description: { en: "Target number of glasses of water per day.", es: "Cantidad objetivo de vasos de agua por día.", nl: "Streefaantal glazen water per dag." },
    category: "life",
    type: "number",
    applyToConfig: (v, c) => { c.life.waterGoal = parseInt(v, 10); },
  },
  {
    key: "TIMEZONE",
    label: { en: "Timezone", es: "Zona horaria", nl: "Tijdzone" },
    description: {
      en: "IANA timezone, e.g. UTC, Europe/London, America/New_York. Empty: this machine's zone. Sets what \"today\" means and when agent schedules run.",
      es: "Zona horaria IANA, por ejemplo UTC, Europe/London, America/New_York. Vacío: la zona de esta máquina. Define qué es \"hoy\" y a qué hora corren los agentes programados.",
      nl: "IANA-tijdzone, bijv. UTC, Europe/London, America/New_York. Leeg: de zone van deze machine. Bepaalt wat \"vandaag\" betekent en wanneer geplande agents draaien.",
    },
    category: "general",
    type: "string",
    applyToConfig: (v, c) => { c.timezone = c.life.timezone = v || defaultTimezone(); },
  },
  {
    key: "KERNEL_DEFAULT_LANGUAGE",
    label: { en: "Default language", es: "Idioma por defecto", nl: "Standaardtaal" },
    description: { en: "System language (es | en | nl). Affects agent prompts, notifications and dashboard text.", es: "Idioma del sistema (es | en | nl). Afecta los prompts de los agentes, las notificaciones y el texto del panel.", nl: "Systeemtaal (es | en | nl). Beïnvloedt de prompts van agents, meldingen en de tekst van het dashboard." },
    category: "general",
    type: "string",
    applyToConfig: (v, c) => { c.language = toKernelLanguage(v, "es"); },
  },
  {
    // Read by the dashboard shell only; the kernel does nothing with it.
    key: "DASHBOARD_SHOW_TOOLS_MENU",
    seedDefault: "false",
    label: { en: "Show the Tools menu", es: "Mostrar el menú Herramientas", nl: "Het menu Tools tonen" },
    description: { en: "Adds Tools to the main sidebar. Hidden by default.", es: "Agrega Herramientas a la barra lateral principal. Viene oculto por defecto.", nl: "Voegt Tools toe aan de hoofdzijbalk. Standaard verborgen." },
    category: "general",
    type: "boolean",
  },
  {
    // Read by the dashboard shell only; Settings → General → Menu edits it.
    // JSON { order, hidden, shown } of group ids; empty is the default sidebar.
    key: "DASHBOARD_NAV_LAYOUT",
    label: { en: "Sidebar menus", es: "Menús de la barra lateral", nl: "Menu's in de zijbalk" },
    description: { en: "Which menus show at the top of the sidebar and in what order.", es: "Qué menús aparecen arriba en la barra lateral y en qué orden.", nl: "Welke menu's bovenaan in de zijbalk staan en in welke volgorde." },
    category: "general",
    type: "string",
  },

  // ── Agent sandboxing ──────────────────────────────────────────────────────
  {
    key: "AGENTS_DEFAULT_SANDBOX_DRIVER",
    label: { en: "Default agent sandbox", es: "Sandbox por defecto de los agentes", nl: "Standaardsandbox voor agents" },
    description: {
      en: "Sandbox driver used by agents that do not pick one themselves — normally \"docker\". Leave blank to run agents directly on the kernel container, which is only safe if none of them can use Bash. Requires the Docker socket to be mounted into the kernel.",
      es: "Driver de sandbox que usan los agentes que no eligen uno — normalmente \"docker\". Dejalo vacío para que corran directamente en el contenedor del kernel, lo que sólo es seguro si ninguno puede usar Bash. Necesita que el socket de Docker esté montado en el kernel.",
      nl: "Sandbox-driver voor agents die er zelf geen kiezen — normaal \"docker\". Laat leeg om agents direct in de kernel-container te draaien, wat alleen veilig is als geen van hen Bash kan gebruiken. Vereist dat de Docker-socket in de kernel is gemount.",
    },
    category: "agents",
    type: "string",
    applyToConfig: (v) => { process.env.AGENTS_DEFAULT_SANDBOX_DRIVER = v; },
  },
  {
    key: "OPERATOR_CHANNELS",
    label: { en: "Operator channels", es: "Canales del operador", nl: "Kanalen van de operator" },
    description: {
      en: "Where agents' questions and reminders reach you, in order of preference (comma-separated provider ids, e.g. \"telegram,whatsapp\"). The first ready one is used; the dashboard always gets them. Empty = any ready channel.",
      es: "Por dónde te llegan las preguntas y recordatorios de los agentes, en orden de preferencia (ids separados por coma, ej. \"telegram,whatsapp\"). Se usa el primero que esté listo; el dashboard las recibe siempre. Vacío = cualquier canal listo.",
      nl: "Waar vragen en herinneringen van agents je bereiken, in volgorde van voorkeur (door komma's gescheiden provider-ID's, bijv. \"telegram,whatsapp\"). Het eerste kanaal dat klaar is, wordt gebruikt; het dashboard krijgt ze altijd. Leeg = elk kanaal dat klaar is.",
    },
    category: "agents",
    type: "string",
    applyToConfig: (v) => { process.env.OPERATOR_CHANNELS = v; },
  },
  {
    key: "KERNEL_AGENT_DOCKER_NETWORK",
    label: { en: "Agent sandbox network", es: "Red del sandbox de agentes", nl: "Netwerk van de agentsandbox" },
    description: {
      en: "Docker network the sandbox containers join, so an agent can reach the kernel and its services. Must match the network this stack actually created — `docker network ls` shows it, and it is the compose project name plus \"_default\". A wrong name fails the run with \"network not found\".",
      es: "Red de Docker a la que se conectan los contenedores del sandbox, para que un agente pueda llegar al kernel y sus servicios. Tiene que coincidir con la red que este stack creó — `docker network ls` la muestra, y es el nombre del proyecto de compose más \"_default\". Un nombre incorrecto hace fallar la corrida con \"network not found\".",
      nl: "Docker-netwerk waarmee de sandbox-containers verbinden, zodat een agent de kernel en zijn services kan bereiken. Moet overeenkomen met het netwerk dat deze stack daadwerkelijk heeft aangemaakt — `docker network ls` toont het, en het is de naam van het compose-project plus \"_default\". Bij een verkeerde naam mislukt de run met \"network not found\".",
    },
    category: "agents",
    type: "string",
    applyToConfig: (v) => { process.env.KERNEL_AGENT_DOCKER_NETWORK = v; },
  },
  {
    key: "ARCHIVE_INGEST_MAX_ROWS",
    label: { en: "Media catalog row limit", es: "Límite de filas del catálogo de medios", nl: "Rijlimiet van de mediacatalogus" },
    description: {
      en: "Stop the archive.org ingesters once a catalog holds this many titles. They walk a cursor every few minutes and never stopped on their own, and each title also writes three full-text index rows, so the database grows roughly four rows per title. Blank or 0 means no limit. Lowering it below the current count parks the ingesters; it does not delete anything.",
      es: "Frena los ingestadores de archive.org cuando un catálogo llega a esta cantidad de títulos. Avanzan un cursor cada pocos minutos y nunca paraban solos, y cada título escribe además tres filas de índice de texto completo, así que la base crece cerca de cuatro filas por título. Vacío o 0 es sin límite. Bajarlo por debajo del total actual deja los ingestadores parados; no borra nada.",
      nl: "Stopt de ingesters van archive.org zodra een catalogus dit aantal titels bevat. Ze schuiven om de paar minuten een cursor op en stopten nooit uit zichzelf, en elke titel schrijft ook drie rijen in de full-text-index, dus de database groeit met ongeveer vier rijen per titel. Leeg of 0 betekent geen limiet. Als je de waarde onder het huidige aantal zet, blijven de ingesters stilstaan; er wordt niets verwijderd.",
    },
    category: "advanced",
    type: "number",
    applyToConfig: (v) => { process.env.ARCHIVE_INGEST_MAX_ROWS = v; },
  },
  {
    key: "KERNEL_DATA_VOLUME",
    label: { en: "Kernel data volume", es: "Volumen de datos del kernel", nl: "Datavolume van de kernel" },
    description: {
      en: "Name of the Docker volume backing /app/data, e.g. \"kernl-public_kernel-data\" (`docker volume ls`). Sandbox containers mount agent workspaces out of it by name. Leave blank only when /app/data is a host bind mount, in which case HOST_KERNEL_ROOT is used instead.",
      es: "Nombre del volumen de Docker que respalda /app/data, por ejemplo \"kernl-public_kernel-data\" (`docker volume ls`). Los contenedores del sandbox montan desde ahí los workspaces de los agentes, por nombre. Dejalo vacío sólo si /app/data es un bind mount del host, y en ese caso se usa HOST_KERNEL_ROOT.",
      nl: "Naam van het Docker-volume achter /app/data, bijv. \"kernl-public_kernel-data\" (`docker volume ls`). Sandbox-containers mounten de werkruimtes van agents daaruit op naam. Laat alleen leeg als /app/data een bind mount van de host is; dan wordt HOST_KERNEL_ROOT gebruikt.",
    },
    category: "agents",
    type: "string",
    applyToConfig: (v) => { process.env.KERNEL_DATA_VOLUME = v; },
  },
  {
    key: "KERNEL_ALLOW_UNSANDBOXED_AGENTS",
    label: { en: "Allow unsandboxed agents", es: "Permitir agentes sin sandbox", nl: "Agents zonder sandbox toestaan" },
    description: {
      en: "DANGEROUS. Lets an agent that declares __sandbox__: false run straight on the host filesystem. Such an agent with Bash enabled is remote code execution on this machine with your privileges. Turn this on only if you cannot use a sandbox driver and you trust every agent that exists.",
      es: "PELIGROSO. Permite que un agente que declara __sandbox__: false corra directo sobre el sistema de archivos del host. Un agente así con Bash habilitado es ejecución remota de código en esta máquina y con tus privilegios. Activalo sólo si no podés usar un driver de sandbox y confiás en todos los agentes que existan.",
      nl: "GEVAARLIJK. Laat een agent die __sandbox__: false declareert direct op het bestandssysteem van de host draaien. Zo'n agent met Bash ingeschakeld betekent uitvoering van code op afstand op deze machine, met jouw rechten. Schakel dit alleen in als je geen sandbox-driver kunt gebruiken en je elke bestaande agent vertrouwt.",
    },
    category: "security",
    type: "boolean",
    applyToConfig: (v) => { process.env.KERNEL_ALLOW_UNSANDBOXED_AGENTS = v === "true" ? "1" : ""; },
  },

  // ── Security / PII ────────────────────────────────────────────────────────
  {
    key: "PII_FILTER_ENABLED",
    label: { en: "PII Filter Enabled", es: "Filtro de datos personales activado", nl: "Filter voor persoonsgegevens ingeschakeld" },
    description: { en: "Enable automatic redaction of personal data in outbound messages.", es: "Activar el ocultamiento automático de datos personales en los mensajes salientes.", nl: "Persoonsgegevens in uitgaande berichten automatisch onleesbaar maken." },
    category: "security",
    type: "boolean",
    applyToConfig: (v, c) => { c.pii.enabled = v !== "false"; },
  },
  {
    key: "PII_REDACT_NAMES",
    label: { en: "PII Redact Names", es: "Ocultar nombres personales", nl: "Persoonsnamen onleesbaar maken" },
    description: { en: "Redact detected personal names in outbound messages.", es: "Ocultar los nombres personales detectados en los mensajes salientes.", nl: "Herkende persoonsnamen in uitgaande berichten onleesbaar maken." },
    category: "security",
    type: "boolean",
    applyToConfig: (v, c) => { c.pii.redactNames = v === "true"; },
  },
  {
    key: "PII_MARKERS",
    label: { en: "Personal data markers for agents", es: "Marcadores de datos personales en agentes", nl: "Markeringen voor persoonsgegevens bij agents" },
    description: {
      en: "Agents see emails, phones, card and account numbers as markers ([EMAIL_1], [PHONE_1]…) instead of the real values. Tools still receive the real values, and results and logs keep them. The model provider never sees them.",
      es: "Los agentes ven los emails, teléfonos y números de tarjeta y de cuenta como marcadores ([EMAIL_1], [PHONE_1]…) en lugar de los valores reales. Las herramientas siguen recibiendo los valores reales, y los resultados y registros los conservan. El proveedor del modelo nunca los ve.",
      nl: "Agents zien e-mailadressen, telefoonnummers, kaart- en rekeningnummers als markeringen ([EMAIL_1], [PHONE_1]…) in plaats van de echte waarden. Tools krijgen nog steeds de echte waarden, en resultaten en logs bewaren ze. De modelprovider ziet ze nooit.",
    },
    category: "security",
    type: "boolean",
    applyToConfig: (v, c) => { c.pii.markers = v === "true"; },
  },
  {
    key: "LOG_LEVEL",
    label: { en: "Log Level", es: "Nivel de registro", nl: "Logniveau" },
    description: { en: "Logging verbosity: debug | info | warn | error.", es: "Detalle del registro: debug | info | warn | error.", nl: "Detailniveau van de logs: debug | info | warn | error." },
    category: "advanced",
    type: "string",
    applyToConfig: (v, c) => { c.logLevel = v; },
  },
];

/**
 * Flatten a localizable label for the `app_settings` copy of it.
 *
 * The catalog now carries `{ en, es, nl }` maps so the dashboard can render the
 * user's language, but these columns are a denormalized copy that nothing
 * serves — the API builds every response from `getCatalog()`, and the row only
 * supplies `value` and `updated_at`. SQLite cannot bind an object, so store the
 * English text and let the catalog stay the source of truth.
 */
function plainText(t: LocalizedText | undefined, fallback = ""): string {
  if (t == null) return fallback;
  if (typeof t === "string") return t;
  return t.en ?? Object.values(t)[0] ?? fallback;
}

const CATALOG_MAP = new Map<string, SettingDef>(SETTING_CATALOG.map((d) => [d.key, d]));

// ── .env file helpers ──────────────────────────────────────────────────────

function writeEnvFile(envPath: string, updates: Record<string, string>): void {
  let content = existsSync(envPath) ? readFileSync(envPath, "utf-8") : "";
  const lines = content.split("\n");
  const written = new Set<string>();

  const newLines = lines.map((line) => {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) return line;
    const eq = trimmed.indexOf("=");
    if (eq === -1) return line;
    const k = trimmed.slice(0, eq).trim();
    if (k in updates) {
      written.add(k);
      return `${k}=${updates[k]}`;
    }
    return line;
  });

  for (const [k, v] of Object.entries(updates)) {
    if (!written.has(k)) newLines.push(`${k}=${v}`);
  }

  writeFileSync(envPath, newLines.join("\n"), "utf-8");
}

// ── ConfigService ──────────────────────────────────────────────────────────

export class ConfigService {
  private envPath: string;
  /** Extension-contributed defs (shared by reference with the settings routes). */
  private extDefs: Map<string, SettingDef> | null = null;

  constructor(
    private db: SqliteDb,
    private config: KernelConfig,
    private events: EventBus,
  ) {
    this.envPath = resolve(process.cwd(), ".env");
  }

  /** Attach the live map of extension setting defs (see extension-settings.ts). */
  attachExtensionDefs(defs: Map<string, SettingDef>): void {
    this.extDefs = defs;
  }

  /** Resolve a def from the core catalog or the attached extension defs. */
  resolveDef(key: string): SettingDef | undefined {
    return CATALOG_MAP.get(key) ?? this.extDefs?.get(key);
  }

  /**
   * Seed arbitrary defs (extension settings) into app_settings, idempotent.
   * `defaults` maps key → initial value used only on first insert.
   */
  seedDefs(defs: SettingDef[], defaults: Record<string, string> = {}): void {
    const now = isoNow();
    const stmt = this.db.prepare(`
      INSERT OR IGNORE INTO app_settings
        (key, value, type, label, description, category, sensitive, readonly, updated_at, updated_by)
      VALUES (?,?,?,?,?,?,?,?,?,?)
    `);
    for (const def of defs) {
      const initial = process.env[def.key] ?? defaults[def.key] ?? "";
      stmt.run(
        def.key, initial, def.type, plainText(def.label, def.key), plainText(def.description), def.category,
        def.sensitive ? 1 : 0, def.readonly ? 1 : 0, now, "system",
      );
    }
  }

  /** Bootstrap: seed known settings into the DB (once, idempotent) */
  seed(): void {
    const now = isoNow();
    const stmt = this.db.prepare(`
      INSERT OR IGNORE INTO app_settings
        (key, value, type, label, description, category, sensitive, readonly, updated_at, updated_by)
      VALUES (?,?,?,?,?,?,?,?,?,?)
    `);

    for (const def of SETTING_CATALOG) {
      // Populate current value from the live config / process.env
      const currentValue = process.env[def.key] ?? def.seedDefault ?? "";
      stmt.run(
        def.key,
        currentValue,
        def.type,
        plainText(def.label, def.key),
        plainText(def.description),
        def.category,
        def.sensitive ? 1 : 0,
        def.readonly ? 1 : 0,
        now,
        "system",
      );
    }
    log.debug("Config: settings catalog seeded");
  }

  /** Get a single setting by key */
  get(key: string): AppSetting | undefined {
    return this.db.prepare("SELECT * FROM app_settings WHERE key = ?").get(key) as AppSetting | undefined;
  }

  /** List settings, optionally filtered by category */
  list(category?: SettingCategory): AppSetting[] {
    if (category) {
      return this.db.prepare(
        "SELECT * FROM app_settings WHERE category = ? ORDER BY category, key"
      ).all(category) as AppSetting[];
    }
    return this.db.prepare("SELECT * FROM app_settings ORDER BY category, key").all() as AppSetting[];
  }

  /**
   * Set a setting value.
   * - Validates against catalog (type, readonly)
   * - Persists to SQLite
   * - Writes to .env file
   * - Mutates process.env
   * - Applies to live KernelConfig via catalog's applyToConfig()
   * - Emits "config:changed" event
   */
  set(key: string, value: string, updatedBy: "user" | "chat" = "user"): {
    ok: boolean; error?: string; setting?: AppSetting;
  } {
    // Provider credentials live only in the encrypted provider registry: no
    // app_settings row, no .env line, no process.env copy. Kept so
    // kernel_config_set and older clients still work.
    const legacy = legacyToStoredPatch(key, value);
    if (legacy || legacyCredentialTarget(key)) {
      const ok = legacy ? saveProviderConfig(legacy.slug, legacy.patch) : true;
      this.events.emit("config:changed", { key, value: "", updatedBy });
      return ok ? { ok: true } : { ok: false, error: "The provider registry is not available yet." };
    }

    const def = this.resolveDef(key);
    if (!def) {
      // Allow setting unknown keys (advanced / custom env vars)
    }

    const existing = this.get(key);
    if (existing?.readonly) {
      return { ok: false, error: `Setting "${key}" is read-only.` };
    }

    // Basic type validation
    if (def?.type === "number" && value !== "" && isNaN(Number(value))) {
      return { ok: false, error: `Setting "${key}" expects a number, got "${value}".` };
    }
    if (def?.type === "boolean" && value !== "" && !["true", "false"].includes(value)) {
      return { ok: false, error: `Setting "${key}" expects true or false, got "${value}".` };
    }

    const now = isoNow();

    // Upsert in SQLite
    this.db.prepare(`
      INSERT INTO app_settings (key, value, type, label, description, category, sensitive, readonly, updated_at, updated_by)
      VALUES (?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at, updated_by=excluded.updated_by
    `).run(
      key,
      value,
      def?.type ?? "string",
      plainText(def?.label, key),
      plainText(def?.description),
      def?.category ?? "advanced",
      def?.sensitive ? 1 : 0,
      def?.readonly ? 1 : 0,
      now,
      updatedBy,
    );

    // Sync to process.env
    process.env[key] = value;

    // Sync to .env file (non-fatal)
    try {
      writeEnvFile(this.envPath, { [key]: value });
    } catch (err) {
      log.warn(`Config: could not write .env for ${key}`, err);
    }

    // Apply to live KernelConfig
    if (def?.applyToConfig) {
      try {
        def.applyToConfig(value, this.config);
      } catch (err) {
        log.warn(`Config: applyToConfig failed for ${key}`, err);
      }
    }

    // Emit event for any hot-reload listeners (chat, agents, etc.)
    this.events.emit("config:changed", { key, value, updatedBy });
    log.info(`Config: ${key} updated by ${updatedBy}`);

    const setting = this.get(key);
    return { ok: true, setting };
  }

  /** Set multiple settings at once */
  setMany(entries: Array<{ key: string; value: string }>, updatedBy: "user" | "chat" = "user"): {
    updated: string[]; errors: Array<{ key: string; error: string }>;
  } {
    const updated: string[] = [];
    const errors: Array<{ key: string; error: string }> = [];
    for (const { key, value } of entries) {
      const result = this.set(key, value, updatedBy);
      if (result.ok) updated.push(key);
      else errors.push({ key, error: result.error ?? "unknown error" });
    }
    return { updated, errors };
  }

  /** Return the catalog (all known setting definitions) */
  getCatalog(): SettingDef[] {
    return SETTING_CATALOG;
  }

  /** Mask a sensitive value for display */
  maskValue(value: string): string {
    if (!value) return "(not set)";
    if (value.length <= 8) return value.slice(0, 2) + "***";
    return value.slice(0, 8) + "***" + value.slice(-4);
  }

  /** Describe the full current config in a human-readable way for chat */
  describe(category?: SettingCategory): string {
    const settings = this.list(category);
    if (!settings.length) return "No settings found.";

    const byCat = new Map<string, AppSetting[]>();
    for (const s of settings) {
      (byCat.get(s.category) ?? byCat.set(s.category, []).get(s.category)!).push(s);
    }

    const lines: string[] = ["## Current Configuration\n"];
    for (const [cat, items] of byCat) {
      lines.push(`### ${cat.charAt(0).toUpperCase() + cat.slice(1)}`);
      for (const s of items) {
        const display = s.sensitive ? this.maskValue(s.value) : (s.value || "(not set)");
        lines.push(`- **${s.label}** (\`${s.key}\`): ${display}`);
        if (s.description) lines.push(`  _${s.description}_`);
      }
      lines.push("");
    }
    return lines.join("\n");
  }
}
