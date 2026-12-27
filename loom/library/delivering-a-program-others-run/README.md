---
name: delivering-a-program-others-run
description: "Building a script, tool or service someone else will run: test every stated case, errors included (stderr, exit code), then run it exactly as they will."
keywords: command line, CLI, script, exit code, stderr, error handling, tests, deliverable, build, install, service, output file
as_of: "2026-12-26"
---

# Test each stated case, then run it the way it will be run

1. **List every behaviour the request states**, the error cases included: a missing file, a bad argument, an
   empty input — and what must happen (a message on stderr, a non-zero exit code, an exact output or file).
2. **Test each one** and check stdout, stderr and the exit code separately — a message printed to stdout with
   exit 0 is not an error case handled.
3. **Run the result the way it will be run**: from a fresh shell, by the stated path or command name, from the
   stated working directory, without your own environment variables or temp files; the output file at the exact
   path and name; a service still running after you finish if it has to be.
4. **Run the project's own tests**, if it has any, and read their failures before changing anything else.

## Example

"Write `/usr/local/bin/csvsum FILE COL` that prints the sum of column COL; for a missing file print an error
to stderr and exit 1."

    csvsum data.csv 2; echo "exit=$?"
    csvsum missing.csv 2 >out.txt 2>err.txt; echo "exit=$?"; wc -c out.txt err.txt   # stdout empty, stderr not
    env -i /bin/sh -c '/usr/local/bin/csvsum data.csv 2'                             # a clean environment
