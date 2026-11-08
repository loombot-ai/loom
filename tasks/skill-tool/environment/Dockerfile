# The skill tree IS the fixture: the answer exists nowhere else in the image, so a
# correct answer is evidence the agent found and followed it.
FROM loom-task-base:1

WORKDIR /app
COPY fixture/readings.csv readings.csv
RUN mkdir -p ".loom/library"
COPY fixture/.loom__library__README.md .loom/library/README.md
RUN mkdir -p ".loom/library/batch-score"
COPY fixture/.loom__library__batch-score__README.md .loom/library/batch-score/README.md
RUN mkdir -p ".loom/library/batch-score"
COPY fixture/.loom__library__batch-score__score.ts .loom/library/batch-score/score.ts
