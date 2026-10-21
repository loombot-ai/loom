# Releasing loom: three doors, one stage

Written 2026-10-15, the day the bundle door was built (`走1`, Xiaohu: "我其实觉得应该让用户安装 deno，我们指定
版本就好" and "指定版本 Deno ＋ bundle。即使这样，bundle 还是应该走 gzip 对吧。"). Everything here was measured
on that day unless it says otherwise, on `x86_64-apple-darwin`, deno 2.9.7.

## The three doors

| door                                            | who it is for                                    | needs                                       | what it costs                                                                           |
| ----------------------------------------------- | ------------------------------------------------ | ------------------------------------------- | --------------------------------------------------------------------------------------- |
| `deno task install`                             | developing loom itself                           | the Deno runtime and THIS CHECKOUT, forever | two ~165-byte sh launchers in `~/.deno/bin`                                             |
| `install.sh LOOM_FLAVOR=bundle`                 | anyone who has, or will install, the pinned Deno | the pinned Deno (see below)                 | one `.tar.gz`, **1,965,523 bytes** on this machine                                      |
| `install.sh` (default) and the Homebrew formula | anyone, with nothing installed                   | nothing                                     | two standalone binaries, **84,806,688** + **85,163,200 bytes** here, ~104 MiB for Linux |

All three run the SAME two programs — `loom` and `loomd`, named by `ENTRIES` in `tools/package.ts` and by the
`install` task in `deno.json`, and `tools/package.ts` refuses to build when the two lists disagree
(`installedEntryPoints`, `checkEntryPoints`).

## The pin: `DENO_VERSION`

One line at the repo root, `2.9.7`. It is the version every artifact from this tree is **built and run**
with, and it is a file rather than a constant or a `deno.json` field because four consumers in three
languages read it and none of them may restate it:

- `tools/package.ts` — refuses to BUILD with a different runtime (a compiled binary embeds the runtime that
  built it; `LOOM_ANY_DENO=1` overrides, says so, and the tarball is then not run).
- the launcher inside every bundle (`packaging/loom.sh`, POSIX sh) — reads `DENO_VERSION` beside itself and
  refuses to RUN on anything else, naming the version and how to get it.
- `install.sh` (POSIX sh) — reads it out of the **verified** tarball with `tar -O`, before unpacking, and
  refuses to install a bundle this machine cannot run. A JSON parser is not something an installer may
  assume, which is the other reason it is not a field in `deno.json`.
- `.github/workflows/release.yml` — `deno-version: v${{ env.DENO_VERSION }}`, read from the file. The
  literal (`v2.9.7`) that used to sit there was a second declaration, in the one file that decides what the
  released binaries embed.

How to get that version: `deno upgrade --version 2.9.7`, or
`curl -fsSL https://deno.land/install.sh | sh -s v2.9.7`. Both are in the refusal sentences, and both were
run before being written down (`deno upgrade --version 2.9.6 --dry-run` was accepted; deno.land's script
takes the version as its positional argument).

## What a build produces

`deno task package` (host target by default, `--target` to name others, `--list` to print the plan without
building anything):

```
dist/
  loom-<version>-<target>                    the CLI, compiled (the doctor is `loom --doctor`)
  loomd-<version>-<target>                   the daemon, compiled
  loom-bundle-<version>-<target>.tar.gz      THE SHIPPED BUNDLE - see below
  SHA256SUMS                                 one line per file above, the .tar.gz included
  bundle/                                    the stage: what both shapes are cut from
```

ONE STAGE, TWO SHAPES, and neither is derived from the other's source: the bundles in `bundle/` are compiled
into the binaries AND tarred into the `.tar.gz`, so a file missing from `RUNTIME_FILES` is missing from both
at once. The tarball's payload is not platform-specific (two JavaScript files, one sh launcher, the library
and two more text files), but its NAME carries the target, because the release layout, `install.sh`'s URL and
the bucket are all per target.

