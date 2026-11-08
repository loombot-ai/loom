# The skill tree IS the fixture: the answer exists nowhere else in the image, so a
# correct answer is evidence the agent found and followed it.
FROM loom-task-base:1

WORKDIR /app
RUN mkdir -p ".loom/library"
COPY fixture/.loom__library__README.md .loom/library/README.md
RUN mkdir -p ".loom/library/retries-egress"
COPY fixture/.loom__library__retries-egress__README.md .loom/library/retries-egress/README.md
RUN mkdir -p ".loom/library/retries-ingest"
COPY fixture/.loom__library__retries-ingest__README.md .loom/library/retries-ingest/README.md
RUN mkdir -p ".loom/library/retries-internal"
COPY fixture/.loom__library__retries-internal__README.md .loom/library/retries-internal/README.md
