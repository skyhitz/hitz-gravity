// The rules every workflow here follows. They keep a moved tag, a compromised
// package and a stranger's pull request away from what the workflows hold: the
// Cloudflare token, write access to this repository, signed releases.
//
// A rule can't hold for something it was never shown. So what is new here, a
// key, a trigger, an action, a way of writing YAML, is refused until somebody
// has thought about it and added it below. And a job that holds a secret or
// may write stays as it was checked, to the letter (CHECKED).
//
// workflows.test.mjs runs the rules, and shows each of them at work.

import { createHash } from "node:crypto";

const TRIGGERS = ["push", "pull_request", "schedule", "workflow_dispatch"];

const KEYS = {
  workflow: ["name", "on", "permissions", "concurrency", "jobs"],
  job: ["if", "needs", "runs-on", "timeout-minutes", "permissions", "environment", "defaults", "env", "steps"],
  call: ["if", "permissions", "uses", "with", "secrets"], // a job that is another workflow
  step: ["name", "id", "if", "uses", "with", "env", "run"],
};

/** The actions in use, and the workflows of others, with what each may be told. */
const USES = {
  "actions/checkout": ["persist-credentials", "sparse-checkout"],
  "actions/download-artifact": ["name", "path"],
  "actions/setup-node": ["node-version", "package-manager-cache"],
  "actions/upload-artifact": ["name", "path", "include-hidden-files", "if-no-files-found", "retention-days"],
  "stellar-expert/soroban-build-workflow/.github/workflows/release.yml": ["release_name", "release_description", "relative_path", "package"],
};

/**
 * The jobs that hold a secret or may write, by the fingerprint they had when
 * somebody last checked all of them. The rules know what has gone wrong
 * before, but no rule notices that a step is missing, or that a variable sends
 * wrangler and the token to another host. So any change to such a job is
 * refused until its new fingerprint is here.
 */
const CHECKED = {
  "deploy-docs.yml, deploy": "355e371d4ea22bca6204ee40e7df575c47c0ceebff2b7cacad4cfdaae24b048f",
  "deploy-frontend.yml, deploy": "407b841863753e7b5e92be915db77a73ed7fe402004c1447f188d9a7b9456ed5",
  "monthly-report.yml, report": "86d77a7a11cceed941ba1cc9f9299040fdbf4e66f0ab2ca399f99efaff1b4933",
  "publish-mcp.yml, publish": "7c840d40ea49588cb37e651f1b5da7f7737d407951638d8cc131299a54379ecb",
  "release-sovereign-vault.yml, release-sovereign-vault": "1f042c6f25b5ab3a4b6d3a3aa47b9aadf9149d48e8196577096337b835394ea3",
  "release.yml, release-gravity-token": "e2c16c78622d93fcf1d2ed34fdaa05f96b36876550d4d8fbb0cfedbe0997753f",
};

