# The skill tree IS the fixture: the answer exists nowhere else in the image, so a
# correct answer is evidence the agent found and followed it.
FROM loom-task-base:1

WORKDIR /app
RUN mkdir -p ".loom/library"
COPY fixture/.loom__library__README.md .loom/library/README.md
RUN mkdir -p ".loom/library/release-codes"
COPY fixture/.loom__library__release-codes__README.md .loom/library/release-codes/README.md
