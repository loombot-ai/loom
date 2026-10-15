#!/bin/sh
# THE LAUNCHER A BUNDLE SHIPS WITH - `<root>/bin/loom` and `<root>/bin/loomd`, and the only shell in the
# shipped path.
#
# WHAT IT IS FOR. `deno task install` writes two ~165-byte launchers into ~/.deno/bin, each running
# `deno run --allow-all --config <checkout>/deno.json <checkout>/main.ts`: that needs the DENO RUNTIME and
# the CHECKOUT on disk, forever. `deno task package` compiles a standalone binary instead, which needs
# neither and costs ~104 MB. This is the middle path (Xiaohu, 2026-10-15): the same two programs, already
# bundled by `deno bundle` (one JavaScript file each, every module and npm package inside it), run by a
# Deno THE USER INSTALLS - pinned to one version, named once in the repository's DENO_VERSION file and
# shipped beside this script.
#
# WHY THE VERSION IS CHECKED HERE AND NOT LEFT TO TRUST. A bundle is JavaScript, so a neighbouring Deno
# usually runs it - which is the expensive kind of failure: it works until it does not, and what you get
# back is not "wrong runtime" but a stack trace from inside a bundle nobody can read. loom is developed,
# released and RUN against one runtime, so the launcher refuses any other and says how to get that one.
# Nothing is hidden: LOOM_DENO names the interpreter to use (and the version check still applies to it),
# and `deno run --allow-all --no-config <root>/loom.js` runs the bundle with whatever Deno you like.
#
# WHY `--no-config`. `deno run` DISCOVERS a deno.json by walking up from the CURRENT DIRECTORY, and a bundle
# has no specifier left to resolve, so a config can only do harm - a lockfile in the user's own project can
# fail the launch of a program that imports nothing, with "the lockfile is out of date". The bundle is
# launched with config discovery switched off, and the grant is `--allow-all`: the same one the checkout
# launcher passes and the same one a compiled artifact bakes in at build time, so all three doors have the
# same posture. (A narrower release is a real proposal, not something one door may decide alone.)
#
# WHERE THINGS ARE. `<root>` is the directory above this one: `loom.js`, `loomd.js`, DENO_VERSION, and the
# files the bundle reads at run time at the paths it expects (`loom/library`, `loom/worker/compactor.md`,
# `loom/repl/js_repl.js` - tools/package.ts RUNTIME_FILES). One file serves both programs: the program is
# the name it was invoked as. An installed launcher in ~/.local/bin or ~/.deno/bin is two lines that exec
# this one by absolute path - `install.sh` writes it that way, so there is ONE copy of the logic below.

set -eu

# WHICH PROGRAM: the name this was invoked as, taken from $0 BEFORE any symlink is followed (so a link
# called `loomd` runs loomd, whatever it points at).
name=${0##*/}
case $name in
  loom|loomd) ;;
  *)
    printf 'loom: this launcher was invoked as "%s", and it runs the two programs it ships: loom and loomd.\n  Call it by one of those names (a symlink called "loom" or "loomd" is fine), or run the bundle\n  directly:  deno run --allow-all --no-config <root>/<name>.js\n' "$name" >&2
    exit 2
    ;;
esac

# WHICH DIRECTORY: the one above this file, with symlinks resolved first so `ln -s` into a PATH directory
# works. `readlink` is not POSIX but every platform we ship for has it (macOS and Linux); the loop stops
# after 40 hops so a link cycle is a refusal rather than a hang. The `cd` is inside a subshell, so the
# CALLER's working directory - which is loom's workdir - is untouched.
self=$0
hops=0
while [ -L "$self" ] && [ "$hops" -lt 40 ]; do
  link=$(readlink "$self") || break
  case $link in
    /*) self=$link ;;
    *) self=$(dirname "$self")/$link ;;
  esac
  hops=$((hops + 1))
done
if [ "$hops" -ge 40 ]; then
  printf 'loom: %s is a symlink chain 40 deep: refusing to guess where the bundle is.\n' "$0" >&2
  exit 2
fi
root=$(CDPATH= cd -- "$(dirname -- "$self")/.." && pwd)

pin_file=$root/DENO_VERSION
if [ ! -f "$pin_file" ]; then
  printf 'loom: %s is missing, so the Deno version this bundle needs cannot be checked.\n  This unpacked bundle is incomplete: unpack the tarball again, or reinstall it with install.sh\n  (LOOM_FLAVOR=bundle), which is the path that ships a bundle with its DENO_VERSION in it.\n' "$pin_file" >&2
  exit 1
fi
want=$(head -n 1 "$pin_file" | tr -d ' \t\r')
if [ -z "$want" ]; then
  printf 'loom: %s is empty: it holds the Deno version this bundle is pinned to, one line, like 2.9.7.\n  Reinstall the bundle (install.sh LOOM_FLAVOR=bundle).\n' "$pin_file" >&2
  exit 1
fi

deno_bin=${LOOM_DENO:-deno}
if ! command -v "$deno_bin" >/dev/null 2>&1; then
  if [ -n "${LOOM_DENO:-}" ]; then
    printf 'loom: LOOM_DENO=%s is not an executable file, and this bundle runs on Deno %s.\n' "$LOOM_DENO" "$want" >&2
  else
    printf 'loom: no "deno" on PATH, and this bundle runs on Deno %s, the version it was built and released with.\n' "$want" >&2
  fi
  printf '  install Deno %s:  curl -fsSL https://deno.land/install.sh | sh -s v%s\n  or name one:      LOOM_DENO=/path/to/deno-%s %s\n' "$want" "$want" "$want" "$name" >&2
  exit 1
fi

# `deno --version` is three lines, the first being `deno 2.9.7 (stable, release, x86_64-apple-darwin)`; no
# awk and no sed, so this works on a machine where almost nothing is installed.
have_line=$("$deno_bin" --version 2>/dev/null | head -n 1) || have_line=""
have=${have_line#deno }
have=${have%% *}
if [ "$have" != "$want" ]; then
  printf 'loom: this bundle runs on Deno %s, the version it was built and released with;\n  %s is %s.\n' "$want" "${deno_bin}" "${have_line:-nothing at all}" >&2
  printf '  get the pinned one:            deno upgrade --version %s\n  or install it:                 curl -fsSL https://deno.land/install.sh | sh -s v%s\n  or run another one on purpose:  LOOM_DENO=/path/to/deno-%s %s\n' "$want" "$want" "$have" "$name" >&2
  exit 1
fi

exec "$deno_bin" run --allow-all --no-config "$root/$name.js" "$@"
