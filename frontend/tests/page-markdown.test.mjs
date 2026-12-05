// The markdown version of each content page (app/lib/page-markdown.ts): what an
// agent gets when it asks skyhitz.io for Accept: text/markdown. It is written
// from the same modules the pages render, so these tests check that it says
// what the page says, in markdown an agent can follow without the site.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { ABOUT_CARDS, ABOUT_LEDE, LOOP_STEPS } from "../app/lib/about.ts";
import { FAQS } from "../app/lib/faq.ts";
import {
  API_ENDPOINTS,
  CLAUDE_CODE,
  CONTRACT_ADDRESSES,
  CURL_QUOTE,
  CURL_SWAP,
  JS_FLOW,
  MCP_JSON,
  MCP_TOOLS,
} from "../app/lib/integrate.ts";
import { pageMarkdown } from "../app/lib/page-markdown.ts";
import { HITZ_CONTRACT, MARKDOWN_PAGES, PAGE_TEXT, VAULT_CONTRACT, pageUrl } from "../app/lib/site.ts";
import { TERMINAL_CURL, TERMINAL_ENDPOINTS } from "../app/lib/terminal.ts";
import { publicPlans } from "../functions/_lib/terminal/plans.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const WHITEPAPER = readFileSync(join(root, "WHITEPAPER.md"), "utf8");
const files = pageMarkdown(WHITEPAPER);

/** A file's front matter (each value a JSON string) and the body after it. */
function split(file) {
  const m = /^---\n([\s\S]*?)\n---\n\n/.exec(file);
  assert.ok(m, `front matter first:\n${file.slice(0, 200)}`);
  const front = {};
  for (const line of m[1].split("\n")) {
    const at = line.indexOf(": ");
    front[line.slice(0, at)] = JSON.parse(line.slice(at + 2));
  }
  return { front, body: file.slice(m[0].length) };
}

/** The text with fenced code blocks taken out. */
const outsideFences = (text) => text.replace(/^```.*\n[\s\S]*?^```$/gm, "");

test("writes one file per markdown page", () => {
  assert.deepEqual(Object.keys(files).sort(), [...new Set(Object.values(MARKDOWN_PAGES))].sort());
});

test("every file opens with front matter naming its page, then an H1", () => {
  for (const [page, file] of Object.entries(MARKDOWN_PAGES)) {
    if (!(page in PAGE_TEXT)) continue; // /trade/ is the home page at a second address
    const { front, body } = split(files[file]);
    assert.deepEqual(front, { title: PAGE_TEXT[page].title, description: PAGE_TEXT[page].description, url: pageUrl(page) }, file);
    assert.match(body, /^# \S/, `${file} starts with an H1`);
  }
});

test("links are absolute and there is no HTML", () => {
  for (const [file, text] of Object.entries(files)) {
    const prose = outsideFences(text);
    for (const [, target] of prose.matchAll(/\]\(([^)\s]*)/g)) {
      assert.match(target, /^(https:\/\/|#)/, `${file}: link to ${target}`);
    }
    assert.doesNotMatch(prose, /<[a-z]/i, `${file} has HTML`);
  }
});

test("no dashes in the text we write", () => {
  for (const [file, text] of Object.entries(files)) {
    assert.doesNotMatch(text, /[—–]/, `${file}: house style is no em or en dashes`);
  }
});

test("the home page says what the page says", () => {
  const home = files["/index.md"];
  const says = [
    ABOUT_LEDE,
    ...LOOP_STEPS.flatMap((step) => [step.title, step.text]),
    ...ABOUT_CARDS.map((card) => card.text),
    ...FAQS.flatMap((faq) => [faq.question, faq.answer]),
    HITZ_CONTRACT,
    VAULT_CONTRACT,
    "https://skyhitz.io/mcp",
    "https://skyhitz.io/api/v1/vault",
  ];
  for (const text of says) assert.ok(home.includes(text), `missing: ${text.slice(0, 80)}`);
});

test("the whitepaper is WHITEPAPER.md without the maintainer note", () => {
  const paper = files["/whitepaper.md"];
  assert.ok(!paper.includes("This markdown is the canonical text"));
  const lines = WHITEPAPER.split("\n");
  const noteStart = lines.findIndex((line) => line.startsWith("> **Note.** This markdown is the canonical text"));
  assert.ok(noteStart > 0, "WHITEPAPER.md still has its maintainer note");
  let noteEnd = noteStart;
  while (lines[noteEnd + 1]?.startsWith(">")) noteEnd++;
  lines.forEach((line, i) => {
    if (i >= noteStart && i <= noteEnd) return;
    if (/\]\(\.?\.?\//.test(line)) return; // a relative link, made absolute below
    assert.ok(paper.includes(line), `line ${i + 1} of WHITEPAPER.md is missing: ${line}`);
  });
  for (const path of ["AUDIT.md", "contracts/sovereign-vault/INTEGRATION.md", "LEGAL.md"]) {
    assert.ok(paper.includes(`](https://github.com/skyhitz/hitz-gravity/blob/main/${path})`), path);
  }
});

test("integrate lists every tool, endpoint, address and sample", () => {
  const page = files["/integrate.md"];
  const says = [
    ...MCP_TOOLS.map(([name]) => name),
    ...API_ENDPOINTS.map(([route]) => route),
    ...CONTRACT_ADDRESSES.map(([, address]) => address),
    CURL_QUOTE,
    CURL_SWAP,
    JS_FLOW,
    CLAUDE_CODE,
    MCP_JSON,
  ];
  for (const text of says) assert.ok(page.includes(text), `missing: ${text.slice(0, 80)}`);
});

test("terminal lists every plan and endpoint", () => {
  const page = files["/terminal.md"];
  const says = [
    ...publicPlans().flatMap((plan) => [plan.name, `$${plan.usd_per_30_days}`, ...plan.features]),
    ...TERMINAL_ENDPOINTS.map(([route]) => route),
    TERMINAL_CURL,
    "https://skyhitz.io/auth.md",
  ];
  for (const text of says) assert.ok(page.includes(text), `missing: ${text.slice(0, 80)}`);
});

test("monitor points to the live numbers", () => {
  const page = files["/monitor.md"];
  for (const url of ["https://skyhitz.io/api/v1/vault", "https://skyhitz.io/api/v1/account"]) {
    assert.ok(page.includes(url), url);
  }
});
