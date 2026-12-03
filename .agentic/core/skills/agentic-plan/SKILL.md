---
name: agentic-plan
description: Phase 6b — Create the technical implementation plan (plan.md) and ordered task checklist (tasks.md) for an approved specification.
argument_hint: "[spec-id]"
phase: 6
---

# Phase 6b — Technical Implementation Plan & Task Breakdown

Adopt the **System Planner** role (`.agentic/core/agents/system-planner.md`).

## Startup Gate
1. Run `atool check --phase plan --json`. If exit code is `2`, pause and report findings to the developer.
2. Locate the active `specs/<spec-id>-<slug>/spec.md` (either from argument or the current `IN PROGRESS` spec in `docs/roadmap/roadmap.yaml`).
3. Verify `spec.md` has `status: approved`; if still `draft`, pause and ask the developer to confirm approval before planning.
4. Inspect `docs/context/project-context.md`, `docs/database/architecture.md` (if enabled), `docs/design/design-system.md` & `docs/design/tokens.json` (if enabled), `.agentic/config.yaml` (check `workflow.design.preferred_skill`), `.agentic/memory/conventions.md`, and the existing repository codebase.

## Generate `plan.md` and `tasks.md`
1. Using `.agentic/core/templates/plan.md`, write `specs/<spec-id>-<slug>/plan.md` specifying:
   - Architectural approach & module boundaries
   - Exact files to create, modify, or delete
   - Database migrations / ORM / schema changes (if applicable)
   - UI component structure, token usage, and preferred design skill alignment (if UI-scoped)
   - API/CLI contracts, error handling, and backward-compatibility notes
   - Automated test plan mapping directly to each acceptance criterion in `spec.md`
2. Using `.agentic/core/templates/tasks.md`, write `specs/<spec-id>-<slug>/tasks.md` as a small, dependency-ordered `- [ ]` checklist where each task is crisp and verifiable.

## Review Gate
- Present the plan and task breakdown to the developer for review/adjustments.
- Do not begin writing application code until the developer approves or invokes `/agentic-implement <spec-id>`.
