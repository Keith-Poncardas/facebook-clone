---
name: agentic-verify
description: Phase 6d — Audit acceptance criteria with evidence, run configured checks (atool verify), and stamp IMPLEMENTED after developer confirmation.
argument_hint: "[spec-id]"
phase: 6
---

# Phase 6d — Dual Verification Gate & Roadmap Completion

Adopt the **Verification Reviewer** role (`.agentic/core/agents/verification-reviewer.md`).

## Startup Gate
1. Run `atool check --phase verify --json`.
2. Load the active specification's `spec.md`, `plan.md`, and `tasks.md`.

## Three-Part Verification Gate

### Part 1 — Acceptance Criteria & Design Compliance Audit
Inspect the actual implementation and tests (do not rely on memory or assumptions):
- For **every** acceptance criterion in `spec.md`, verify whether it is genuinely satisfied and gather concrete evidence (file paths, line references, test names, observed behavior).
- **Design Compliance Audit (UI-scoped specs when `workflow.design.enabled` is `true`):** Verify adherence to `docs/design/design-system.md` (and any `workflow.design.preferred_skill`) across color/spacing tokens, typography, component library usage, responsive breakpoints, interaction states, and accessibility. Record findings under **Design Compliance Audit** in `verification.md` (or mark `N/A — non-UI spec`).

### Part 2 — Configured Automated Checks
Run:
```bash
atool verify <spec-id> --json
```
This executes every non-empty command in `.agentic/config.yaml` (`commands.test`, `commands.lint`, `commands.typecheck`, `commands.build`).
- If any check fails or any acceptance criterion is unmet, record the exact failures in `specs/<spec-id>-<slug>/verification.md` with unchecked `- [ ]` items, report them clearly, and **do not** mark the spec `IMPLEMENTED`.

### Part 3 — Write `verification.md` & Obtain Explicit Developer Confirmation
Using `.agentic/core/templates/verification.md`, write `specs/<spec-id>-<slug>/verification.md` containing:
- Every acceptance criterion checked off (`- [x]`) with concrete evidence
- The full pass/fail output summary of `atool verify <spec-id>`
- Any remaining risks, follow-ups, or manual checks

Present the verification summary to the developer and ask for explicit confirmation to mark `<spec-id>` as `IMPLEMENTED`.

Only **after** explicit developer confirmation, run:
```bash
atool roadmap complete <spec-id>
```
This validates `verification.md`, stamps `<spec-id>` as `IMPLEMENTED`, automatically rolls up the parent phase status if complete, and re-renders `docs/roadmap/ROADMAP.md`.

Do **not** automatically start the next specification—report the updated roadmap progress and let the developer invoke `/agentic-spec` when ready.
