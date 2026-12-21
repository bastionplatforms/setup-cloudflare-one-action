# Contributing

## Setup

```sh
corepack enable   # or install pnpm 11 another way
pnpm install
pnpm all          # format, lint, typecheck, test, docs check, build
```

Use the Node version in [`.node-version`](.node-version); it matches the
`node24` runtime the action runs on.

## Layout

| Path                           | Contents                                                               |
| ------------------------------ | ---------------------------------------------------------------------- |
| `src/main.ts`, `src/post.ts`   | Entry points, bundled into `dist/`.                                    |
| `src/run.ts`, `src/cleanup.ts` | The main step and the post step.                                       |
| `src/inputs/`                  | Input schemas and parsing. `mdm-parameters.ts` is the source of truth. |
| `src/client/`                  | Installation, `mdm.xml`, and the `warp-cli` wrapper.                   |
| `src/lib/`                     | Generic helpers with no Cloudflare knowledge.                          |
| `scripts/generate-docs.ts`     | Generates `action.yml` and the README tables.                          |

`__tests__/` mirrors `src/`.

Two rules keep the code testable and durable:

- Commands go through the `CommandRunner` in `src/lib/exec.ts`, and waits
  through the `WaitClock` in `src/lib/wait.ts`, so tests need no runner,
  network or real clock.
- Don't hard-code lists that Cloudflare or a distribution controls, such as
  supported releases. Let the upstream tool report the error.

## Adding an MDM parameter

Add it to `MDM_PARAMETERS` in `src/inputs/mdm-parameters.ts`, run
`pnpm docs:generate`, and commit the regenerated `action.yml` and README. Add a
parameter only if it applies to Linux and can change a CI job's outcome; the
rest are reachable through `additional-mdm-config`.

## `dist/` is committed

The runner executes the bundle, so run `pnpm build` and commit `dist/` whenever
`src/` changes. CI fails if it is stale. Of Dependabot's pull requests, only the
`bundle` group changes `dist/`: check it out, run `pnpm build`, and push.

## Tests

`pnpm test` runs the suite and `pnpm test:coverage` enforces coverage. Script
command output with `__tests__/helpers/fake-runner.ts`, and poll on virtual
time with `__tests__/helpers/clock.ts`.

## Commits

Use [Conventional Commits](https://www.conventionalcommits.org/en/v1.0.0/):
`feat:`, `fix:`, `docs:`, `refactor:`, `test:`, `ci:`, `build:` or `chore:`,
with `!` for a breaking change. Pull request titles follow the same format,
since squash merges use them as the commit message.

## Releasing

Releases are cut by [release-please](https://github.com/googleapis/release-please),
which keeps a release pull request open on `main` with the next version and its
`CHANGELOG.md` entry, both derived from the commits.

1. Approve the release pull request's workflow runs. It is opened with
   `GITHUB_TOKEN`, so GitHub holds its checks for
   [approval](https://docs.github.com/en/actions/how-tos/write-workflows/choose-when-workflows-run/trigger-a-workflow#triggering-a-workflow-from-a-workflow).
2. Run the **Integration** workflow, which connects to a real organization.
3. Merge the release pull request. That tags `vX.Y.Z`, publishes the release
   and moves `vX` to it, unless a newer `vX.*` release already exists.

If a release is published but `vX` did not move, run the **Release** workflow
by hand with the release's tag.

Do not edit `CHANGELOG.md` or the `version` in `package.json` by hand.
