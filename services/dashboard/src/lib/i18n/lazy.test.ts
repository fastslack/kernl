import { expect, test } from "bun:test";
import { get } from "svelte/store";
import { loadLocale, locale, t } from "./index";

test("lazy dictionaries respect the latest selection and fall back to English", async () => {
  const previous = get(locale);
  try {
    await Promise.all([loadLocale("nl"), loadLocale("en")]);
    expect(get(locale)).toBe("en");
    await loadLocale("es");
    expect(get(t)("action.retry")).toBe("Reintentar");
    await loadLocale("nl");
    expect(get(t)("action.retry")).not.toBe("Retry");
    await loadLocale("fr");
    expect(get(t)("action.retry")).toBe("Retry");
  } finally {
    await loadLocale(previous);
  }
});
