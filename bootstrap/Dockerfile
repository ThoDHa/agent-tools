# The agent-tools AI image. The base image is a configurable build
# argument (the dotfiles base image by default), so this image composes
# over any base carrying the shared toolchain without a fixed coupling:
# the base bootstrap itself stays the dotfiles repository's concern.
# Build only through `make build-ai`, which passes the argument and tags
# the result agenttools_dev:ai.
ARG BASE_IMAGE=base_dev:latest
FROM ${BASE_IMAGE}

WORKDIR /root/agent-tools

# setup.sh drives the repo itself (make stow targets, the generator syncs),
# so the image needs the repo content, not just the script. The common
# package deploys the shared ~/.agents/skills and ~/.local/bin surface;
# opencode stows via its install flow (FORCE_OPENCODE); claudecode stows
# inside the claude step list; the codex package rides along for the
# completeness walks (the image's tool selection stays opencode claude).
COPY Makefile ./
COPY bootstrap/ bootstrap/
COPY common/ common/
COPY opencode/ opencode/
COPY claudecode/ claudecode/
COPY codex/ codex/
COPY bin/ bin/
COPY lib/ lib/
COPY pi/ pi/
COPY rules/ rules/
COPY agents/ agents/
COPY skills/ skills/
COPY docs/ docs/
COPY tests/ tests/

# Run the AI phase with an explicit tool selection: the image never rides
# the prompt default, and pi stays host-only (the image has no host pi
# clone). SKIP_CHSH=1 marks the container build (setup.sh skips the chsh
# step the base phase owns; here it keeps the repair path container-safe).
# Single statement: the split test extracts and executes this payload
# verbatim, so the --plan pin must land on setup.sh itself.
RUN DEBIAN_FRONTEND=noninteractive SKIP_CHSH=1 ./bootstrap/setup.sh --ai --tools="opencode claude"

ENV SHELL=/bin/zsh
CMD ["/bin/zsh"]
