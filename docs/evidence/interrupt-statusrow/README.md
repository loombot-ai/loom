# The interrupt, before and after (2026-10-19)

Two screenshots of the conversation page holding ONE parked/interrupted run, taken in headless Chrome
over CDP against a real loomd started in-process for the shot. Xiaohu's report was that this one sentence
was drawn twice: in full in the transcript, and cut at 72 characters in the status row.

| file         | what it shows                                                                                                                                                                                                 |
| ------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `before.png` | the row reads `parked — interrupted by you before that turn finished. Nothing was lost — say wha… · just now`, and the card above it draws the same sentence in full at 16px, the size of the reply beside it |
| `after.png`  | the row reads `parked · just now` (the whole notice is still in its `title`), and the card is 12px — meta, beside the turn it is about                                                                        |

## What is real in these pictures, and what is a fixture

Real: the server (`serveRegistry` is what loomd's `main` wires), the session — created through the real
`POST /apis/sessions` route the composer uses — its conversation, the state frame built by
`routes.ts pushFrame` including its `stalled` field (`Registry.stalled`), the page's own document, and
the built script bundle it loads.

Fixture: **the interrupt itself.** Nothing was interrupted, because the only provider reachable here is
`scripted:`, and it resolves without waiting — `loom/providers/scripted.ts` says so in as many words
("nothing here waits, so nothing can be aborted"), so no turn can be aborted to produce a real one. The
record's TEXT is the verbatim bytes of `tests/fixtures/notices-stale-20260926.jsonl`, which is a real
interrupt captured on 2026-09-26; only its `at` is this run's clock, because `Registry.stalled` compares
the notice's time with `newestAt(transcript)` and a September stamp is older than this run's messages.

The rig that took them is `statusrow_rig.ts`, kept beside
`~/.loom/library/loomd/staging-a-parked-state-on-the-real-page/SKILL.md` with a copy of both PNGs.

    LOOM_TREE=/Users/xxie/Workspace/loom-wt-ui deno run -A --config /Users/xxie/Workspace/loom-wt-ui/deno.json \
      statusrow_rig.ts <report.json> <shot.png> <cdpPort>

Measured in the shots: card text 16px → 12px (`.notice.harness .inner { font-size:var(--fs-meta) }`),
the reply beside it 16px unchanged, the row 12px unchanged.
