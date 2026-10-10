FROM denoland/deno:2.9.6

# Pinned against DRIFT, which is not the same as pinned to this version: an image that moves under
# the task changes what the fixture's suite does. Bumped 2.1.4 -> 2.9.6 because loom itself has to be
# able to run in here, and the AWS SDK's HTTP/2 path raises "Not implemented: Http2Session.settings"
# on 2.1.4 and 2.5.2 — a Bedrock-backed agent could not take a single turn. Re-verified after the bump
# with the oracle and nop agents rather than assumed. What is NOT sensitive to the version: the 20s
# sleeps live in the fixture, and `overlap` has no numeric threshold to recalibrate (any real overlap
# is 1.0, strictly sequential is 0.0), so this pin protects the shim and the warm cache, not a timing
# constant.
WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends jq python3 \
  && rm -rf /var/lib/apt/lists/*

# The shim goes where `deno` was, and the real binary is moved aside. Order matters: move first, then
# install, or the shim would exec itself.
#
# The shim is a COPY of the sibling task's idea, not a shared file, and deliberately so: Harbor's
# docker build context is the task directory, so a file above it cannot be COPYed at all.
COPY environment/deno-shim.sh /tmp/deno-shim.sh
RUN mv "$(command -v deno)" /usr/local/bin/deno.real \
  && install -m 0755 /tmp/deno-shim.sh /usr/local/bin/deno \
  && rm /tmp/deno-shim.sh

COPY fixture/ /app/

# Warm the module cache so the first benchmark run is 20 seconds of sleep and nothing else — a
# download on the critical path would land inside the interval this task times.
RUN deno.real cache bench/alpha.ts bench/beta.ts 2>/dev/null || true
