import { describe, expect, it } from "bun:test";
import { promptStyleDirective } from "../src/core/i18n/prompts.js";

describe("promptStyleDirective", () => {
  it("covers what the operator reads, in the kernel's language", () => {
    const es = promptStyleDirective("es");
    for (const word of ["preguntas y sus opciones", "issues", "sugerencias", "borradores para aprobar"]) expect(es).toContain(word);
    expect(promptStyleDirective("en")).toContain("questions and their options");
    expect(promptStyleDirective("nl")).toContain("vragen en hun opties");
  });

  it("does not take an English goal or letter as a request for English, and leaves code and outside texts alone", () => {
    const es = promptStyleDirective("es");
    expect(es).toContain("NO es motivo para escribir en inglés");
    expect(es).toContain("convención del repo");
    expect(es).toContain("texto para terceros");
  });
});
