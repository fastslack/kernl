/**
 * LinkedIn extension — frontend page bundle entry ("/linkedin": connect an
 * account, see when its token runs out, and what was posted).
 *
 * Compiled by services/dashboard/scripts/build-ext-frontend.mjs into
 * ../entry.js (self-contained ES module, Svelte runtime included).
 */
import Page from "./Page.svelte";
import { createMount } from "$shared/mount";

export const mount = createMount(Page);
