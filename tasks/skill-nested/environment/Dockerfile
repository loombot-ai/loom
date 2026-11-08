# The skill tree IS the fixture: the answer exists nowhere else in the image, so a
# correct answer is evidence the agent found and followed it.
FROM loom-task-base:1

WORKDIR /app
RUN mkdir -p ".loom/library"
COPY fixture/.loom__library__README.md .loom/library/README.md
RUN mkdir -p ".loom/library/ops"
COPY fixture/.loom__library__ops__README.md .loom/library/ops/README.md
RUN mkdir -p ".loom/library/ops/rotation"
COPY fixture/.loom__library__ops__rotation__README.md .loom/library/ops/rotation/README.md
