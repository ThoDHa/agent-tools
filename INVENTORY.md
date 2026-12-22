# Corpus Inventory

Machine-checkable manifest of the enumerable corpus surfaces: one path
per line per class, every list complete against its source directory so
the corpus lint (tests/corpus/lint-corpus.sh) can diff each class against
the filesystem mechanically. Source directories are named in the class headings, with
entry counts beside them for a quick sanity check. Paths are repository
relative. This manifest does not list itself: it is the measurement, not
part of the corpus it measures.

## Skills (skills/, 7)

skills/browser-testing/SKILL.md
skills/debugging/SKILL.md
skills/delegation/SKILL.md
skills/documentation-standards
skills/git-protocol/SKILL.md
skills/simplify-review/SKILL.md
skills/task-files/SKILL.md

## Fleet agents (agents/, 7)

agents/advisor.md
agents/manager.md
agents/planner.md
agents/reviewer.md
agents/scout.md
agents/verifier.md
agents/worker.md

## Rules files (rules/, 5)

rules/coding-standards.md
rules/core.md
rules/documentation-standards/SKILL.md
rules/execution-standards.md
rules/qhaway-memory.md

## Corpus docs (23)

README.md
codex/DESIGN.md
docs/orchestration.md
docs/qhaway.md
docs/task-files-reference.md
opencode/DESIGN.md
pi/DESIGN.md
pi/runtime/docs/workspace-fence.md
pi/runtime/extensions/fence-ast/vendor/ATTRIBUTION.md
pi/runtime/extensions/manager-body.md
pi/runtime/extensions/periscope/README.md
pi/runtime/extensions/subagent/README.md
pi/runtime/extensions/subagent/agents/planner.md
pi/runtime/extensions/subagent/agents/reviewer.md
pi/runtime/extensions/subagent/agents/scout.md
pi/runtime/extensions/subagent/agents/worker.md
pi/runtime/extensions/subagent/prompts/implement-and-review.md
pi/runtime/extensions/subagent/prompts/implement.md
pi/runtime/extensions/subagent/prompts/scout-and-plan.md
pi/runtime/prompts/manager.md
pi/runtime/tests/README.md
pi/runtime/tests/task-storage-isolation/probes/bwrap-probes.md
pi/runtime/tests/task-storage-isolation/probes/opencode-surface.md
