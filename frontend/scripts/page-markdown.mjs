// Write each content page's markdown version into the static export.
//
// Why this script exists:
//   An agent that asks for a page with `Accept: text/markdown` gets a
//   markdown file instead of the HTML (functions/_lib/markdown.ts, which
//   reads the page-to-file table in app/lib/site.ts). Those files are not
//   pages Next.js builds, so they are written here, from
//   app/lib/page-markdown.ts and the repository's WHITEPAPER.md.
//
// Run automatically as part of `pnpm build` (chained after `next build`),
// with type stripping, since it imports TypeScript:
//   node --experimental-strip-types --no-warnings scripts/page-markdown.mjs

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { pageMarkdown } from "../app/lib/page-markdown.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "out");

if (!existsSync(out)) {
  console.error("[page-markdown] no out/ to write into: run next build first");
  process.exit(1);
}

const files = pageMarkdown(readFileSync(join(root, "..", "WHITEPAPER.md"), "utf8"));
for (const [path, text] of Object.entries(files)) {
  writeFileSync(join(out, path), text);
  console.log(`[page-markdown] ${path} (${Buffer.byteLength(text)} bytes)`);
}
console.log(`[page-markdown] wrote ${Object.keys(files).length} files into out/`);