The tarball holds everything under ONE top directory (`loom-bundle-<version>-<target>/`) with the layout the
bundles expect at run time (`loom/root.ts`): `loom.js`, `loomd.js`, `bin/loom`, `bin/loomd`, `DENO_VERSION`,
`loom/library/`, `loom/worker/compactor.md`, `loom/repl/js_repl.js`. Unpacked by hand it is usable as it is:

```sh
tar -xzf loom-bundle-0.2.2-x86_64-apple-darwin.tar.gz
./loom-bundle-0.2.2-x86_64-apple-darwin/bin/loom --version
```

## Sizes, measured 2026-10-15

| what                                           | bytes      | note                                                          |
| ---------------------------------------------- | ---------- | ------------------------------------------------------------- |
| `loom-bundle-0.2.2-x86_64-apple-darwin.tar.gz` | 1,965,523  | 1.9 MiB, the number a bundle user downloads                   |
| the same stage, unpacked                       | 6,612,870  | 3.4x, what is on disk after unpacking                         |
| the same tar through `gzip -9`                 | 1,960,047  | 5,476 bytes (0.28%) smaller, so the build uses tar's own `-z` |
| `loom-0.2.2-x86_64-apple-darwin`               | 84,806,688 | 80.9 MiB, compiled and RUN in the same build                  |
| `loomd-0.2.2-x86_64-apple-darwin`              | 85,163,200 | 81.2 MiB                                                      |

For the Linux release, Xiaohu measured the compiled binaries on 2026-10-15 as 109,116,168 / 109,469,888 bytes
and 35,637,753 / 35,704,683 at `gzip -9` — the numbers this whole path is compared against. A bundle is
about **43x** smaller than the compiled `loom` on this machine, at the price of a runtime the user installs.

`gzip`, not `xz`: tar + gzip is one file, both platforms this release targets read it with the tar already
in the box, and the installer verifies the digest of the bytes it DOWNLOADED before it unpacks anything -
which is only possible because the payload is one file.

## Verification: every build runs what it ships

`deno task package` refuses to be a build that produces an artifact nobody ran, and the bundle is no
exception. On the host target it runs, and any failure fails the build:

- each compiled artifact: `--version`, a `loomd` boot on a free port asked for `/` (which must answer 401),
  the system library counted against the checkout, a whole agent turn whose tool call is a repl exec, and
  `loom --doctor` twice — the second time with **no `deno` on PATH at all**, where it must now SUCCEED and
  write its evidence, because a compiled loom's repl child is the binary re-exec'd (`__repl-child`). Until
  2026-10-21 that run had to fail naming the requirement; the assertion is reversed, not dropped. The same
  run also fails the build unless the artifact says, on stderr, what its compiled child cannot narrow —
  `read`/`write`/`net` are the whole machine, because a revoke cannot scope a permission granted globally
  at build time (`loom/repl/child_host.ts`);
