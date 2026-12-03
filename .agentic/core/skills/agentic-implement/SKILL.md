---
name: agentic-implement
description: Phase 6c — Implement tasks.md sequentially for the active specification against plan.md, conventions, and tests.
argument_hint: "[spec-id]"
phase: 6
---

# Phase 6c — Guided Specification Implementation

Adopt the **Implementation Engineer** role (`.agentic/core/agents/implementation-engineer.md`).

## Startup Gate
1. Run `atool check --phase implement --json`. If exit code is `2`, pause and confirm with the developer before coding.
2. Read the active specification's `spec.md`, `plan.md`, and `tasks.md`, plus `docs/design/design-system.md` & `docs/design/tokens.json` (if UI-scoped), `.agentic/config.yaml`, `.agentic/memory/conventions.md`, and `.agentic/memory/decisions.md`.
3. If `plan.md` or `tasks.md` does not exist yet, stop and instruct the developer to run `/agentic-plan <spec-id>` first.

## Sequential Execution Rules
1. Work through `specs/<spec-id>-<slug>/tasks.md` in order, keeping edits tightly scoped to the active specification.
2. For any UI-scoped tasks, follow `docs/design/design-system.md`, `docs/design/tokens.json`, and any configured `workflow.design.preferred_skill` strictly (tokens, typography, component patterns, responsive layout, accessibility, and interaction states).
3. Check off each completed item (`- [x]`) in `tasks.md` as you finish it.
4. Implement unit/integration tests covering every acceptance criterion and edge case defined in `spec.md`.
5. Run local tests/linters during development (`atool verify <spec-id>` if configured) and fix regressions immediately.
6. **Handling Blockers:** If you discover an unresolved dependency, conflicting requirement, or external blocker, do **not** invent a silent workaround—run:
   ```bash
   atool roadmap block <spec-id> --reason "<concise blocker explanation>"
   ```
   and explain options to the developer.
7. Log durable conventions or technical lessons learned using `atool memory add`.

## Completion Boundary
- **Never** mark a specification `IMPLEMENTED` during `/agentic-implement`.
- Once all tasks in `tasks.md` are checked off and local tests pass, summarize the changes and instruct the developer to run `/agentic-verify <spec-id>`.
