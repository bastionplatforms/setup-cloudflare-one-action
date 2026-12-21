---
id: conventional-title
name: Conventional Commits title
mode: error
---

The pull request is squash-merged, so its title becomes the commit message
that release-please reads to choose the next version and write the changelog.

Pass if the title follows Conventional Commits: a lowercase type from `feat`,
`fix`, `docs`, `ci`, `build`, `chore`, `refactor`, `perf`, `test`, `style` or
`revert`, an optional scope in parentheses, an optional `!` for a breaking
change, then `: ` and a summary that starts lowercase, uses the imperative
mood and has no trailing period. For example `feat: add a mode input` or
`fix(cleanup)!: keep mdm.xml until the registration is gone`.

Fail otherwise, and suggest a corrected title. A `feat` or `fix` that changes
the action's inputs, outputs or behavior incompatibly must carry `!`.
