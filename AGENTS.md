# self.mp3 — Coding Rules for Agents

A private music library where the storage bucket is the source of truth, a server (`apps/server`) imports/analyses/publishes, a Cloudflare Worker (`apps/doorman`) handles auth/bucket grants/rooms/shares, and one universal Expo app (`apps/app`) runs on iOS, Android, web (GitHub Pages), and inside the Electron shell (`apps/desktop`).

Read before major edits:
- `docs/ARCHITECTURE.md` — layout, decisions, Foundations 1–8, Stack
- `docs/DEVELOPMENT.md` — scripts, habits, CI workflows
- `docs/CODE_TODO.md` — *Looked at and kept on purpose* (never re-report or "fix" those items)
- `docs/features/<name>.md` — the feature's current spec and **Where** line

## Monorepo Boundaries

- `packages/shared` — API contract (zod schemas) + pure shared rules (`queue.ts`, `smartRules.ts`, `range.ts`, sync). Keep `@selfmp3/shared/wire` free of zod (service worker size).
- `packages/replica` — device copy of the bucket library, outbox, local API routes. No DOM globals.
- `packages/client` — API client, React Query hooks, download queue, auto-mix, OKLCH theme tokens (`src/theme/tokens.ts`), port interfaces. No DOM globals.
- `packages/desktop-bridge` — zod schemas + `DesktopBridge` interface between Electron preload and web export. No DOM globals.
- `packages/ytclient` — client-side YouTube lookup/download (sandbox frame + phone webview).
- `apps/server`, `apps/app`, `apps/doorman`, `apps/desktop`, `apps/extension`.

## Architecture & Coding Rules

1. **Contracts are shared code.** Start any API or IPC change in `packages/shared` or `packages/desktop-bridge` zod schemas, then follow the compile errors across every caller. Derive types from schemas (`z.infer`); avoid `any`, unsafe `as`-casts, and `!`.
2. **Strict server layers:** `routes → services → repositories → db`.
   - No SQL outside `apps/server/src/repositories/` (except eval scripts noted in `docs/CODE_TODO.md`).
   - Construct and wire dependencies explicitly in `apps/server/src/container.ts`; no singletons/globals.
   - SQLite migrations in `apps/server/src/db/migrate.ts` are **append-only** — never edit, delete, or renumber an existing entry.
3. **Server and replica parity.** Changes to API responses or live-playlist rules (`packages/shared/src/smartRules.ts`) must keep `apps/server` and `packages/replica` answering identically (enforced by `packages/client/src/api/contract.test.ts` and `apps/server/src/services/cloudIngest.test.ts`).
4. **Universal app (`apps/app`) Foundations:**
   - **Platform ports:** Put platform differences behind named twins in `apps/app/src/ports/` (`name.ts` / `name.web.ts`). Never branch on `Platform.OS` in `features/` or screens (ESLint-enforced).
   - **Pure feature models:** Put screen state and logic in `apps/app/src/features/<name>/*.model.ts`. Model files may import only React and `packages/*` (no `react-native`, `expo-*`, ports, or components; ESLint-enforced) so Vitest runs them without a simulator.
   - **One primitive per job:** Use shared UI primitives in `apps/app/src/ui/components/` and tokens from `packages/client/src/theme/tokens.ts`. Never use raw `Pressable`, `TextInput`, or `ActivityIndicator` in `features/` or `shell/` (ESLint-enforced).
   - **Layout by width, interaction by input:** Write one component tree responsive to the 820-pt breakpoint; gate hover/shortcuts/touch on `finePointer` and input ports, not device checks.
5. **Unreleased project — no compat shims.** Never keep or add backward-compat aliases, re-exports of old names, or fallbacks for old clients. Update every caller and migrate stored data instead.
6. **Docs stay in sync.** Update `docs/features/<name>.md` (keep a `**Where:**` line) and `docs/ARCHITECTURE.md` / `docs/INSTALL.md` / `.env.example` when behaviour, packages, or env vars change. Docs treat the Pi/Docker host as the server and the Mac as a development machine and client.

## Testing & Verification

- **Layers:** Vitest (`npm test`) runs `*.test.ts` across packages, server, doorman, desktop/extension pure modules, and app `*.model.ts`. Jest (`npm run test:app`) runs `apps/app` component tests (`*.test.tsx`). Playwright covers web flows (`verify:flows`), desktop (`verify:desktop`), extension (`verify:extension`), and ytclient (`verify:ytclient`); Maestro covers phone flows (`apps/app/.maestro/`).
- **Mandatory gate before committing:** Run the full `npm run check`.
  - Root `npm run typecheck` and `npm run lint` exclude `apps/app`; only `npm run check:app` (included in `npm run check`) checks the app.
  - `npm run check:exports` enforces the import graph across platform twins; `npm run check:comments` validates every file path, `#member`, and mock board cited in comments.
  - If a stale `tsconfig.tsbuildinfo` causes phantom errors, run `npm run typecheck:clean`.
- **Deployment reminder:** Pushing to `main` updates Docker, Pages, and mobile releases automatically, but `apps/doorman` must be deployed manually (`npx wrangler deploy` from `apps/doorman`).

## Project Skills

- All 17 cleanup/refactor skills in `.claude/skills/` (`cleanup` and `cleanup-*`) are registered via `.agents/skills.json` — use them for refactors, dead-code sweeps, doc sync, or code audits.
- Use the `feature-dev` skill (`.agents/skills/feature-dev/SKILL.md`) for multi-layer feature changes across schemas, server/replica, app, and docs.