- the tarball: **unpacked into a temp directory and run through its own `bin/loom`** — `--version`, the
  system library read back (18 entries, the checkout's own count, from the unpacked tree), a `--doctor`
  whose RUNTIME row is a real repl exec, `DENO_VERSION` inside it compared with the tree's pin, both
  launchers present AND executable, and a PATH with no `deno` on it, where the launcher must refuse and name
  the version.

## Installing: `install.sh`, two doors

```
curl -fsSL https://downloads.loombot.dev/install.sh | sh                          # compiled (the default)
curl -fsSL https://downloads.loombot.dev/install.sh | LOOM_FLAVOR=bundle sh       # the bundle
```

Both read the version from the bucket's `current` pointer (`LOOM_VERSION` overrides it), download
`SHA256SUMS`, and check EVERY file they downloaded against its OWN line **before anything is written** — for
the bundle that is the `.tar.gz`'s digest, over the bytes that were downloaded. `LOOM_FLAVOR=bundle`:

1. downloads the one tarball and verifies it;
2. reads the pin out of it (`tar -xzOf <file> <top>/DENO_VERSION` — nothing is unpacked yet) and refuses,
   before writing anything, if the machine has no `deno` or a different one;
3. unpacks it into `$LOOM_BUNDLE_DIR/<version>` (default `~/.loom/bundle/<version>`) via a staging
   directory and ONE rename, so the bundle appears complete or not at all;
4. writes `~/.local/bin/loom` and `~/.local/bin/loomd` (`$LOOM_INSTALL_DIR`), two three-line scripts that
   exec the bundle's own `bin/loom`/`bin/loomd`, each by rename. The version check, the `--allow-all` grant
   and the `--no-config` decision live in ONE place — the launcher inside the bundle — so a hand-unpacked
   tarball and an installed one behave identically.

Why `~/.loom/bundle/<version>`: a version's directory is replaced in place, any OTHER version's is left
alone, so a `loomd` that is running keeps running and going back is one `LOOM_VERSION` away. `LOOM_DENO`
names the interpreter to run (the check still applies to what it names).

Nothing about the compiled door changed: unset `LOOM_FLAVOR` and the script does exactly what it did
before, artifact for artifact. macOS on the compiled door still says `brew install loombot-ai/tap/loom`; the
bundle door also accepts macOS, because what it installs is JavaScript and a shell script rather than a
binary for a platform.

## Publishing

1. `.github/workflows/release.yml`, on a `v*` tag: one job per target runs `deno task package --target …`
   and attaches `dist/loom*` to the GitHub Release — which now includes the tarballs, unchanged, because
   the glob already matched them. The PUBLISH job then writes ONE `SHA256SUMS` over everything.
2. `deno task release:r2 --version vX.Y.Z` copies the release's files into the `loom-downloads` bucket
   under `vX.Y.Z/` and moves the `current` pointer LAST. Every file, `SHA256SUMS` and the `.tar.gz`
   included, is re-fetched from the public host and compared.
3. `install.sh` itself is a repository file at the bucket ROOT, published by hand (see its header).

## What is NOT verified here, and where to look first

- **The Homebrew formula** (`github.com/loombot-ai/homebrew-tap`, `Formula/loom.rb`): there is no `brew` on
  the machine this was built on, so nothing about it was run. It installs the compiled pair; if it should
  offer the bundle, it needs the tarball's URL and digest, which are in the release's `SHA256SUMS`.
- **Any platform other than `x86_64-apple-darwin`**: the tarball is built and RUN on this one only. Its
  payload is not platform-specific, and `install.sh`'s bundle door was exercised end to end on macOS against
  a local HTTP fixture; the Linux rows of the matrix are built by CI and nobody here has run them.
- **The INTERACTIVE path of a compiled binary.** `tools/package.ts` verifies `--version`, `--doctor`, a real
  repl exec and a `loomd` boot on every artifact it builds — and every one of those is a path that never
  loads the TUI. A source run and a compiled run can therefore disagree about `loom` alone in a terminal,
  and nothing here would say so. Measured 2026-10-15, after a cycle in the value-import graph
  (`cli/tui.tsx` -> `cli/mod.ts` -> `cli/tui.tsx`) shipped in 0.2.0 through 0.2.4: the source run printed
  the welcome and the frame, and the compiled binary printed **85 bytes** and hung forever at module
  instantiation — no session was created, no output at all, while `--doctor`, task mode and `loomd` stayed
  fine. Breaking the cycle took the same binary to **395 bytes** with the frame. What a check would cost:
  an interactive run needs a pty (`script -q /dev/null <bin>`), so it is a small harness rather than a
  flag. `tests/import_cycle_test.ts` now fails on a VALUE-import cycle anywhere under `loom/`, which is the
  cheap half of it and the half that would have caught this one.
- **GitHub Actions itself**: the workflow change (reading the pin from the file) parses as YAML and its
  `env` context is standard, but it was not run — the first tagged release after this change is the test.
