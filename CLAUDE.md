# Project notes for Claude

The repo map is `README.md`. The frontend has its own notes in `frontend/AGENTS.md`.

## Ask first

Ask Alejo first, every time, before:

- sending any transaction on mainnet (uploads, upgrades, admin calls and trades included);
- pushing a release tag (`v*`, `sovereign-vault-v*`) or starting a release workflow by hand;
- deploying outside a merge, D1 migrations included.

Alejo merging a pull request is the approval for everything that merge deploys and migrates.

## How much to check

- While you work, run the tests for what you changed, once. Run the full checks below once, at the
  end.
- Don't benchmark, or re-run tests that already pass, unless Alejo asks.
- Check as much as you need to for the contracts (they are live on mainnet), a D1 migration, the
  arbitrage bot's live path (`frontend/README.md` says what to run), or a bug that is hard to
  reproduce.
- Do what was asked. List other work worth doing at the end of your reply and leave it alone.
- Think independently when another agent or a review bot objects: check the point yourself, then
  decide. The ask-first list still holds.
- Where a skill says otherwise (a full test run before every claim, a menu of ways to finish a
  branch), this file wins.

## How a change ships

1. Work on a branch, never on main.
2. Run the checks for what changed. Only the contracts and the workflows are also checked on the
   pull request; a frontend or docs failure missed here lands on main.
   - Contracts: `cargo test --workspace`.
   - `frontend/`: `pnpm test`, `pnpm lint` and `pnpm build` there.
   - `docs/`, or markdown that docs.skyhitz.io publishes (`PAGES` in `docs/scripts/sync.mjs`):
     `npm run build` in `docs/`, which fails on broken links and anchors.
   - `WHITEPAPER.md` is on both sites: run both builds.
   - `.github/` or `tools/wrangler/`: `node --test .github/workflows.test.mjs`.
3. When the job is done, open a pull request into main, every time. Never push to main directly.
4. Merging into main deploys. skyhitz.io: when `frontend/` or `WHITEPAPER.md` changed, pending D1
   migrations first (`.github/workflows/deploy-frontend.yml`). docs.skyhitz.io: when `docs/` or a
   markdown file it publishes changed (`.github/workflows/deploy-docs.yml`). Each also when its
   workflow file changed, and both when `tools/wrangler/` did.
