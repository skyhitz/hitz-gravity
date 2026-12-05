// Content negotiation for the pages that have a markdown version
// (functions/_lib/markdown.ts): an agent that asks for text/markdown gets the
// page's .md file, and a browser, curl or anything else gets the HTML exactly
// as before. The asset binding is faked: files by path, an ETag per file, a
// 304 on a matching If-None-Match, and headers that can't be changed, like the
// real binding's.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { INDEXED_PAGES, MARKDOWN_PAGES } from "../app/lib/site.ts";
import { markdownTokens, prefersMarkdown, servePage } from "../functions/_lib/markdown.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

/** `run_worker_first` from wrangler.toml's [assets] block: a TOML array of strings, comments allowed. */
function runWorkerFirst() {
  const toml = readFileSync(join(root, "wrangler.toml"), "utf8");
  const assets = toml.slice(toml.indexOf("\n[assets]"));
  const m = /^run_worker_first\s*=\s*(\[[\s\S]*?\])/m.exec(assets);
  assert.ok(m, "wrangler.toml [assets] sets run_worker_first");
  return JSON.parse(m[1].replace(/#.*$/gm, "").replace(/,\s*\]$/, "]"));
}

test("run_worker_first is the API, the MCP server and exactly the pages with markdown", () => {
  assert.deepEqual(runWorkerFirst().sort(), ["/api/*", "/mcp", ...Object.keys(MARKDOWN_PAGES)].sort());
});

test("every indexed page has markdown", () => {
  for (const page of INDEXED_PAGES) assert.ok(Object.hasOwn(MARKDOWN_PAGES, page), page);
});

const CHROME =
  "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,image/apng,*/*;q=0.8,application/signed-exchange;v=b3;q=0.7";
const FIREFOX = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";
const SAFARI = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";

test("prefersMarkdown: an agent that asks for markdown gets it", () => {
  for (const accept of [
    "text/markdown",
    "text/markdown, text/html",
    "text/markdown, text/html;q=0.9",
    "text/markdown;q=0.5, */*;q=0.1",
    "TEXT/Markdown; charset=UTF-8",
  ]) {
    assert.equal(prefersMarkdown(accept), true, accept);
  }
});

test("prefersMarkdown: browsers, curl and everything else get HTML", () => {
  for (const accept of [
    null,
    undefined,
    "",
    "*/*",
    "text/*",
    "text/plain",
    "text/markdown;q=0",
    "text/html, text/markdown;q=0.9",
    "text/markdown;q=0.5, */*",
    "text/markdown;q=abc",
    CHROME,
    FIREFOX,
    SAFARI,
  ]) {
    assert.equal(prefersMarkdown(accept), false, String(accept));
  }
});

test("markdownTokens counts UTF-8 bytes over four, rounded up", () => {
  assert.equal(markdownTokens(""), 0);
  assert.equal(markdownTokens("abcd"), 1);
  assert.equal(markdownTokens("abcde"), 2);
  assert.equal(markdownTokens("√√"), 2); // 6 bytes
});

const FILES = {
  "/": "<!doctype html><title>Home</title>",
  "/trade/": "<!doctype html><title>Trade</title>",
  "/monitor/": "<!doctype html><title>Monitor</title>",
  "/whitepaper/": "<!doctype html><title>Whitepaper</title>",
  "/vault/": "<!doctype html><title>Vault</title>",
  "/index.md": '---\ntitle: "Home"\n---\n\n# Home\n',
  "/monitor.md": '---\ntitle: "Monitor"\n---\n\n# Monitor\n',
  "/whitepaper.md": '---\ntitle: "Whitepaper"\n---\n\n# HITZ Protocol, L = √S\n',
};
const etag = (path) => `"${path}"`;

/** Headers that throw when changed, as a response from the real asset binding's do. */
class ImmutableHeaders extends Headers {
  #locked = false;
  lock() {
    this.#locked = true;
    return this;
  }
  #check() {
    if (this.#locked) throw new TypeError("Can't modify immutable headers.");
  }
  set(name, value) {
    this.#check();
    super.set(name, value);
  }
  append(name, value) {
    this.#check();
    super.append(name, value);
  }
  delete(name) {
    this.#check();
    super.delete(name);
  }
}

function immutable(response) {
  Object.defineProperty(response, "headers", { value: new ImmutableHeaders(response.headers).lock() });
  return response;
}

/** A fake env.ASSETS: serves FILES, answers If-None-Match, records every call. */
function fakeAssets({ files = FILES, vary, throwOn = () => false } = {}) {
  const calls = [];
  return {
    calls,
    async fetch(input) {
      const request = input instanceof Request ? input : new Request(input);
      const path = new URL(request.url).pathname;
      calls.push({ method: request.method, path, search: new URL(request.url).search, headers: new Headers(request.headers) });
      if (throwOn(path)) throw new Error("the binding failed");
      if (!(path in files)) return immutable(new Response("Not found", { status: 404, headers: { "Content-Type": "text/html" } }));
      const headers = {
        "Content-Type": path.endsWith(".md") ? "text/markdown; charset=utf-8" : "text/html; charset=utf-8",
        "Content-Length": String(Buffer.byteLength(files[path])),
        ETag: etag(path),
        "X-Served-From": path,
        ...(vary ? { Vary: vary } : {}),
      };
      if (request.headers.get("If-None-Match") === etag(path)) {
        return immutable(new Response(null, { status: 304, headers: { ETag: etag(path), ...(vary ? { Vary: vary } : {}) } }));
      }
      return immutable(new Response(request.method === "HEAD" ? null : files[path], { headers }));
    },
  };
}

const page = (path, { accept, method = "GET", headers = {} } = {}) =>
  new Request(`https://skyhitz.io${path}`, { method, headers: { ...(accept ? { Accept: accept } : {}), ...headers } });

test("a browser gets the HTML with its own headers, Vary: Accept and a Link to the markdown", async () => {
  const assets = fakeAssets();
  const res = await servePage(page("/whitepaper/", { accept: CHROME }), assets);
  assert.equal(res.status, 200);
  assert.equal(await res.text(), FILES["/whitepaper/"]);
  assert.equal(res.headers.get("Content-Type"), "text/html; charset=utf-8");
  assert.equal(res.headers.get("ETag"), etag("/whitepaper/"));
  assert.equal(res.headers.get("X-Served-From"), "/whitepaper/");
  assert.equal(res.headers.get("Vary"), "Accept");
  assert.equal(res.headers.get("Link"), '</whitepaper.md>; rel="alternate"; type="text/markdown"');
  assert.deepEqual(
    assets.calls.map((call) => call.path),
    ["/whitepaper/"],
    "a browser costs one asset fetch",
  );
});

test("an agent gets the markdown with type, Vary, tokens and Content-Location, and the .md file's headers", async () => {
  const assets = fakeAssets();
  const res = await servePage(page("/whitepaper/", { accept: "text/markdown, text/html;q=0.9" }), assets);
  const body = FILES["/whitepaper.md"];
  assert.equal(res.status, 200);
  assert.equal(await res.text(), body);
  assert.equal(res.headers.get("Content-Type"), "text/markdown; charset=utf-8");
  assert.equal(res.headers.get("Vary"), "Accept");
  assert.equal(res.headers.get("x-markdown-tokens"), String(markdownTokens(body)));
  assert.equal(res.headers.get("Content-Location"), "/whitepaper.md");
  assert.equal(res.headers.get("ETag"), etag("/whitepaper.md"));
  assert.equal(res.headers.get("X-Served-From"), "/whitepaper.md");
  assert.equal(res.headers.get("Content-Length"), null);
  assert.deepEqual(
    assets.calls.map((call) => [call.method, call.path]),
    [["GET", "/whitepaper.md"]],
  );
});

test("/trade/ answers with the home page's markdown", async () => {
  const res = await servePage(page("/trade/", { accept: "text/markdown" }), fakeAssets());
  assert.equal(await res.text(), FILES["/index.md"]);
  assert.equal(res.headers.get("Content-Location"), "/index.md");
});

test("HEAD gets the markdown's headers and no body", async () => {
  const assets = fakeAssets();
  const res = await servePage(page("/whitepaper/", { accept: "text/markdown", method: "HEAD" }), assets);
  assert.equal(res.status, 200);
  assert.equal(await res.text(), "");
  assert.equal(res.headers.get("Content-Type"), "text/markdown; charset=utf-8");
  assert.equal(res.headers.get("x-markdown-tokens"), String(markdownTokens(FILES["/whitepaper.md"])));
  assert.equal(res.headers.get("Vary"), "Accept");
  assert.deepEqual(
    assets.calls.map((call) => call.method),
    ["GET"],
    "the file is read with GET, to count its tokens",
  );
});

test("conditional requests: the HTML's ETag gets the HTML's 304, the markdown's ETag gets the markdown's 304 with Vary", async () => {
  const browser = await servePage(page("/whitepaper/", { accept: CHROME, headers: { "If-None-Match": etag("/whitepaper/") } }), fakeAssets());
  assert.equal(browser.status, 304);
  assert.equal(browser.headers.get("Vary"), "Accept");

  const agent = await servePage(page("/whitepaper/", { accept: "text/markdown", headers: { "If-None-Match": etag("/whitepaper.md") } }), fakeAssets());
  assert.equal(agent.status, 304);
  assert.equal(await agent.text(), "");
  assert.equal(agent.headers.get("ETag"), etag("/whitepaper.md"));
  assert.equal(agent.headers.get("Vary"), "Accept");
  assert.equal(agent.headers.get("Content-Location"), "/whitepaper.md");

  // The HTML's validator doesn't match the markdown: the agent gets the file.
  const crossed = await servePage(page("/whitepaper/", { accept: "text/markdown", headers: { "If-None-Match": etag("/whitepaper/") } }), fakeAssets());
  assert.equal(crossed.status, 200);
  assert.equal(await crossed.text(), FILES["/whitepaper.md"]);
});

test("a missing markdown file, or a binding that throws on it, falls back to the HTML page", async () => {
  const withoutMonitor = Object.fromEntries(Object.entries(FILES).filter(([path]) => path !== "/monitor.md"));
  const missing = await servePage(page("/monitor/", { accept: "text/markdown" }), fakeAssets({ files: withoutMonitor }));
  assert.equal(missing.status, 200);
  assert.equal(await missing.text(), FILES["/monitor/"]);
  assert.equal(missing.headers.get("Content-Type"), "text/html; charset=utf-8");
  assert.equal(missing.headers.get("Vary"), "Accept");

  const throwing = await servePage(page("/monitor/", { accept: "text/markdown" }), fakeAssets({ throwOn: (path) => path.endsWith(".md") }));
  assert.equal(throwing.status, 200);
  assert.equal(await throwing.text(), FILES["/monitor/"]);
});

test("a query string negotiates like the bare path", async () => {
  const assets = fakeAssets();
  const agent = await servePage(page("/whitepaper/?ref=x", { accept: "text/markdown" }), assets);
  assert.equal(await agent.text(), FILES["/whitepaper.md"]);
  assert.deepEqual(
    assets.calls.map((call) => [call.path, call.search]),
    [["/whitepaper.md", ""]],
  );

  const browser = await servePage(page("/whitepaper/?ref=x", { accept: FIREFOX }), fakeAssets());
  assert.equal(await browser.text(), FILES["/whitepaper/"]);
  assert.equal(browser.headers.get("Link"), '</whitepaper.md>; rel="alternate"; type="text/markdown"');
});

test("a page without markdown, or a POST, passes through untouched", async () => {
  const vault = await servePage(page("/vault/", { accept: "text/markdown" }), fakeAssets());
  assert.equal(await vault.text(), FILES["/vault/"]);
  assert.equal(vault.headers.get("Vary"), null);
  assert.equal(vault.headers.get("Link"), null);

  const missing = await servePage(page("/no-such-page/", { accept: "text/markdown" }), fakeAssets());
  assert.equal(missing.status, 404);
  assert.equal(missing.headers.get("Vary"), null);

  const assets = fakeAssets();
  const post = await servePage(page("/whitepaper/", { accept: "text/markdown", method: "POST" }), assets);
  assert.equal(post.headers.get("Vary"), null);
  assert.equal(post.headers.get("Content-Location"), null);
  assert.deepEqual(
    assets.calls.map((call) => [call.method, call.path]),
    [["POST", "/whitepaper/"]],
  );
});

test("an existing Vary is extended, not replaced", async () => {
  const browser = await servePage(page("/whitepaper/", { accept: SAFARI }), fakeAssets({ vary: "Accept-Encoding" }));
  assert.equal(browser.headers.get("Vary"), "Accept-Encoding, Accept");
  const agent = await servePage(page("/whitepaper/", { accept: "text/markdown" }), fakeAssets({ vary: "Accept-Encoding" }));
  assert.equal(agent.headers.get("Vary"), "Accept-Encoding, Accept");
});
