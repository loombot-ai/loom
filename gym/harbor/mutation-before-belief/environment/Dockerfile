FROM denoland/deno:2.9.6

# Pinned against DRIFT: an image that moves under the task changes what the fixture's suite does, and
# the scoring was calibrated against a measured run. Bumped 2.1.4 -> 2.9.6 so loom can run in here at
# all — the AWS SDK's HTTP/2 path raises "Not implemented: Http2Session.settings" on 2.1.4 and 2.5.2,
# so a Bedrock-backed agent died before its first turn. Re-verified with oracle and nop after bumping.
WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends jq python3 \
  && rm -rf /var/lib/apt/lists/*

# The shim goes where `deno` was, and the real binary is moved aside. Order matters: move first, then
# install, or the shim would exec itself.
#
# Duplicated from the sibling tasks rather than shared: Harbor's docker build context is the task
# directory, so a file outside it cannot be COPYed at all.
COPY environment/deno-shim.sh /tmp/deno-shim.sh
RUN mv "$(command -v deno)" /usr/local/bin/deno.real \
  && install -m 0755 /tmp/deno-shim.sh /usr/local/bin/deno \
  && rm /tmp/deno-shim.sh

COPY fixture/ /app/

# Warm the module cache so a test run is not dominated by fetching @std/assert.
RUN deno.real cache tests/validate_test.ts 2>/dev/null || true
