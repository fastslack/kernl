import { writable, derived } from "svelte/store";
import en, { type I18nKey } from "./en.js";
import es from "./es.js";
import nl from "./nl.js";
import llmEn, { type LlmConnectKey } from "./llm-connect.en.js";
import llmEs from "./llm-connect.es.js";
import llmNl from "./llm-connect.nl.js";
import mailSyncEn, { type MailSyncKey } from "./mail-sync.en.js";
import mailSyncEs from "./mail-sync.es.js";
import mailSyncNl from "./mail-sync.nl.js";
import storageEn, { type StorageKey } from "./storage.en.js";
import storageEs from "./storage.es.js";
import storageNl from "./storage.nl.js";
import attachEn, { type AttachmentsKey } from "./attachments.en.js";
import attachEs from "./attachments.es.js";
import attachNl from "./attachments.nl.js";
import graphEn, { type GraphKey } from "./graph.en.js";
import graphEs from "./graph.es.js";
import graphNl from "./graph.nl.js";
import tmEn, { type TimeMachineKey } from "./time-machine.en.js";
import tmEs from "./time-machine.es.js";
import tmNl from "./time-machine.nl.js";
import workingEn, { type WorkingHudKey } from "./working-hud.en.js";
import workingEs from "./working-hud.es.js";
import workingNl from "./working-hud.nl.js";
import accessEn, { type AccessKey } from "./access.en.js";
import accessEs from "./access.es.js";
import accessNl from "./access.nl.js";
import inboxEn, { type InboxKey } from "./inbox.en.js";
import inboxEs from "./inbox.es.js";
import inboxNl from "./inbox.nl.js";
import opanelEn, { type OpanelKey } from "./opanel.en.js";
import opanelEs from "./opanel.es.js";
import opanelNl from "./opanel.nl.js";
import homeEn, { type HomeKey } from "./home.en.js";
import homeEs from "./home.es.js";
import homeNl from "./home.nl.js";
import notificationsEn, { type NotificationsKey } from "./notifications.en.js";
import notificationsEs from "./notifications.es.js";
import notificationsNl from "./notifications.nl.js";
import architectureEn, { type ArchitectureKey } from "./architecture.en.js";
import architectureEs from "./architecture.es.js";
import architectureNl from "./architecture.nl.js";
import commanderEn, { type CommanderKey } from "./commander.en.js";
import commanderEs from "./commander.es.js";
import commanderNl from "./commander.nl.js";
import mailAccEn, { type MailAccountsKey } from "./mail-accounts.en.js";
import mailAccEs from "./mail-accounts.es.js";
import mailAccNl from "./mail-accounts.nl.js";
import projectsEn, { type ProjectsKey } from "./projects.en.js";
import projectsEs from "./projects.es.js";
import projectsNl from "./projects.nl.js";

export type Locale = "en" | "es" | "nl" | "de" | "fr" | "pt" | "ja" | "zh";

/** Every key `t()` has a string for: the dashboard dictionary plus the feature strings. */
export type TranslationKey = I18nKey | LlmConnectKey | MailSyncKey | StorageKey | AttachmentsKey | GraphKey | TimeMachineKey | WorkingHudKey | AccessKey | InboxKey | OpanelKey | MailAccountsKey | ProjectsKey | HomeKey | NotificationsKey | ArchitectureKey | CommanderKey;
export type { I18nKey, LlmConnectKey, MailSyncKey, StorageKey, AttachmentsKey, GraphKey, TimeMachineKey, WorkingHudKey, AccessKey, InboxKey, OpanelKey, MailAccountsKey, ProjectsKey, HomeKey, NotificationsKey, ArchitectureKey, CommanderKey };

/**
 * What `t()` accepts as a key K. A string literal — or a union of them, such
 * as `office.kind.${Kind}` over a literal union — must be a known key: any
 * other literal is a typo and fails to compile. A key only known at runtime
 * (typed `string`, or a template with a `string` hole like `nav.view.${id}`)
 * is let through and resolved at runtime, falling back to the raw key.
 */
type KeyArg<K extends string> = {} extends Record<K, 1> ? K : K extends TranslationKey ? K : TranslationKey;

