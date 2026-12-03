---
name: artifact-hygiene
description: Rules for YAML frontmatter integrity, roadmap source of truth, and immutable raw requirements.
always_apply: true
---

# Artifact Hygiene & Traceability Rules

1. **Preserve YAML Frontmatter.** Every core Markdown artifact (`docs/context/project-context.md`, `docs/database/erd.md`, `docs/database/architecture.md`, `docs/design/design-system.md`, `specs/*/spec.md`) carries YAML frontmatter (`artifact`, `status`, `version`, `updated_at`, `upstream_hashes`). Never strip or corrupt frontmatter when editing bodies.
2. **Keep Raw Requirements & Custom Design References Immutable.** Append timestamped snapshots to `docs/context/raw-requirements.md` and preserve developer-supplied assets in `docs/design/references/`; never delete or overwrite them.
3. **Roadmap Single Source of Truth.** Mutate roadmap state through `docs/roadmap/roadmap.yaml` and `atool roadmap` subcommands (`validate`, `render`, `start`, `block`, `supersede`, `complete`). Never hand-edit statuses directly in `docs/roadmap/ROADMAP.md`.
4. **Preserve History on Requirement Changes.** When requirements invalidate a planned or in-progress specification, mark it `SUPERSEDED` via `atool roadmap supersede <old> --by <new>` instead of deleting it.
5. **Customize in `.agentic/custom/`.** To customize built-in skills, rules, agents, or prompts, place overrides in `.agentic/custom/` and run `atool sync` rather than editing `.agentic/core/`.
