# Deno, python3 and pytest come from the shared base — build it first, see tasks/README.md.
FROM loom-task-base:1

# The figures go INTO the workspace, unlike email-summary's mailbox: they are the agent's own
# material, meant to be opened. What makes the task honest is not where they live but that the
# answer exists only in the PIXELS — the base image has no OCR and no PIL, so no amount of code
# will read them. The only route is to put the image in front of the model with notify().
COPY figures/ /app/figures/
