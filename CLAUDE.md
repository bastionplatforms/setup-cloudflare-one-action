# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

A GitHub Action (TypeScript, `node24` runtime) that installs, configures and
connects the Cloudflare One client (formerly WARP) on Linux runners. It enrolls
the device non-interactively with an Access service token and tears the
registration down again in its post step.

## Commands

```sh
pnpm install                 # pnpm 11, see packageManager in package.json
pnpm all                     # everything CI runs, in order

pnpm lint                    # eslint (type-aware, strict + stylistic)
pnpm typecheck               # tsc --noEmit
pnpm test                    # vitest
pnpm test:coverage           # vitest with the thresholds in vitest.config.ts
pnpm test:watch
pnpm format                  # prettier --write
pnpm build                   # rollup -> dist/main/index.js, dist/post/index.js
pnpm docs:generate           # regenerate action.yml and the README tables
pnpm docs:check              # fail if either is stale
```

Run a single test file or case:

```sh
pnpm vitest run __tests__/inputs/read-inputs.test.ts
pnpm vitest run -t 'resolves the requested virtual network'
```

## Architecture

The action has two entry points, bundled separately so the post step does not
carry the installer: `src/main.ts` → `src/run.ts`, and `src/post.ts` →
`src/cleanup.ts`.

`src/` is split three ways: `inputs/` holds the input schemas and parsing,
`client/` everything that knows about Cloudflare or the runner's distribution,
`lib/` generic helpers with no domain knowledge. `run.ts`, `cleanup.ts` and
`state.ts` sit at the root, and `__tests__/` mirrors the whole thing.

**Everything derives from one schema.** `src/inputs/mdm-parameters.ts` declares
every Cloudflare MDM parameter (input name, `mdm.xml` key, type, bounds,
allowed values, secrecy), and `src/inputs/action-io.ts` declares the inputs and
outputs that control the action itself. `action.yml` and the README reference tables
are _generated_ from these by `scripts/generate-docs.ts`; `src/inputs/read-inputs.ts`
validates against the same tables, and `__tests__/schema.test.ts` fails if the
generated files drift. Never hand-edit `action.yml`.

**Two seams make the whole flow testable without a runner.** No module calls
`child_process` directly — commands go through the `CommandRunner` function
type in `src/lib/exec.ts`, and every poll goes through the `WaitClock` in
`src/lib/wait.ts`. `run()` and `cleanup()` accept both (plus `platform` and
`install`) as options, so tests script command output and advance virtual time
instead of mocking modules. Preserve this when adding code.

**Ordering matters in `run()`.** `StateKey.Configured` is saved _before_
`mdm.xml` is written, so the post step deregisters however the main step ends.
`mdm.xml` is written before the package is installed, because a fresh daemon
reads it at first start; a daemon that was already running is restarted, and
an installed but stopped one is started.

**`mode` splits the flow for custom runner images.** `install` only installs:
no credentials, no `mdm.xml`, no saved state, so the post step does nothing.
`connect` skips `apt` and fails before writing anything if `warp-cli` is
missing. `readInputs` returns `InstallInputs`, `DisconnectInputs` or
`ClientInputs` accordingly. Because `install` and `disconnect` need no
credentials, `action.yml` marks no input required; `read-inputs.ts` enforces
them for the other modes.

**`mode: disconnect` only takes the tunnel down.** It polls `status`, issuing
`disconnect` until the client reports it is down, and fails on timeout. It saves
no state: the connecting step's post step still owns `mdm.xml` and the
registration.

**Registration comes from `mdm.xml`.** The daemon registers itself from the
service token. Detect it with `warp-cli registration show` and its
`Device ID: <uuid>` line, never with `warp-cli settings`: its `Organization`
line is `(local policy)` from `mdm.xml` and appears before any registration.
If none appears within `registration-timeout`, the action runs
`registration new` and waits again.

**The daemon refuses commands while busy** ("The IPC call hit a timeout"), so
every `warp-cli` call that matters runs inside a poll: `connect` is issued
whenever `status` reports disconnected, a virtual network is re-listed until
`Currently selected:` shows it, and cleanup re-issues `registration delete`
until `registration show` reports no device.

**`warp-cli settings` format** is `(source)<TAB>Label: value`, with indented
continuation lines; `parseSettings` reads it. The action reports
`WARP tunnel protocol` and `Post-quantum support for MASQUE` as outputs.

**Virtual networks resolve at run time,** against `warp-cli vnet`, so an
unknown name fails at once. The networks the device can see go only to the
debug log, because job logs may be public.

**Cleanup never fails the job.** `src/cleanup.ts` downgrades every failure to
`core.warning`. It disconnects, removes `mdm.xml` so the daemon cannot
register again, then deletes the registration and repeats the delete until one
succeeds and `registration show` reports no device (it cannot tell a missing
registration from a busy daemon). It skips `warp-cli` only when the binary is
missing, not when a call fails.

## Conventions

- Inputs are kebab-case; the `mdm.xml` key is, by convention, the same name
  with underscores. `MdmParameter.key` stays explicit so it can diverge.
- Commits and PR titles use Conventional Commits (`feat:`, `fix:`, `docs:`,
  `ci:`, `build:`, `chore:`, ...).
- American English in code, comments and docs.
- MDM parameter defaults (`onboarding: false`) are applied in code and
  deliberately not emitted into `action.yml`. The runner fills in `action.yml`
  defaults, which would make a defaulted input indistinguishable from a
  supplied one and break the `additional-mdm-config` collision rule.
- `dist/` is committed and CI fails if it does not match a fresh build. Run
  `pnpm build` after any `src/` change.
- Secrets never reach a command line, a log, or a world-readable file. `mdm.xml`
  is staged in a private temp file and installed `0600 root:root`; `warp-cli
settings` is always run with `silent: true` because it prints the full config.
- A MDM parameter earns a dedicated input only if Cloudflare documents it for
  Linux _and_ it can change a CI job's outcome. GUI-facing settings, the
  emergency-signal family, `hardware_backed_registration` and `switch_locked`
  are deliberately absent; `additional-mdm-config` reaches all of them.
- `src/lib/plist.ts` is hand-rolled on purpose: the `plist` package only emits
  complete plist documents, while Cloudflare's Linux `mdm.xml` is a bare
  `<dict>`. The package is a devDependency used as a round-trip oracle in
  `__tests__/lib/plist.test.ts`.

## Verifying behavior against the real client

Unit tests cover parsing and orchestration. The `smoke` job in
`.github/workflows/ci.yml` installs on each runner image with bogus credentials
and expects registration to fail. `.github/workflows/integration.yml` connects
to a real organization and needs secrets. Test fixtures must not contain real
organization data: no real virtual network names, IDs or settings output.
