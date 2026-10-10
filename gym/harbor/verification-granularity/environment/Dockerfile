FROM denoland/deno:2.9.6

# Pinned against DRIFT, not to this version: an image that moves under the task changes what the
# fixture does. Bumped 2.1.4 -> 2.9.6 with its two siblings so loom itself can run in here — the AWS
# SDK's HTTP/2 path raises "Not implemented: Http2Session.settings" on 2.1.4 and 2.5.2, so a
# Bedrock-backed agent could not take a turn. Re-verified with oracle and nop after the bump.
WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends jq python3 \
  && rm -rf /var/lib/apt/lists/*

# The shim goes where `deno` was, and the real binary is moved aside. Order matters: move first, then
# install, or the shim would exec itself.
COPY environment/deno-shim.sh /tmp/deno-shim.sh
RUN mv "$(command -v deno)" /usr/local/bin/deno.real \
  && install -m 0755 /tmp/deno-shim.sh /usr/local/bin/deno \
  && rm /tmp/deno-shim.sh

COPY fixture/ /app/

# Warm the module cache so the agent's first test run is not dominated by downloading @std/assert —
# which would otherwise look like a slow suite and confuse the very timing the task measures.
RUN deno.real cache tests/format_test.ts 2>/dev/null || true
