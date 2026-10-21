#!/bin/sh
# ONE COMMAND. Everything it needs is on this machine already: deno, Google Chrome, and the test user's
# password in ~/.loom.dev.vars. Everything it needs from PRODUCTION is the account service and the relay —
# it writes nothing to either except one machine row, which it revokes again on the way out.
#
#   test/browser-test/run.sh                       # port 7791, a temp dir, evidence in it
#   test/browser-test/run.sh --port 7791 --keep    # keep the rig's directories for a look
#   test/browser-test/run.sh --evidence ./out      # put the screenshot and the log somewhere you will find
#
# AGENT.md beside this file is the prose: what each of the seven steps proves, and the trap each one cost.
set -e
cd "$(dirname "$0")/../.."
exec deno run -A test/browser-test/rig.ts "$@"
