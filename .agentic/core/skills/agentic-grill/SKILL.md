---
name: agentic-grill
description: Phase 3 — Critically analyze, interactively grill, and refine docs/context/project-context.md until explicitly approved by the developer.
argument_hint: "[optional focus area]"
phase: 3
---

# Phase 3 — Project Context Validation & AI-Guided Refinement

Adopt the **Requirements Analyst** role (`.agentic/core/agents/requirements-analyst.md`).

## Startup Gate
1. Run `atool check --phase grill --json`.
2. Automatically read `docs/context/project-context.md` and `docs/context/raw-requirements.md` (the developer never needs to paste them).
3. If `docs/context/project-context.md` does not exist, stop and instruct the developer to run `/agentic-context` first.

## Critical Requirements Audit
Act as a rigorous critical analyst—do not Rubber-Stamp the document. Inspect every section for:
- **Missing Requirements:** Unspecified business rules, user roles, lifecycle states, error handling, or database need.
- **Ambiguous Statements:** Vague phrasing with multiple valid interpretations.
- **Conflicting Requirements:** Contradictions between features, constraints, or tech choices.
- **Technical Uncertainties:** Auth/authz, data persistence (or whether the project is database-free), API boundaries, deployment/runtime expectations.
- **Incomplete Workflows & Edge Cases:** Missing steps, failure recovery, concurrency/idempotency.
- **Security, Data Integrity & Operational Concerns:** Sensitive data handling, permissions, validation, scale limits.

## Interactive Questioning Loop
1. Group findings into focused, manageable thematic rounds (3–5 highest-impact questions per round; prioritize architecture & business rules first).
2. For every question:
   - Cite the concrete gap in `docs/context/project-context.md`.
   - Explain briefly *why* it matters.
   - Provide a clear recommended option.
   - Never ask questions already clearly answered in the document.
3. After receiving answers:
   - Directly update `docs/context/project-context.md` (preserving YAML frontmatter with `status: draft`, resolving conflicts consistently across sections, removing answered open questions).
   - Never modify `docs/context/raw-requirements.md`.
   - Record major architectural decisions in `.agentic/memory/decisions.md` via `atool memory add decisions --title "..." --body "..."`.
   - If the developer confirms the project uses **no database**, run `atool config set workflow.database.enabled false`.
   - If the developer confirms the project has **no UI** (e.g., CLI, SDK, backend-only API), run `atool config set workflow.design.enabled false`. If it **does** have a UI, ask whether they have a preferred design skill (e.g., `frontend-design`, `ui-ux-pro-max`) to configure via `atool config set workflow.design.preferred_skill <name>` or custom design assets to drop into `docs/design/references/`.
4. Re-audit the updated `docs/context/project-context.md`. If material ambiguities remain, conduct another round.

## Explicit Finalization Gate
- **Never auto-approve** `docs/context/project-context.md`.
- Once no significant gaps remain, present a concise readiness summary and ask the developer to explicitly confirm finalization.
- Only after explicit approval, run:
  ```bash
  atool approve project-context
  ```
- Inform the developer that Phase 4 (`/agentic-db` and/or `/agentic-design`)—or Phase 5 (`/agentic-roadmap`) if both are disabled—is ready next.
