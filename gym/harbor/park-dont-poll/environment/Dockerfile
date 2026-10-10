# Pinned against DRIFT: an image that moves under the task changes what the agent can do, and the scoring
# was calibrated against a measured run. 2.9.6 is the siblings' pin — below 2.5.2 the AWS SDK's HTTP/2 path
# raises "Not implemented: Http2Session.settings" and a Bedrock-backed agent dies before its first turn.
FROM denoland/deno:2.9.6

WORKDIR /app

# python3 for nothing in the agent's path — the VERIFIER runs the scorer in its own container. jq is here
# because the agent may want to read JSON from the partner without writing a parser.
RUN apt-get update && apt-get install -y --no-install-recommends jq python3 \
  && rm -rf /var/lib/apt/lists/*

# NO `deno` SHIM, unlike the sibling samples. They log every test command to attribute behaviour; this one
# reads the loom trace instead, because the behaviour it scores is which TOOLS the agent called — which no
# PATH shim can see. A shim here would be dead weight a reader has to rule out.

COPY fixture/ /app/

# No /logs mkdir: the partner logs to /app/partner.log, because Harbor collects the agent container's /app
# and NOT its /logs — a log written to /logs is silently dropped and the verifier never sees it.

CMD ["sleep", "infinity"]