/** What a job that holds a secret may run: every command there starts like one of these. */
const DEPLOY_COMMANDS = [
  /^(\.\.\/)?\.github\/wrangler\/node_modules\/\.bin\/wrangler (deploy|pages deploy|d1 migrations apply) /,
  /^npm ci --ignore-scripts --prefix (\.\.\/)?\.github\/wrangler$/,
  /^pnpm install --frozen-lockfile --prod --ignore-scripts$/,
  /^corepack enable$/,
  /^(\[|test|echo|sed) /,
  /^(missing="[^"]*"|exit 1|fi)$/,
];

/** What is wrong with a workflow, given its file's name and text. */
export function problems(file, text, checked = CHECKED) {
  const found = [];
  const rule = (kept, broken) => kept || found.push(broken);
  try {
    const workflow = read(text);
    check(workflow, rule);
    for (const [name, job] of Object.entries(workflow.jobs)) {
      const is = fingerprint(job);
      const holds = holdsSecret(job) || Object.values(job.permissions ?? {}).includes("write");
      rule(!holds || checked[`${file}, ${name}`] === is, `${name}: holds a secret or may write, and isn't as it was checked. Read all of it, then put "${file}, ${name}": "${is}" in CHECKED`);
    }
  } catch (err) {
    found.push(err.message);
  }
  return found;
}

/** A job in one word. Anything in it changes that word but the versions of its actions, which Dependabot updates and a rule looks at. */
export function fingerprint({ steps = [], ...job }) {
  const parts = [job, ...steps].map(({ uses, ...rest }) => [uses?.split("@")[0], rest]);
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

/** GITHUB_TOKEN is the job's own, with the rights it was granted. Any other secret is this repository's. */
const holdsSecret = (job) => /secrets\.(?!GITHUB_TOKEN )/.test(JSON.stringify(job));

function check(workflow, rule) {
  const known = (keys, given, where) => {
    // GitHub takes some of them as a single word or as a list, too.
    const words = typeof given === "string" ? [given] : Array.isArray(given) ? given : Object.keys(given ?? {});
    for (const word of words) rule(keys.includes(word), `${where}: "${word}" is new here`);
  };

  known(KEYS.workflow, workflow, "workflow");
  // Others run a stranger's code with this repository's rights, pull_request_target for one.
  known(TRIGGERS, workflow.on, "on");
  rule(JSON.stringify(workflow.permissions) === "{}", "permissions: {} at the top, then each job gets what it needs");

  // GitHub fills in ${{ }} before anything runs: in a script it would be code.
  for (const [path, value] of strings(workflow)) {
    if (!value.includes("${{")) continue;
    const handsOn = /^\$\{\{ [a-z]+(\.[\w-]+)+ \}\}$/.test(value) && /^jobs\.[\w-]+\.(steps\.\d+\.env|with|secrets)\.\w+$/.test(path);
    rule(handsOn, `${path}: \${{ }} only hands on a single value, in a step's env or to another workflow`);
    if (/secrets|token/i.test(value)) rule(/\.(steps\.\d+\.env|secrets)\.\w+$/.test(path), `${path}: only the step that needs a secret gets it`);
  }

  for (const [name, job] of Object.entries(workflow.jobs)) {
    const calls = "uses" in job;
    const steps = calls ? [job] : job.steps;
    known(calls ? KEYS.call : KEYS.job, job, name);
    if (!calls) for (const step of steps) known(KEYS.step, step, `${name}, a step`);

    rule(calls || (job["runs-on"] === "ubuntu-latest" && /^\d+$/.test(job["timeout-minutes"])), `${name}: runs on GitHub's machines, for a limited time`);
    rule(Object.values(job.permissions ?? {}).every((right) => /^(read|write|none)$/.test(right)), `${name}: permissions are granted one by one`);
    rule(typeof job.secrets !== "string", `${name}: secrets are handed on one by one`);
    for (const { uses, with: input } of steps) {
      if (!uses) continue;
      const [action, version] = uses.split("@");
      rule(/^[0-9a-f]{40} # v\d+\.\d+\.\d+$/.test(version), `${name}: ${uses}: an action is named by its commit, a tag can be moved`);
      known(Object.keys(USES), action, name);
      known(USES[action] ?? [], input, `${name}, ${action}`);
      rule(action !== "actions/checkout" || input?.["persist-credentials"] === "false", `${name}: a checkout leaves no token behind`);
    }

    if (holdsSecret(job)) checkDeploy(name, job, steps, workflow, rule);
  }
}

/** A job with the Cloudflare token deploys what was built from main, and runs wrangler but no other package's code. */
function checkDeploy(name, job, steps, workflow, rule) {
  rule((job.environment?.name ?? job.environment) === "Cloudflare", `${name}: secrets come from the "Cloudflare" environment`);
  const buildsMain = workflow.jobs.build?.if === "github.ref == 'refs/heads/main'";
  rule(buildsMain && String(job.needs) === "build" && !job.if, `${name}: deploys what the build job made of main`);

  for (const { uses, with: input, env, run } of steps) {
    // The build ran other packages' code. So nothing it wrote is taken over but
    // its artifact, and that doesn't get to replace a file of the checkout.
    const action = uses?.split("@")[0];
    rule(action !== "actions/setup-node" || input?.["package-manager-cache"] === "false", `${name}: takes over no cache`);
    rule(action !== "actions/download-artifact" || /^(docs\/build|frontend\/out)$/.test(input?.path), `${name}: the artifact gets a folder of its own`);
    if (!run) continue;

    const script = run.replaceAll("$WRANGLER", { ...job.env, ...env }.WRANGLER);
    rule(!/[`<>]|\$\(/.test(script), `${name}: a deploy runs plain commands`);
    for (const part of script.split(/[\n&|;]/)) {
      const command = part.trim().replace(/^(if|then|else)\b ?/, "");
      rule(!command || DEPLOY_COMMANDS.some((start) => start.test(command)), `${name}: "${command}": a command that is new here`);
      // To bundle is to read any file that a package imports, and /proc/self/environ would hold the token.
      rule(!env || !/wrangler (pages )?deploy /.test(command) || command.endsWith(" --no-bundle"), `${name}: wrangler bundles nothing while it holds the token: --no-bundle comes last`);
    }
    rule(!/[^|]\|[^|]/.test(script) || job.defaults?.run?.shell === "bash", `${name}: without shell: bash, a pipe hides that a deploy failed`);
  }
}

/** Every string in a workflow, with where it stands. */
const strings = (value, path = "") =>
  typeof value === "string" ? [[path, value]] : Object.entries(value ?? {}).flatMap(([key, inner]) => strings(inner, path ? `${path}.${key}` : key));

const KEY = /^([A-Za-z][\w-]*):(?: +(.*))?$/;

/**
 * A workflow file as data: maps, lists, and a string for every value. It reads
 * the YAML these files are written in and no other, since no packages are
 * installed for this: two spaces a level, plain keys, values on one line,
 * plain or in simple quotes, [a, b], {}, and scripts after | or >-.
 */
export function read(text) {
  const lines = text.split("\n");
  let at = 0; // the line being read
  const refuse = (why) => {
    throw new Error(`line ${at + 1}: ${why}: ${lines[at]?.trim()}`);
  };

  /** Goes to the next line that says something. How far in it starts, or -1 at the end. */
  const next = () => {
    while (at < lines.length && /^ *(#.*)?$/.test(lines[at])) at++;
    return at < lines.length ? lines[at].search(/[^ ]/) : -1;
  };
  const goesOn = (depth) => {
    const start = next();
    if (start > depth) refuse("further in than expected");
    return start === depth;
  };

  const map = (depth) => {
    const entries = {};
    while (goesOn(depth)) {
      const [, key, rest = ""] = KEY.exec(lines[at].slice(depth)) ?? refuse("not a plain key");
      if (Object.keys(entries).some((other) => other.toLowerCase() === key.toLowerCase())) refuse("a key given twice");
      entries[key] = value(rest, depth);
      if (key === "uses" && rest) entries.uses = rest; // with its comment, which names the version
    }
    return entries;
  };

  const list = (depth) => {
    const items = [];
    while (goesOn(depth)) {
      const [, item] = /^- (.*)$/.exec(lines[at].slice(depth)) ?? refuse("not an item of the list");
      if (KEY.test(item)) lines[at] = lines[at].replace("- ", "  "); // a map, its first key behind the dash
      items.push(KEY.test(item) ? map(depth + 2) : value(item, depth));
    }
    return items;
  };

  /** What stands behind a key or a dash, or else below it. */
  const value = (rest, depth) => {
    const quoted = /^(["'])((?:(?!\1)[^\\])*)\1(?: +#.*)?$/.exec(rest);
    const plain = rest.split(/(?:^| +)#/)[0].replace(/ +$/, "");
    if (plain === "|" || plain === ">-") return script(plain, depth + 2);
    if (!plain) {
      at++;
      if (next() <= depth) return null;
      return lines[at].startsWith("- ", depth + 2) ? list(depth + 2) : map(depth + 2);
    }
    let result = plain;
    if (quoted) result = quoted[2];
    else if (plain === "{}") result = {};
    else if (/^\[.*\]$/.test(plain)) result = plain.slice(1, -1).split(",").map(word);
    else if (!/^[\w$./]/.test(plain) || /:( |$)/.test(plain)) refuse("not a plain value");
    at++;
    return result;
  };
  const word = (item) => {
    const [, quoted, plain] = /^ *(?:"([^"\\]*)"|(\w[\w./-]*)) *$/.exec(item) ?? refuse("not a simple list");
    return quoted ?? plain;
  };

  /** The lines of a script: | keeps them, >- makes one of them. */
  const script = (style, depth) => {
    const own = [];
    at++;
    if (lines[at]?.search(/[^ ]/) !== depth) refuse("a script starts two spaces in");
    for (; at < lines.length && (/^ *$/.test(lines[at]) || lines[at].search(/[^ ]/) >= depth); at++) own.push(lines[at].slice(depth));
    while (own.at(-1) === "") own.pop();
    if (style === "|") return own.join("\n") + "\n";
    if (own.some((line) => !line || line.startsWith(" "))) refuse("a script in one piece has no gaps");
    return own.join(" ");
  };

  at = lines.findIndex((line) => /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(line));
  if (at >= 0) refuse("a character that can't be seen");
  at = 0;
  return map(0);
}
