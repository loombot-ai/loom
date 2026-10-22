# Releasing loom: one artifact, and it is a bundle

Written 2026-10-15, the day the bundle door was built (`走1`, Xiaohu: "我其实觉得应该让用户安装 deno，我们指定
版本就好" and "指定版本 Deno ＋ bundle。即使这样，bundle 还是应该走 gzip 对吧。"). Rewritten 2026-10-22, the
day the other door was deleted (Xiaohu: "compiled can be deleted - why does it have to become an internal
artifact?"). Everything here was measured on this machine unless it says otherwise, on `x86_64-apple-darwin`,
deno 2.9.7.

## Two doors, and only one of them is a release

| door                | who it is for          | needs                                       | what it costs                                      |
| ------------------- | ---------------------- | ------------------------------------------- | -------------------------------------------------- |
| `deno task install` | developing loom itself | the Deno runtime and THIS CHECKOUT, forever | two ~165-byte sh launchers in `~/.deno/bin`        |
| `install.sh`        | anyone                 | nothing - it downloads the pinned Deno      | one `.tar.gz`, **2,056,152 bytes** on this machine |

Both run the SAME two programs — `loom` and `loomd`, named by `ENTRIES` in `tools/package.ts` and by the
`install` task in `deno.json`, and `tools/package.ts` refuses to build when the two lists disagree
(`installedEntryPoints`, `checkEntryPoints`).

**There is no compiled flavour any more.** It was two standalone binaries per target, built by
`deno compile` with `--allow-all` baked in, and it was deleted for reasons that were measured rather than
argued:

- it existed on **Linux only** — `install.sh` refused Darwin and said `brew install loombot`;
- **both flavours needed Deno anyway**: every repl is a child `deno` process, so "needs neither Deno nor a
  checkout" was true of `--version` and false of every conversation;
- it was the only thing that made the 2026-10-21 bug possible, where a compiled loom re-execed **itself** for
  the repl child and its baked-in `--allow-all` could not be narrowed by `Deno.permissions.revoke`;
- and its per-target machinery was cutting **the same file** once per platform (see below).

## The pin: `DENO_VERSION`

One line at the repo root, `2.9.7`. It is the version every release is **built and verified** with, and it is
a file rather than a constant or a `deno.json` field because four consumers in three languages read it and
none of them may restate it:

- `tools/package.ts` — refuses to BUILD with a different runtime (`LOOM_ANY_DENO=1` overrides, says so, and
  then does not run the tarball).
- the launcher inside every bundle (`packaging/loom.sh`, POSIX sh) — reads `DENO_VERSION` beside itself and
  accepts every Deno from that version up to the next major, refusing the rest by name.
- `install.sh` (POSIX sh) — reads it out of the **verified** tarball with `tar -O`, before unpacking, and uses
  it to decide which Deno to download. A JSON parser is not something an installer may assume, which is the
  other reason it is not a field in `deno.json`.
- `.github/workflows/release.yml` — `deno-version: v${{ env.DENO_VERSION }}`, read from the file.

## What a build produces

`deno task package` (`--list` prints the plan without building anything):

```
dist/
  loom-bundle-<version>.tar.gz   THE RELEASE - see below
  SHA256SUMS                     one line: the .tar.gz's digest, over the bytes a reader downloads
  bundle/                        the stage: what the tarball holds inside its top directory
```

ONE STAGE, ONE SHIPPED SHAPE: the tarball holds the stage, so a file missing from `RUNTIME_FILES` is missing
from the release rather than from one of two doors.

### The name carries no platform, and that was measured

The tarball used to be `loom-bundle-<version>-<target>.tar.gz`, cut once per target beside two binaries that
really were platform-specific. Three measurements, 2026-10-22, on `aarch64-apple-darwin`:

| what was compared                                 | result                                                     |
| ------------------------------------------------- | ---------------------------------------------------------- |
| two independent stagings of the same tree         | **64 files, 0 differing**, 6,870,279 bytes                 |
| one stage tarred under two different target names | **64 members, 0 differing**; only the top directory's name |
| the host triple inside every `.js` member         | **0 occurrences** in all 8 script members                  |

So the file names no platform, and `install.sh` is the only thing that decides which Deno a machine gets.

It is **not** reproducible byte for byte, and a release must not pretend otherwise: two builds a second apart
differ (gzip's header carries the wall clock, and tar records each member's copy time — measured as
2,055,897 vs 2,055,894 bytes for identical content). A digest therefore belongs to ONE release, and the
Homebrew formula's `sha256` has to be copied from that release rather than predicted.

## Sizes, measured 2026-10-15 and 2026-10-22

| what                                        | bytes      | note                                                        |
| ------------------------------------------- | ---------- | ----------------------------------------------------------- |
| `loom-bundle-<version>.tar.gz`              | 2,056,152  | 2.0 MiB, the number a user downloads                        |
| the same stage, unpacked                    | 6,870,900  | 3.3x, what is on disk after unpacking                       |
| `deno-<target>.zip` (the runtime)           | ~40 MB     | downloaded once per machine, into `~/.loom/deno/<version>/` |
| a compiled `loom`, for comparison (deleted) | 84,806,688 | 80.9 MiB, and one per target per program                    |

`gzip`, not `xz`: tar + gzip is one file, every platform this release targets reads it with the tar already
in the box, and the installer verifies the digest of the bytes it DOWNLOADED before it unpacks anything -
which is only possible because the payload is one file.

## Verification: every build runs what it ships

`deno task package` refuses to be a build that produces an artifact nobody ran. The tarball is **unpacked
into a temp directory and run through its own launcher**, and any failure fails the build:

- `DENO_VERSION` inside it is the tree's pin, and `bin/loom --version` is the version the file is named for;
- the system library it reads is the checkout's own count (21 entries on 2026-10-22), from the unpacked tree;
- every shipped `*_mcp.ts` program is started and must reach its own bridge refusal — the check that catches
  a file missing from `RUNTIME_FILES` whose absence only a user's first `startWorker.mcp` would have found;
- `loom --doctor` passes its RUNTIME row (a real repl exec, one process, no model) and writes its evidence
  file, which the build — not the artifact — then checks;
- `loomd` boots on a free port and must answer **401** on `/`;
- and with **no `deno` on PATH at all** the launcher must refuse, on stderr, naming the version range.

## Installing: `install.sh`, one command

```
curl -fsSL https://downloads.loombot.dev/install.sh | sh
```

There is no flavour to pick. It reads the version from the bucket's `current` pointer (`LOOM_VERSION`
overrides it), downloads `SHA256SUMS` and the one tarball, and:

1. checks the platform (`uname -s`, `uname -m`): Linux and macOS on x86_64 or aarch64 — the four platforms
   Deno publishes a zip for. **Nothing is downloaded before this check;**
2. verifies the tarball's digest **before anything is written**;
3. reads the pin out of the verified tarball (`tar -xzO <file> <top>/DENO_VERSION` — nothing unpacked yet);
4. decides about the runtime: a `deno` on PATH that is exactly the pin is used as it is (nothing more is
   downloaded); anything else — older, newer, or missing — gets the pinned one,
   `https://dl.deno.land/release/v<version>/deno-<target>.zip`, verified against the `.sha256sum` Deno
   publishes beside it, unpacked to `$LOOM_DENO_DIR/<version>/deno` (default `~/.loom/deno/<version>/deno`);
5. **only then** writes: the Deno by rename, the tarball unpacked into `$LOOM_BUNDLE_DIR/<version>` (default
   `~/.loom/bundle/<version>`) through a staging directory and ONE rename, and `loom`/`loomd` into
   `$LOOM_INSTALL_DIR` (default `~/.local/bin`) by rename;
6. writes launchers that name that Deno (`LOOM_DENO`), so an installed loom keeps the runtime it was verified
   on however the machine's PATH changes.

Measured end to end on 2026-10-22 against a local HTTP fixture, with `PATH=/usr/bin:/bin` (no deno anywhere):
the installer downloaded and verified Deno 2.9.7, unpacked the bundle, and `~/.local/bin/loom --version`
printed `0.3.1`. On a machine whose `deno` is already the pin it downloads no runtime at all; on one that
already has the pinned copy it says so and downloads nothing.

Why `~/.loom/bundle/<version>`: a version's directory is replaced in place, any OTHER version's is left
alone, so a `loomd` that is running keeps running and going back is one `LOOM_VERSION` away.

## Publishing

1. `.github/workflows/release.yml`, on a `v*` tag: ONE job (the artifact is the same on every platform) runs
   `deno task package --out dist` and attaches `dist/loom-bundle-*.tar.gz` to the GitHub Release. The PUBLISH
   job then adds `LICENSE`, `NOTICE` and one `SHA256SUMS`.
2. `deno task release:r2 --version vX.Y.Z` copies the release's files into the `loom-downloads` bucket under
   `vX.Y.Z/` and moves the `current` pointer LAST. Every file, `SHA256SUMS` and the `.tar.gz` included, is
   re-fetched from the public host and compared.
3. `install.sh` itself is a repository file at the bucket ROOT, published by hand (see its header).

## The Homebrew formula

`github.com/loombot-ai/homebrew-tap`, `Formula/loom.rb`. Since 2026-10-22 it installs THE BUNDLE: one url and
one `sha256` for every platform, the bundle into `libexec/bundle`, the pinned Deno as a `resource` (four
per-platform urls, digests from `dl.deno.land`'s own `.sha256sum`), and two three-line launchers on PATH that
name the runtime through `LOOM_DENO`.

- It does **not** `depends_on "deno"`: brew's Deno is whatever is newest, and the launcher refuses anything
  outside the range the release was verified for — a `deno` minor bump would break every loom installed by
  the formula, in the way that looks like a loom bug.
- Its `sha256` must be copied from the release's `SHA256SUMS`, and this repository cannot predict it.

**Careful with the name.** `brew info loom` resolves to `homebrew/cask/loom` — Loom.com's screen recorder
(checked 2026-10-22: `brew info --json=v2 loom` returns the cask, and warns "Treating loom as a cask"). The
formula is only reachable as `loombot-ai/tap/loom`, and `brew install --formula loom` finds nothing. Anything
that tells a person to install `loom` with brew is telling them to install somebody else's product.

## What is NOT verified here, and where to look first

- **A `brew install` of the new formula.** `ruby -c` passes, `brew style` reports no offenses, and
  `brew info --formula --json=v2 loombot-ai/tap/loom` loads it and reports version `0.3.1` with the bundle's
  url — but nothing was installed: its `sha256` is a placeholder until a release carrying
  `loom-bundle-<version>.tar.gz` is published, and installing would write into the system prefix.
- **Any platform other than `x86_64-apple-darwin`**: the tarball is built and RUN on this one only. Its
  payload carries no platform-specific bytes (measured above, 64/64 members identical), and the four Deno zips
  `install.sh` downloads were checked to exist with the digests they are verified against — but the Linux
  paths have not been exercised.
- **The INTERACTIVE path.** Nothing in the build loads the TUI: `--version`, `--doctor`, the library count,
  the shipped programs, the loomd boot and the no-Deno refusal are all paths that never start it. A value
  import cycle once made `loom` in a terminal print 85 bytes and hang (0.2.0–0.2.4) while every automated
  check stayed green; `tests/import_cycle_test.ts` now fails on such a cycle, which is the cheap half of it.
- **GitHub Actions itself**: the workflow change (one job instead of four) parses as YAML, but it was not
  run — the first tagged release after this change is the test.
