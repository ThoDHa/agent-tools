# agent-tools

The shared AI tooling and the tasks CLI as one independently installable
repository: the agent workflow (the fleet agents, the opencode, claudecode,
and pi generators, the shared rules and skills, the continuation helpers,
the task metrics, the workflow docs) extracted from the personal dotfiles,
together with the tasks CLI extracted from the private task store.

The existing tasks command, project resolution, board format, and agent
permissions stay intact. The base environment installs without AI tooling;
the agent tools install without the personal dotfiles. The private task
data, credentials, and sessions never enter this repository.
