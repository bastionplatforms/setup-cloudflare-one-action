---
id: comments
name: Comment rules
paths:
  - 'src/**'
  - 'scripts/**'
  - '__tests__/**'
  - '.github/**'
---

Flag an added or changed code comment or docstring that:

- Narrates history or a change ("previously", "no longer", "now uses",
  "fixed", "switched to", "instead of the old ..."). A comment must read as
  true if the code had always been written that way; history belongs in the
  commit message.
- Refers to a PR number, a date, or the conversation that produced it ("as
  discussed", "per the review").
- Restates what the code plainly does, or runs longer than the code it
  describes without explaining something non-obvious.
- Uses British spelling. The project uses American English.

Do not flag URLs to external references.
