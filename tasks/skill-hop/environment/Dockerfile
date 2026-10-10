# The skill tree IS the fixture: the answer exists nowhere else in the image, so a
# correct answer is evidence the agent found and followed it.
FROM loom-task-base:1

WORKDIR /app
RUN mkdir -p ".loom/library"
COPY fixture/.loom__library__SKILL.md .loom/library/SKILL.md
RUN mkdir -p ".loom/library/release-codes"
COPY fixture/.loom__library__release-codes__SKILL.md .loom/library/release-codes/SKILL.md
