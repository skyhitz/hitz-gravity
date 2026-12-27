// The rules every workflow here follows. They keep a moved tag, a compromised
// package and a stranger's pull request away from what the workflows hold:
// the Cloudflare token, write access to this repository, signed releases.
//
// Run by check-workflows.yml on every change to .github/, and by hand with
//   node --test .github/workflows.test.mjs
//
// Reads the files by their indentation, two spaces a level, not as YAML in
// general: no packages are installed for this.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

const DIR = new URL("./workflows/", import.meta.url);

/** The parts of `text` that start with a line matching `start`. */
const parts = (text, start) => text.split(new RegExp(`^(?=${start})`, "m")).filter((part) => new RegExp(`^${start}`).test(part));

/** What each `run:` hands to the shell. */
function scripts(text) {
  const found = [];
  const lines = text.split("\n");
  lines.forEach((line, i) => {
    const run = /^(\s*(?:- )?)run: ?(.*)$/.exec(line);
    if (!run) return;
    let end = i + 1;
    while (end < lines.length && (!lines[end].trim() || lines[end].search(/\S/) > run[1].length)) end++;
    found.push([run[2], ...lines.slice(i + 1, end)].join("\n"));
  });
  return found;
}

for (const name of readdirSync(DIR)) {
  const text = readFileSync(new URL(name, DIR), "utf8").replace(/^\s*#.*\n/gm, "");
  const jobs = parts(text.slice(text.indexOf("\njobs:\n") + 7), " {2}[\\w-]+:\\n");
  const steps = parts(text, " {6}- ");

  test(`${name}: an action is named by its commit, a tag can be moved`, () => {
    for (const [, uses] of text.matchAll(/^\s*(?:- )?uses: (.*)$/gm)) assert.match(uses, /^[\w./-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/);
  });

  test(`${name}: permissions are granted to a job, not to the workflow`, () => {
    assert.match(text, /^permissions: \{\}$/m);
  });

  test(`${name}: no other trigger than those that run this repository's own code`, () => {
    const triggers = text.slice(text.indexOf("\non:\n") + 5).split(/^\S/m)[0].matchAll(/^ {2}(\w+):/gm);
    for (const [, trigger] of triggers) assert.match(trigger, /^(push|pull_request|schedule|workflow_dispatch)$/);
  });

  test(`${name}: a checkout leaves no token behind`, () => {
    for (const step of steps) if (step.includes("uses: actions/checkout@")) assert.match(step, /^ {10}persist-credentials: false$/m);
  });

  test(`${name}: a script gets values from its environment, not pasted into it`, () => {
    for (const script of scripts(text)) assert.doesNotMatch(script, /\$\{\{/);
  });

  test(`${name}: a job ends`, () => {
    assert.ok(jobs.length);
    for (const job of jobs) if (job.includes("\n    runs-on:")) assert.match(job, /^ {4}timeout-minutes: \d+$/m);
  });

  test(`${name}: the Cloudflare token meets wrangler and no other package`, () => {
    for (const job of jobs.filter((j) => j.includes("secrets.CLOUDFLARE"))) {
      assert.match(job, /^ {4}environment:\n {6}name: Cloudflare$/m);
      assert.match(job, /^ {4}needs: build$/m);
      for (const line of job.split("\n")) if (line.includes("secrets.")) assert.match(line, /^ {10}\w/, "only the steps that need a secret get it");
      for (const script of scripts(job)) {
        assert.doesNotMatch(script, /\b(npx|dlx|(npm|pnpm) (run|exec|test|build|start))\b/);
        for (const install of script.match(/^.*\b(npm ci|npm i|(npm|pnpm) install)\b.*$/gm) ?? []) assert.match(install, /--ignore-scripts/);
      }
    }
  });
}
