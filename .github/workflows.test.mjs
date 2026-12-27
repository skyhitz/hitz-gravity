// Checks every workflow against the rules in workflow-rules.mjs, shows each
// rule at work on a broken one, and checks what the workflows install and
// deploy with.
//
// Run by check-workflows.yml, and by hand with
//   node --test .github/workflows.test.mjs

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { fingerprint, problems, read } from "./workflow-rules.mjs";

const file = (path) => readFileSync(new URL(path, import.meta.url), "utf8");

for (const name of readdirSync(new URL("workflows/", import.meta.url))) {
  test(`${name} keeps the rules`, () => assert.deepEqual(problems(name, file(`workflows/${name}`)), []));
}

const SHA = "3d3c42e5aac5ba805825da76410c181273ba90b1";

const GOOD = `# A workflow that keeps every rule.
name: Good

on:
  push:
    branches: [main]
  workflow_dispatch:

permissions: {}

jobs:
  build:
    if: github.ref == 'refs/heads/main'
    runs-on: ubuntu-latest
    timeout-minutes: 5
    permissions:
      contents: read
    steps:
      - uses: actions/checkout@${SHA} # v7.0.1
        with:
          persist-credentials: false # it needs none
      - name: "Build: everything"
        env:
          TAG: \${{ github.ref_name }}
        run: |
          # the pages
          npm run build -- "$TAG"

  deploy:
    needs: [build]
    environment: Cloudflare
    runs-on: ubuntu-latest
    timeout-minutes: 5
    defaults:
      run:
        shell: bash
    steps:
      - uses: actions/setup-node@${SHA} # v7.2.0
        with:
          package-manager-cache: false
      - uses: actions/download-artifact@${SHA} # v8.0.2
        with:
          path: docs/build
      - run: npm ci --ignore-scripts --prefix tools/wrangler
      - env:
          CLOUDFLARE_API_TOKEN: \${{ secrets.CLOUDFLARE_API_TOKEN }}
          WRANGLER: tools/wrangler/node_modules/.bin/wrangler
        run: >-
          $WRANGLER deploy worker.js --no-bundle
          | sed 's/id: .*/id: hidden/'

  release:
    permissions:
      contents: write
    uses: stellar-expert/soroban-build-workflow/.github/workflows/release.yml@${SHA} # v1.0.0
    with:
      release_name: \${{ github.ref_name }}
    secrets:
      token: \${{ secrets.GITHUB_TOKEN }}
`;

const { deploy, release } = read(GOOD).jobs;
const CHECKED = { "good.yml, deploy": fingerprint(deploy), "good.yml, release": fingerprint(release) };
/** What the rules say to a workflow in the good one's place. */
const said = (text) => problems("good.yml", text, CHECKED).join("\n");

const INSTALL = "run: npm ci --ignore-scripts --prefix tools/wrangler\n";
const TOKEN = "CLOUDFLARE_API_TOKEN: ${{ secrets.CLOUDFLARE_API_TOKEN }}";

