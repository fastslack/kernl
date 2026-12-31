import { writable, derived } from "svelte/store";
import en, { type I18nKey } from "./en.js";
import llmEn, { type LlmConnectKey } from "./llm-connect.en.js";
import mailSyncEn, { type MailSyncKey } from "./mail-sync.en.js";
import storageEn, { type StorageKey } from "./storage.en.js";
import attachEn, { type AttachmentsKey } from "./attachments.en.js";
import graphEn, { type GraphKey } from "./graph.en.js";
import tmEn, { type TimeMachineKey } from "./time-machine.en.js";
import workingEn, { type WorkingHudKey } from "./working-hud.en.js";
import accessEn, { type AccessKey } from "./access.en.js";
import inboxEn, { type InboxKey } from "./inbox.en.js";
import opanelEn, { type OpanelKey } from "./opanel.en.js";
import homeEn, { type HomeKey } from "./home.en.js";
import notificationsEn, { type NotificationsKey } from "./notifications.en.js";
import architectureEn, { type ArchitectureKey } from "./architecture.en.js";
import commanderEn, { type CommanderKey } from "./commander.en.js";
import mailAccEn, { type MailAccountsKey } from "./mail-accounts.en.js";
import projectsEn, { type ProjectsKey } from "./projects.en.js";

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
};

/** Active locale. Defaults to "en" — same default as the backend
 *  (KernelConfig.language). */
export const locale = writable<Locale>("en");

/** The operator's locale once it is known, "" while the page starts on the English default. For work a wrong guess
 *  would waste, like asking a model for a translation. */
export const settledLocale = writable<Locale | "">("");

/** BCP 47 tag for dates and numbers in a UI locale: the regional variant LifeKernl writes in. */
const BCP47: Record<string, string> = { en: "en-US", es: "es-AR", nl: "nl-NL" };
export function bcp47(loc: string): string {
  return BCP47[loc] ?? loc;
}

/** The active locale as a BCP 47 tag, for `toLocaleDateString($dateLocale, …)`. */
export const dateLocale = derived(locale, ($locale) => bcp47($locale));

// Keep English available synchronously for startup and failed chunk loads.
const loaders: Partial<Record<Locale, () => Promise<{ default: Record<string, string> }>>> = {
  es: () => import("./bundle-es.js"),
  nl: () => import("./bundle-nl.js"),
};
let localeRequest = 0;

export async function loadLocale(loc: Locale): Promise<void> {
  const request = ++localeRequest;
  const load = loaders[loc];
  if (!translations[loc] && load) {
    try {
      translations[loc] = (await load()).default;
    } catch {
      console.warn(`Could not load locale "${loc}", falling back to English`);
    }
  }
  if (request !== localeRequest) return;
  const active = translations[loc] ? loc : "en";
  locale.set(active);
  settledLocale.set(active);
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
