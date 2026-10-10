#!/bin/bash
# Harbor runs this in the verifier container; it must write /logs/verifier/reward.json.
#
# No pytest and no uv: the scorer is one stdlib Python file, and a package manager in a verifier means
# a network dependency that can fail a trial for reasons unrelated to the agent.
set -u
mkdir -p /logs/verifier
python3 /tests/score.py
