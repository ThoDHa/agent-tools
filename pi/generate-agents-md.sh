#!/bin/bash
# Generate ~/.pi/agent/AGENTS.md from the agent-tools rules corpus.
# Combines the four rule files into a single document for pi

set -e

# Shared scaffold (colors, repository-relative rules-dir resolution,
# output-path contract).
# The layout contract places lib/ one level above this script, so the
# library resolves from the script's own location: through stow symlinks
# (readlink -f first), in any git checkout at any depth, and in non-git
# copies like the container image, where a repository lookup would fall
# back to a hardcoded conventional path and silently source nothing.
SCRIPT_FILE="$(readlink -f "${BASH_SOURCE[0]}")"
GENERATOR_LIB="$(cd "$(dirname "$SCRIPT_FILE")/.." && pwd -P)/lib/rules-generator-common.sh"
if [ ! -f "$GENERATOR_LIB" ]; then
    echo "Error: shared generator library not found at $GENERATOR_LIB" >&2
    exit 1
fi
source "$GENERATOR_LIB"

rules_generator_init "$HOME/.pi/agent/AGENTS.md" "$@"

echo -e "${YELLOW}Generating AGENTS.md for pi...${NC}"
echo "  Rules source: $RULES_DIR"
echo "  Output: $OUTPUT_FILE"

# Ensure output directory exists
mkdir -p "$(dirname "$OUTPUT_FILE")"

# Fixed four-file list in the order the provenance paragraph documents;
# new rule files are not picked up automatically, so a rule set change
# is a deliberate AGENTS.md spec change.
RULE_FILES=(core.md coding-standards.md execution-standards.md qhaway-memory.md)

for rule_file in "${RULE_FILES[@]}"; do
    if [ ! -f "$RULES_DIR/$rule_file" ]; then
        echo -e "${RED}  Error: rule file not found: $RULES_DIR/$rule_file${NC}"
        exit 1
    fi
done

# Header: title, blank, provenance paragraph naming both make targets plus
# the edit-routing sentence, blank
cat > "$OUTPUT_FILE" << 'EOF'
# User Instructions (AGENTS.md)

Generated from the agent-tools rules corpus by `make sync-agents-md`; verify with `make test-agents-md`. Source of truth: the rules corpus at the agent-tools repository root (`core.md`, `coding-standards.md`, `execution-standards.md`, and `qhaway-memory.md`); the four sections below are their full verbatim text in that order. This artifact serves pi, Claude Code, and codex through generated copies (`~/.pi/agent/AGENTS.md`, `~/.claude/CLAUDE.md`, and `~/.codex/AGENTS.md`, real files, never links); memory or content edits belong in the rules corpus source files, never in this generated artifact.

EOF

# Rule bodies verbatim, joined by exactly one blank line: the shared
# contract lives in lib/rules-generator-common.sh (the last body is not
# followed by a separator, so there is no trailing blank at EOF).
rules_sources=()
for rule_file in "${RULE_FILES[@]}"; do
    rules_sources+=("$RULES_DIR/$rule_file")
done
rules_generator_join_rules "$OUTPUT_FILE" "${rules_sources[@]}"

echo -e "${GREEN}✓ AGENTS.md generated successfully${NC}"
echo ""
echo "Rules included:"
printf '  - %s\n' "${RULE_FILES[@]}"
