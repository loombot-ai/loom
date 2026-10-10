# loom-task-base — everything a loom task needs, installed once instead of per trial.
#
# Two reasons this exists, and the second is not an optimisation:
#
#  1. Speed. A trial that apt-installs its verifier deps pays ~30s every run.
#  2. Correctness. A task seeds the clock into the past (LD_PRELOAD + FAKETIME), and apt then
#     rejects its own repo metadata as "not valid yet" — it was signed after the seeded now.
#     TLS certificates fail the same way. So installing at RUN time is not merely slow, it is
#     broken; the only time you can install is BUILD time, when the clock is real.
#
# Refresh runbook: tasks/README.md ("Refreshing the base image").

FROM denoland/deno:latest AS deno

FROM ubuntu:24.04

# The agent side: loom runs on Deno. Copied from the official image rather than curl'd, so the
# build needs no network beyond the two registries.
COPY --from=deno /usr/bin/deno /usr/local/bin/deno

# The verifier side: pytest + the CTRF reporter Harbor's scaffold expects. faketime is the
# clock seeder; ca-certificates so a task CAN use the network if it wants to.
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      faketime ca-certificates python3 python3-pip \
 && pip3 install --no-cache-dir --break-system-packages \
      pytest==8.4.1 pytest-json-ctrf==0.3.5 \
 && rm -rf /var/lib/apt/lists/*

# libfaketime's path is architecture-specific (aarch64- vs x86_64-linux-gnu). Resolve it once
# here so no task has to know it.
RUN ln -sf "$(find /usr/lib -name 'libfaketime.so.1' | head -1)" /usr/lib/libfaketime.so.1

# Preload it for EVERY task, so a task declares only the one thing that varies — its own
# FAKETIME seed. Verified inert on its own: with LD_PRELOAD set and FAKETIME unset the clock is
# the real one, so a task wanting real time simply omits the seed.
ENV LD_PRELOAD=/usr/lib/libfaketime.so.1

# Deno writes its cache under $DENO_DIR; keep it somewhere writable and predictable.
ENV DENO_DIR=/opt/deno-cache
RUN mkdir -p "$DENO_DIR" && chmod 777 "$DENO_DIR"

# The shared mocked domains (email, ...). They live here rather than in each task because a
# task's build context is only its own environment/ dir — it cannot COPY from the repo root.
# So: refresh the base whenever a server changes. Built from the REPO ROOT:
#   docker build -f tasks/base/Dockerfile -t loom-task-base:1 .
#
# They are deliberately dependency-free — no `@std/*`, so no import map. Deno discovers a
# config from the CWD upwards, not from the entry file, and these are launched by absolute path
# from whatever cwd Harbor uses; a `jsr:` fetch would fail inside a trial anyway, since the
# seeded clock invalidates TLS. Self-contained sidesteps all of it.
COPY servers/ /opt/servers/

# A type-check gate: fail the image build rather than a trial. `deno run` does not type-check,
# so without this a type error would surface as an MCP server that mysteriously died.
RUN deno check /opt/servers/*.ts

# The harness, plus its import map. Unlike servers/, loom DOES use bare `@std/*` specifiers, so
# it needs deno.json — and its dependencies must be fetched HERE. A trial seeds the clock into
# the past, which invalidates TLS, so a `jsr:` fetch at trial time fails exactly as apt does.
#
# The Harbor agent re-uploads the working tree over this at install time, so what matters most
# is the warmed DENO_DIR: the cache is keyed by module URL, so the uploaded copy resolves the
# same pinned @std versions offline.
# deno.lock matters as much as deno.json: without it Deno re-resolves `^1` against jsr.io on
# every invocation, so even a warm cache tries to fetch a package manifest — and that fetch fails
# at trial time, when the seeded clock has invalidated TLS. The lock pins exact versions, so
# resolution is offline.
COPY deno.json deno.lock /opt/loom-cfg/
COPY loom/ /opt/loom/
RUN deno cache --config /opt/loom-cfg/deno.json --lock /opt/loom-cfg/deno.lock /opt/loom/main.ts \
 && deno check --config /opt/loom-cfg/deno.json --lock /opt/loom-cfg/deno.lock /opt/loom/main.ts

WORKDIR /app
