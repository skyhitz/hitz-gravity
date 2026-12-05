// Markdown for agents: content negotiation on the pages that have a markdown
// version (MARKDOWN_PAGES in app/lib/site.ts, written into out/ by
// scripts/page-markdown.mjs).
//
// A request whose Accept header asks for text/markdown at least as much as
// for HTML gets the page's .md file, with Content-Type text/markdown,
// Vary: Accept, x-markdown-tokens and Content-Location. Every other request,
// which is every browser, curl's */* and a request with no Accept at all,
// gets the HTML exactly as the asset binding serves it, plus Vary: Accept and
// a Link to the markdown. If the markdown can't be read, the HTML is served.
//
// House style: no em-dashes.

import { MARKDOWN_PAGES } from "../../app/lib/site.ts";

const MARKDOWN = "text/markdown";

/** A q-value as RFC 9110 writes it: 0 to 1, at most three decimals. */
const Q_VALUE = /^(0(\.\d{0,3})?|1(\.0{0,3})?)$/;

/**
 * The weight of each media range in an Accept header, lowercased. A range
 * whose q can't be read is left out, as if it weren't there.
 */
function weights(accept: string): Map<string, number> {
  const ranges = new Map<string, number>();
  for (const part of accept.split(",")) {
    const [range, ...params] = part.split(";").map((piece) => piece.trim());
    if (!range) continue;
    let q = 1;
    for (const param of params) {
      const [key, value = ""] = param.split("=").map((piece) => piece.trim());
      if (key.toLowerCase() !== "q") continue;
      q = Q_VALUE.test(value) ? Number(value) : NaN;
    }
    if (Number.isNaN(q)) continue;
    const type = range.toLowerCase();
    ranges.set(type, Math.max(q, ranges.get(type) ?? 0));
  }
  return ranges;
}

/**
 * True when the request names text/markdown with a q above 0, and HTML (by
 * text/html, else text/*, else *\/*) is not ranked higher. Not naming markdown
 * means HTML, so browsers and *\/* keep getting the page they always got.
 */
export function prefersMarkdown(accept: string | null | undefined): boolean {
  if (!accept) return false;
  const ranges = weights(accept);
  const markdown = ranges.get(MARKDOWN) ?? 0;
  const html = ranges.get("text/html") ?? ranges.get("text/*") ?? ranges.get("*/*") ?? 0;
  return markdown > 0 && markdown >= html;
}

/** An estimate of the tokens in a markdown text: its UTF-8 bytes over four, rounded up. */
export function markdownTokens(markdown: string): number {
  return Math.ceil(new TextEncoder().encode(markdown).length / 4);
}

/** Adds Accept to a response's Vary, keeping what is there. */
function varyOnAccept(headers: Headers): void {
  const vary = headers.get("Vary");
  if (!vary) {
    headers.set("Vary", "Accept");
  } else if (!vary.split(",").some((name) => ["accept", "*"].includes(name.trim().toLowerCase()))) {
    headers.set("Vary", `${vary}, Accept`);
  }
}

/**
 * The page's .md file as the answer to `request`, or null when it can't be
 * read. The file is fetched with GET and the request's own headers, so its
 * ETag answers If-None-Match; a Range is dropped, since the token count needs
 * the whole file.
 */
async function markdownAnswer(request: Request, file: string, assets: { fetch: typeof fetch }): Promise<Response | null> {
  try {
    const headers = new Headers(request.headers);
    headers.delete("Range");
    headers.delete("If-Range");
    const asset = await assets.fetch(new Request(new URL(file, request.url), { method: "GET", headers }));
    if (asset.status === 304) {
      const notModified = new Response(null, asset);
      varyOnAccept(notModified.headers);
      notModified.headers.set("Content-Location", file);
      return notModified;
    }
    if (asset.status !== 200) return null;
    const text = await asset.text();
    const answer = new Response(request.method === "HEAD" ? null : text, asset);
    answer.headers.set("Content-Type", "text/markdown; charset=utf-8");
    varyOnAccept(answer.headers);
    answer.headers.set("x-markdown-tokens", String(markdownTokens(text)));
    answer.headers.set("Content-Location", file);
    answer.headers.delete("Content-Length");
    return answer;
  } catch {
    return null;
  }
}

/**
 * A page request, negotiated. Anything that isn't a GET or HEAD of a page
 * with markdown goes to the asset binding untouched.
 */
export async function servePage(request: Request, assets: { fetch: typeof fetch }): Promise<Response> {
  const path = new URL(request.url).pathname;
  const isRead = request.method === "GET" || request.method === "HEAD";
  if (!isRead || !Object.hasOwn(MARKDOWN_PAGES, path)) return assets.fetch(request);
  const file = MARKDOWN_PAGES[path];

  if (prefersMarkdown(request.headers.get("Accept"))) {
    const answer = await markdownAnswer(request, file, assets);
    if (answer) return answer;
  }

  const page = await assets.fetch(request);
  const html = new Response(page.body, page);
  varyOnAccept(html.headers);
  html.headers.append("Link", `<${file}>; rel="alternate"; type="${MARKDOWN}"`);
  return html;
}
