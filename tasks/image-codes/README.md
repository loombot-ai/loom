# `image-codes` — can the agent see?

Two PNGs in the workdir, each with a short code printed in it. Report both.

## Why this is a real vision test and not a puzzle

The answer exists **only in the pixels**. The files carry no metadata, the names say nothing, and
`loom-task-base` has neither PIL nor an OCR binary — so there is no code the agent can write that
reads them. The only route is `notify(text, 'figures/left.png')`, which puts the image in front of
the model. That makes it the one capability code-mode cannot substitute for, which is exactly what
is worth a task.

It also exercises the API's shape: `notify` takes **one** image, so two figures mean two calls.

## Files

| File                        | What it does                                                                                                 |
| --------------------------- | ------------------------------------------------------------------------------------------------------------ |
| `instruction.md`            | The task as the agent sees it: read both codes, write `answer.json`.                                         |
| `environment/Dockerfile`    | `FROM loom-task-base:1` plus the figures, copied **into** `/app`.                                            |
| `environment/figures/*.png` | The fixtures: `H7KQ4M` and `R9XJ3T`, rendered at 640x260, no metadata.                                       |
| `tests/test_outputs.py`     | Both codes must match; case-normalised, since lowercasing is a formatting slip rather than a failure to see. |
| `tests/test.sh`             | Verifier entry — pytest, then `reward.txt`.                                                                  |
| `solution/solve.sh`         | Gold: writes the two known codes.                                                                            |

## Regenerating the figures

The codes avoid ambiguous glyphs (`0/O`, `1/I/l`, `5/S`, `8/B`) so that a correct read cannot be
marked wrong over a font's choice of shape. If you regenerate them, update `EXPECTED` in
`tests/test_outputs.py` and the heredoc in `solution/solve.sh` — the codes appear in three places
and a mismatch shows up as an agent failure, which is the most misleading way for it to break.
