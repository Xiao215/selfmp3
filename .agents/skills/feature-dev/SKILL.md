---
name: feature-dev
description: >-
  End-to-end checklist for adding or changing a feature in self.mp3 across
  shared schemas, server, doorman, replica, universal app, tests, and docs.
  Use when implementing a new feature, adding an API field or endpoint, adding
  a smart-playlist rule, adding a database migration, or wiring a platform port.
---

# Feature Development in self.mp3

Follow this order so compile errors and parity tests guide every layer instead
of leaving hidden drift across platforms.

## 1. Read the context first

- Read the relevant feature note in `docs/features/` (if one exists) and
  `docs/ARCHITECTURE.md` ("Foundations" and "If you extend it").
- Check `docs/CODE_TODO.md` ("Looked at and kept on purpose") if touching an
  existing area that looks unusual.
- Decide which platforms carry the feature (phone, web, desktop, extension) and
  how it behaves when the server is unreachable (bucket-only mode).

## 2. Start at the contract (`packages/shared` / `packages/desktop-bridge`)

- **API field or endpoint:** Add or update the zod schema in
  `packages/shared/src/schemas/`. Keep `@selfmp3/shared/wire` free of zod.
- **Smart-playlist rule:** Add the variant to `SmartRuleSchema` and handle it in
  `packages/shared/src/smartRules.ts` (switches end in `assertNever`).
- **Desktop IPC channel:** Add the channel name and zod schemas in
  `packages/desktop-bridge`, then implement the handler in
  `apps/desktop/src/main/ipc.ts` and expose it in `apps/desktop/src/preload/`.
- Run `npm run build:packages` so downstream workspaces see the updated types.

## 3. Server, doorman, and replica parity

- **Database change:** Append a new entry to `MIGRATIONS` in
  `apps/server/src/db/migrate.ts` (never edit or renumber existing ones).
- **Server layers:** Put SQL in `apps/server/src/repositories/`, logic in
  `services/`, thin validation in `routes/`, and wire in `container.ts`.
- **Env vars:** Validate in `apps/server/src/config.ts` and document in
  `.env.example` and `docs/INSTALL.md`.
- **Bucket / replica parity:** If the endpoint or field is answered in cloud
  mode, update `packages/replica` (`routes.ts`, `library.ts`, `kept.ts`) and
  verify parity with `packages/client/src/api/contract.test.ts` and
  `apps/server/src/services/cloudIngest.test.ts`.
- **Doorman:** If `apps/doorman` changes, note in your summary that it requires
  manual `npx wrangler deploy` from `apps/doorman`.

## 4. Universal app (`apps/app`)

- **Logic in a pure model:** Put state/derivation in
  `apps/app/src/features/<name>/*.model.ts` (React + `packages/*` only) and test
  it with Vitest (`*.model.test.ts`).
- **Platform differences behind a port:** Add `name.ts` and `name.web.ts` in
  `apps/app/src/ports/`. Never check `Platform.OS` in screens or features.
- **Shared primitives & tokens:** Use components in `apps/app/src/ui/components/`
  and tokens from `packages/client/src/theme/tokens.ts`. Keep one layout tree
  using the 820-pt breakpoint and input ports (`finePointer`, keyboard).
- **Component tests:** Cover new UI behaviour in `*.test.tsx` (Jest via
  `npm run test:app`).

## 5. Update docs & keep comments valid

- Update `docs/features/<name>.md` (or add one with a `**Where:**` line and link
  it in `docs/README.md`).
- If a shipped item was in `docs/FEATURE_TODO.md`, remove it from there.
- Keep comments referencing real file paths, `#members`, and mock boards (checked
  by `npm run check:comments`).

## 6. Verify

Run the full check suite (never only a subset):

```bash
npm run check
```

If UI flows, desktop, extension, or ytclient changed, also run the relevant E2E
suite (`verify:flows`, `verify:desktop`, `verify:extension`, `verify:ytclient`).