export type Translate = <K extends string>(key: KeyArg<K>, params?: Record<string, string | number>) => string;

// Feature strings live in their own files so parallel work on en.ts/es.ts
// does not collide; they are merged here once.
const translations: Record<string, Record<string, string>> = {
  en: { ...en, ...llmEn, ...mailSyncEn, ...storageEn, ...attachEn, ...graphEn, ...tmEn, ...workingEn, ...accessEn, ...inboxEn, ...opanelEn, ...mailAccEn, ...projectsEn, ...homeEn, ...notificationsEn, ...architectureEn, ...commanderEn },
  es: { ...es, ...llmEs, ...mailSyncEs, ...storageEs, ...attachEs, ...graphEs, ...tmEs, ...workingEs, ...accessEs, ...inboxEs, ...opanelEs, ...mailAccEs, ...projectsEs, ...homeEs, ...notificationsEs, ...architectureEs, ...commanderEs },
  nl: { ...nl, ...llmNl, ...mailSyncNl, ...storageNl, ...attachNl, ...graphNl, ...tmNl, ...workingNl, ...accessNl, ...inboxNl, ...opanelNl, ...mailAccNl, ...projectsNl, ...homeNl, ...notificationsNl, ...architectureNl, ...commanderNl },
};

/** Active locale. Defaults to "en" — same default as the backend
 *  (KernelConfig.language). */
export const locale = writable<Locale>("en");

/** BCP 47 tag for dates and numbers in a UI locale: the regional variant Kernl writes in. */
const BCP47: Record<string, string> = { en: "en-US", es: "es-AR", nl: "nl-NL" };
export function bcp47(loc: string): string {
  return BCP47[loc] ?? loc;
}

/** The active locale as a BCP 47 tag, for `toLocaleDateString($dateLocale, …)`. */
export const dateLocale = derived(locale, ($locale) => bcp47($locale));

/** Load a locale dynamically. */
export async function loadLocale(loc: Locale): Promise<void> {
  if (translations[loc]) {
    locale.set(loc);
    return;
  }
  try {
    const mod = await import(`./${loc}.js`);
    translations[loc] = mod.default;
    locale.set(loc);
  } catch {
    console.warn(`Locale "${loc}" not found, falling back to English`);
    locale.set("en");
  }
}

/** Translate. Fallback chain: active locale → en → raw key. */
export const t = derived(locale, ($locale): Translate => {
  return (key: string, params?: Record<string, string | number>): string => {
    let text = translations[$locale]?.[key] ?? translations.en?.[key] ?? key;
    if (params) {
      for (const [k, v] of Object.entries(params)) {
        text = text.replace(`{${k}}`, String(v));
      }
    }
    return text;
  };
});

const SUPPORTED: Locale[] = ["en", "es", "nl", "de", "fr", "pt", "ja", "zh"];

function isLocale(v: string): v is Locale {
  return (SUPPORTED as string[]).includes(v);
}

/**
 * Resolve the startup locale:
 *   1. A locale the user picked manually (localStorage) always wins.
 *   2. Otherwise ask /api/config/public for the backend's language.
 *   3. Otherwise fall back to the browser locale.
 *   4. Default: "en".
 */
export async function initLocale(): Promise<void> {
  const saved = localStorage.getItem("kernel_locale");
  if (saved && isLocale(saved)) {
    await loadLocale(saved);
    return;
  }

  try {
    const res = await fetch("/api/config/public");
    if (res.ok) {
      const data = (await res.json()) as { language?: string };
      if (localStorage.getItem("kernel_locale") !== saved) return;
      if (data.language && isLocale(data.language)) {
        await loadLocale(data.language);
        return;
      }
    }
  } catch {
    // Ignore — fall through to the browser locale.
  }

  if (localStorage.getItem("kernel_locale") !== saved) return;
  const browser = navigator.language.split("-")[0];
  if (isLocale(browser)) {
    await loadLocale(browser);
    return;
  }
  await loadLocale("en");
}

/**
 * Switch the locale and persist it in localStorage as the user's preference.
 * Called from the language selector in settings.
 */
export async function setUserLocale(loc: Locale): Promise<void> {
  localStorage.setItem("kernel_locale", loc);
  await loadLocale(loc);
}
