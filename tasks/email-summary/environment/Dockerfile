# Deno, python3, pytest, faketime and LD_PRELOAD all come from the shared base — build it
# first, see tasks/README.md ("Refreshing the base image").
FROM loom-task-base:1

# The mailbox fixture. It goes to /state, NOT into /app: the workspace is the agent's, and an
# agent that could edit this file would be marking its own homework. loom's repl is scoped to
# the workspace, so the only way in is the email tools.
COPY state/ /state/
