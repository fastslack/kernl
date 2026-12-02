/**
 * defuddle extracts the article; the regex extractor referees it.
 *
 * On real feeds defuddle kept the article and left out the lists and author rows
 * the regex extractor carries along, but on a
 * page that was little more than a short quote it returned the sponsor and the
 * "recent articles" list. Its answer is taken only when most of its words are
 * also in what the regex extractor found. defuddle is stubbed here so each way
 * it can answer is pinned down.
 */

import { describe, it, expect, mock, beforeEach } from "bun:test";

let answer: () => { content: string | null } = () => ({ content: "" });
mock.module("defuddle", () => ({ default: class { parse() { return answer(); } } }));

const { extractArticle, extractArticleBest } = await import("../assets/extensions/home/rss-reader/_module/article.js");

const ARTICLE = [
  "Utilisation is the whole game. A fleet at forty percent utilisation needs more than twice the capital of one",
  "at ninety, for the same delivered throughput, and the gap compounds every quarter the fleet stays idle.",
  "Scheduling is where that gap is won back: batch the training runs, pack inference onto fewer cards, and",
  "retire the hardware that cannot keep up before it drags the whole cluster's average down with it.",
].join(" ");

const PAGE = `<!doctype html><html><body>
  <nav><a href="/home">Home</a></nav>
  <article><h1>GPU Management</h1><p>${ARTICLE}</p></article>
  <footer>Copyright</footer></body></html>`;

describe("the article defuddle finds, refereed by the regex extractor", () => {
  beforeEach(() => { answer = () => ({ content: "" }); });

  it("takes defuddle's article when the regex extractor found the same text", async () => {
    answer = () => ({ content: `<div><p>${ARTICLE}</p><p>One more paragraph about scheduling utilisation and capital.</p></div>` });
    const best = await extractArticleBest(PAGE, "https://example.com/post");
    expect(best.html).toContain("One more paragraph");
    expect(best.html).not.toContain("<div");
  });

  it("keeps the regex extractor's answer when defuddle returned a different block", async () => {
    const recent = Array.from({ length: 12 }, (_, i) => `<li><a href="/p${i}">Notes on harbour lighthouse orchard granary number ${i}</a></li>`).join("");
    answer = () => ({ content: `<p>Sponsored by Acme, review faster with the inbox.</p><h2>Recent articles</h2><ul>${recent}</ul>` });
    const best = await extractArticleBest(PAGE, "https://example.com/post");
    expect(best).toEqual(extractArticle(PAGE, "https://example.com/post"));
  });

  it("keeps the regex extractor's answer when defuddle found too little or nothing", async () => {
    answer = () => ({ content: "<p>Utilisation is the whole game.</p>" });
    expect(await extractArticleBest(PAGE, "https://example.com/post")).toEqual(extractArticle(PAGE, "https://example.com/post"));
    answer = () => ({ content: null });
    expect(await extractArticleBest(PAGE, "https://example.com/post")).toEqual(extractArticle(PAGE, "https://example.com/post"));
  });

  it("keeps the regex extractor's answer when defuddle throws", async () => {
    answer = () => { throw new Error("parse failed"); };
    expect(await extractArticleBest(PAGE, "https://example.com/post")).toEqual(extractArticle(PAGE, "https://example.com/post"));
  });

  it("resolves defuddle's relative links against the page, as the regex extractor does", async () => {
    answer = () => ({ content: `<p>${ARTICLE} <a href="/more">more</a></p>` });
    const best = await extractArticleBest(PAGE, "https://example.com/post");
    expect(best.html).toContain('href="https://example.com/more"');
  });
});
