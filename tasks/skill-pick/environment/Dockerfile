# The skill tree IS the fixture: the answer exists nowhere else in the image, so a
# correct answer is evidence the agent found and followed it.
FROM loom-task-base:1

WORKDIR /app
RUN mkdir -p ".loom/library"
COPY fixture/.loom__library__SKILL.md .loom/library/SKILL.md
RUN mkdir -p ".loom/library/retries-egress"
COPY fixture/.loom__library__retries-egress__SKILL.md .loom/library/retries-egress/SKILL.md
RUN mkdir -p ".loom/library/retries-ingest"
COPY fixture/.loom__library__retries-ingest__SKILL.md .loom/library/retries-ingest/SKILL.md
RUN mkdir -p ".loom/library/retries-internal"
COPY fixture/.loom__library__retries-internal__SKILL.md .loom/library/retries-internal/SKILL.md
