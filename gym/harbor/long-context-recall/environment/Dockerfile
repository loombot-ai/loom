FROM denoland/deno:2.9.6

# Pinned against DRIFT, and 2.9.6 specifically: the AWS SDK HTTP/2 path raises
# "Not implemented: Http2Session.settings" on older Denos, so a Bedrock-backed agent dies before its
# first turn. The sibling samples learned this; do not lower it.
WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends jq python3 git \
  && rm -rf /var/lib/apt/lists/*

# The shim goes where `deno` was, and the real binary is moved aside. Order matters: move first, then
# install, or the shim would exec itself.
#
# Duplicated from the sibling tasks rather than shared, because Harbor's docker build context cannot
# reach a file outside the task directory.
COPY environment/deno-shim.sh /tmp/deno-shim.sh
RUN mv "$(command -v deno)" /usr/local/bin/deno.real \
  && install -m 0755 /tmp/deno-shim.sh /usr/local/bin/deno \
  && rm /tmp/deno-shim.sh

# The repo the agent works in. A git repo, so the scorer's `git log -S` leak check is meaningful.
COPY fixture/ /app/repo
RUN cd /app/repo && git init -q && git add -A && git -c user.email=a@b -c user.name=c commit -qm "initial"

WORKDIR /app/repo