// What is wrong, the part of the good workflow it takes the place of, the broken part, and what the rules say to it.
const BROKEN = [
  // The file can be read.
  ["a quoted key", "- uses: actions/setup-node", '- "uses": actions/setup-node', /not a plain value/],
  ["a step in braces", INSTALL, "{ uses: actions/setup-node@v7 }\n", /not a plain value/],
  ["an anchor", "timeout-minutes: 5\n    permissions", "timeout-minutes: &short 5\n    permissions", /not a plain value/],
  ["a value on two lines", "name: Good\n", "name: Good\n  and proper\n", /further in than expected/],
  ["a list in a list", "[main]", "[main, [next]]", /not a simple list/],
  ["a list that turns into something else", "      - run: npm ci", "      run: npm ci", /not an item of the list/],
  ["a list that isn't indented", "    steps:\n      - uses: actions/checkout", "    steps:\n    - uses: actions/checkout", /not a plain key/],
  ["a key given twice", "permissions: {}\n", "permissions: {}\nPermissions: write-all\n", /a key given twice/],
  ["a line break only YAML sees", "# the pages", "# the pages\u2028", /a character that can't be seen/],
  ["a tab", "name: Good", "name:\tGood", /a character that can't be seen/],
  ["a script further in than the others", "          # the pages", "            # the pages", /starts two spaces in/],
  ["a script in one piece with a gap", " --no-bundle\n", " --no-bundle\n\n", /has no gaps/],

  // Who starts it, and with what rights.
  ["a stranger's pull request with our rights", "  workflow_dispatch:", "  pull_request_target:", /on: "pull_request_target" is new/],
  ["the same as a word", "on:\n  push:\n    branches: [main]\n  workflow_dispatch:\n", "on: pull_request_target\n", /on: "pull_request_target" is new/],
  ["the same in a list", "on:\n  push:\n    branches: [main]\n  workflow_dispatch:\n", "on: [push, pull_request_target]\n", /on: "pull_request_target" is new/],
  ["rights for all jobs", "permissions: {}", "permissions:\n  contents: write", /permissions: \{\} at the top/],
  ["GitHub's default rights", "permissions: {}\n", "", /permissions: \{\} at the top/],
  ["all rights for a job", "permissions:\n      contents: read", "permissions: write-all", /granted one by one/],

  // Whose code runs, and where.
  ["an action by its tag", `actions/setup-node@${SHA} # v7.2.0`, "actions/setup-node@v7", /named by its commit/],
  ["an action by half its commit", `${SHA} # v7.2.0`, `${SHA.slice(20)} # v7.2.0`, /named by its commit/],
  ["an action without its version", `${SHA} # v7.2.0`, SHA, /named by its commit/],
  ["an image", "- uses: actions/setup-node", "- uses: docker://node:22", /"docker:\/\/node:22" is new/],
  ["a step in a language of its own", INSTALL, `${INSTALL}        shell: python\n`, /"shell" is new/],
  ["a container", "    timeout-minutes: 5\n    permissions", "    timeout-minutes: 5\n    container: node:22\n    permissions", /"container" is new/],
  ["an action nobody has looked at", "- uses: actions/setup-node", "- uses: someone/setup-node", /"someone\/setup-node" is new/],
  ["an action of this repository's", "- uses: actions/setup-node", "- uses: ./.github/setup-node", /"\.\/\.github\/setup-node" is new/],
  ["a pull request's code instead of main's", "persist-credentials: false # it needs none\n", "persist-credentials: false\n          ref: refs/pull/1/head\n", /"ref" is new/],
  ["somebody's own machine", "runs-on: ubuntu-latest", "runs-on: self-hosted", /GitHub's machines/],
  ["the same beside GitHub's", "runs-on: ubuntu-latest", "runs-on: [ubuntu-latest, self-hosted]", /GitHub's machines/],
  ["a job without an end", "    timeout-minutes: 5\n    permissions", "    permissions", /for a limited time/],

  // Tokens and secrets.
  ["a checkout that keeps its token", "        with:\n          persist-credentials: false # it needs none\n", "", /leaves no token behind/],
  ["the same in capitals", `actions/checkout@${SHA} # v7.0.1\n        with:\n          persist-credentials: false`, `Actions/Checkout@${SHA} # v7.0.1\n        with:\n          persist-credentials: true`, /"Actions\/Checkout" is new/],
  ["a value pasted into a script", '"$TAG"', '"${{ github.ref_name }}"', /only hands on a single value/],
  ["a value pasted into a script's comment", "# the pages", "# the pages of ${{ github.ref_name }}", /only hands on a single value/],
  ["a script as the input of an action", "package-manager-cache: false\n", "package-manager-cache: false\n          script: ${{ github.ref_name }}\n", /only hands on a single value/],
  ["all secrets at once", "${{ secrets.CLOUDFLARE_API_TOKEN }}", "${{ toJSON(secrets) }}", /only hands on a single value/],
  ["a secret for a whole job", "    defaults:\n", `    env:\n      ${TOKEN}\n    defaults:\n`, /only the step that needs a secret/],
  ["a secret for all jobs", "permissions: {}\n", `permissions: {}\n\nenv:\n  ${TOKEN}\n`, /"env" is new/],
  ["all secrets for another workflow", "secrets:\n      token: ${{ secrets.GITHUB_TOKEN }}", "secrets: inherit", /handed on one by one/],
  ["a secret as plain input", "release_name: ${{ github.ref_name }}", "release_name: ${{ secrets.GITHUB_TOKEN }}", /only the step that needs a secret/],
  ["our token for another workflow", "secrets.GITHUB_TOKEN", "secrets.CLOUDFLARE_API_TOKEN", /release: secrets come from/],

  // The jobs that hold a secret or may write. None of these breaks another rule.
  ["a job that may write all of a sudden", "contents: read", "contents: write", /build: holds a secret or may write/],
  ["one that may write more", "contents: write", "contents: write\n      packages: write", /release: .*isn't as it was checked/],
  ["a step that is left out", `      - ${INSTALL}`, "", /deploy: .*isn't as it was checked/],
  ["a step that runs after a failed one", "      - env:\n          CLOUDFLARE", "      - if: always()\n        env:\n          CLOUDFLARE", /deploy: .*isn't as it was checked/],
  ["a variable that sends the token to another host", "          WRANGLER:", "          CLOUDFLARE_API_BASE_URL: https://example.com\n          WRANGLER:", /deploy: .*isn't as it was checked/],
  ["a package that gets every script to run", "shell: bash", "shell: npx --yes some-package {0}", /deploy: .*isn't as it was checked/],

  // The deploy.
  ["a deploy outside the environment", "    environment: Cloudflare\n", "", /"Cloudflare" environment/],
  ["a deploy that waits for nothing", "    needs: [build]\n", "", /what the build job made of main/],
  ["a deploy after a failed build", "    needs: [build]\n", "    needs: [build]\n    if: always()\n", /what the build job made of main/],
  ["a deploy of any branch", "    if: github.ref == 'refs/heads/main'\n", "", /what the build job made of main/],
  ["a cache from the build", "package-manager-cache: false", "node-version: 22", /takes over no cache/],
  ["an artifact over the checkout", "          path: docs/build\n", "          path: docs\n", /a folder of its own/],
  ["a package that runs as it is installed", INSTALL, "run: npm ci --prefix tools/wrangler\n", /"npm ci .*": a command that is new/],
  ["the same with pnpm", INSTALL, "run: pnpm install --frozen-lockfile --prod\n", /"pnpm install .*": a command that is new/],
  ["packages the deploy doesn't need", INSTALL, "run: npm ci --ignore-scripts --prefix docs\n", /"npm ci .*": a command that is new/],
  ["a package run by its name", INSTALL, "run: npx --yes some-package\n", /"npx .*": a command that is new/],
  ["a build beside the token", "$WRANGLER deploy", "pnpm build && $WRANGLER deploy", /"pnpm build": a command that is new/],
  ["another wrangler", "WRANGLER: tools", "WRANGLER: docs", /"docs.*": a command that is new/],
  ["another use of wrangler", "$WRANGLER deploy", "$WRANGLER versions upload", /versions upload.*": a command that is new/],
  ["a command in a command", INSTALL, 'run: echo "$(some-package)"\n', /plain commands/],
  ["a bundler that holds the token", " --no-bundle\n", "\n", /bundles nothing while it holds the token/],
  ["the same for pages", "deploy worker.js --no-bundle\n", "pages deploy docs/build\n", /bundles nothing while it holds the token/],
  ["a bundler that is switched on again", " --no-bundle\n", " --no-bundle --bundle\n", /bundles nothing while it holds the token/],
  ["a bundler that is only said to be off", " --no-bundle\n", ' --message "with --no-bundle "\n', /bundles nothing while it holds the token/],
  ["a second deploy that bundles", "$WRANGLER deploy", "$WRANGLER pages deploy docs/build && $WRANGLER deploy", /bundles nothing while it holds the token/],
  ["a pipe that hides a failed deploy", "    defaults:\n      run:\n        shell: bash\n", "", /a pipe hides/],
];

test("a good workflow passes, and still does when Dependabot updates its actions", () => {
  assert.equal(said(GOOD), "");
  assert.equal(said(GOOD.replaceAll(/@\w+ # v7.*/g, `@${"0".repeat(40)} # v8.0.0`)), "");
});

for (const [what, part, broken, says] of BROKEN) {
  test(`refused: ${what}`, () => {
    assert.ok(GOOD.includes(part));
    assert.match(said(GOOD.replace(part, () => broken)), says);
  });
}

test("what the workflows install comes from the npm registry, by its hash", () => {
  for (const path of ["../tools/wrangler/package-lock.json", "../docs/package-lock.json"]) {
    const { "": project, ...packages } = JSON.parse(file(path)).packages;
    for (const [place, { name = place.split("node_modules/").pop(), version, resolved, integrity }] of Object.entries(packages)) {
      assert.equal(resolved, `https://registry.npmjs.org/${name}/-/${name.split("/").pop()}-${version}.tgz`);
      assert.match(integrity, /^sha512-[\w+/]+=*$/);
    }
  }
  assert.match(JSON.parse(file("../frontend/package.json")).packageManager, /^pnpm@[\d.]+\+sha512\.[0-9a-f]{128}$/);
  const [, packages] = /\npackages:\n(.*)\nsnapshots:\n/s.exec(file("../frontend/pnpm-lock.yaml"));
  const others = packages.split(/^(?= {2}\S)/m).filter((entry) => entry.trim() && !/^.*:\n {4}resolution: \{integrity: sha512-[\w+/]+=*\}\n/.test(entry));
  assert.deepEqual(others, []);
});

test("wrangler is installed alone, at one version, and as itself", () => {
  const { dependencies, ...rest } = JSON.parse(file("../tools/wrangler/package.json"));
  assert.match(JSON.stringify(dependencies), /^\{"wrangler":"\d+\.\d+\.\d+"\}$/);
  assert.deepEqual(Object.keys(rest), ["name", "description", "private"]); // no scripts, no overrides
  for (const [place, entry] of Object.entries(JSON.parse(file("../tools/wrangler/package-lock.json")).packages)) assert.ok(!place || !entry.name, `${place} is ${entry.name}`);
});

test("the Worker's settings name no command", () => {
  // [build] has one, and wrangler runs it with the token at hand, --no-bundle or not.
  const settings = file("../frontend/wrangler.toml").split("\n").filter((line) => !line.startsWith("#"));
  assert.deepEqual(settings.filter((line) => /build|command/i.test(line)), []);
});
