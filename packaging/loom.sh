#!/bin/sh
# THE LAUNCHER A BUNDLE SHIPS WITH - `<root>/bin/loom` and `<root>/bin/loomd`, and the only shell in the
# shipped path.
#
# WHAT IT IS FOR. `deno task install` writes two ~165-byte launchers into ~/.deno/bin, each running
# `deno run --allow-all --config <checkout>/deno.json <checkout>/main.ts`: that needs the DENO RUNTIME and
# the CHECKOUT on disk, forever. `deno task package` compiles a standalone binary instead, which needs
# neither and costs ~104 MB. This is the middle path (Xiaohu, 2026-10-15): the same two programs, already
# bundled by `deno bundle` (one JavaScript file each, every module and npm package inside it), run by a
# Deno THE USER INSTALLS - built and verified against one version, named once in the repository's
# DENO_VERSION file and shipped beside this script, and runnable on that version or any newer 2.x.
#
# WHY THE VERSION IS CHECKED HERE AND NOT LEFT TO TRUST. A bundle is JavaScript, so a neighbouring Deno
# usually runs it - which is the expensive kind of failure: it works until it does not, and what you get
# back is not "wrong runtime" but a stack trace from inside a bundle nobody can read. That reason supports
# a MAJOR-version bound and nothing tighter: a newer 2.x is ACCEPTED, because semver promises a minor does
# not break and telling somebody on 2.10 to downgrade to 2.9.7 is not defensible; a 3.x is REFUSED,
# because `Deno.*` APIs are removed across majors. DENO_VERSION keeps its meaning - the version a release
# is built and verified against - so it is the floor of the range, `>= 2.9.7, < 3.0`. Nothing is hidden:
# LOOM_DENO names the interpreter to use (and the range still applies to what it names), and
# `deno run --allow-all --no-config <root>/loom.js` runs the bundle with whatever Deno you like.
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
  printf 'loom: %s is empty: it holds the Deno version this bundle is built against, one line, like 2.9.7.\n  Reinstall the bundle (install.sh LOOM_FLAVOR=bundle).\n' "$pin_file" >&2
  exit 1
fi

# THE RULE: every Deno from the pin up to the NEXT MAJOR is accepted, and nothing else is - ">= 2.9.7,
# < 3.0" with the pin this bundle was built against. The arithmetic that decides it is below, once.
#
# WHY A RANGE AND NOT THE PIN EXACTLY (Xiaohu, 2026-10-22: "it cannot be right ... why so strict?"). The
# reason the check exists is real - a bundle is JavaScript, so a neighbouring Deno usually runs it, and
# the failure is a stack trace from inside a bundle nobody can read - but that reason only supports a
# MAJOR bound. Semver promises a minor does not break, so somebody on 2.10 has a fair expectation that
# this runs; telling them to DOWNGRADE to the pin is not something we can defend. A major is different:
# `Deno.*` APIs are removed across majors, which is exactly the half-working bundle this launcher exists
# to prevent. The pin keeps its meaning - what a release is BUILT and verified against - so it is the
# FLOOR of the range, and DENO_VERSION is still the only place the number lives.
#
# NOTHING HERE COMPARES VERSION STRINGS. `2.10.1` sorts BELOW `2.9.7` as a string, so a lexical compare
# would refuse the very upgrade this rule exists to accept - the one bug this change is most likely to
# introduce. Major, minor and patch are compared as NUMBERS, one component at a time. No awk, no sed and
# no sort either: a machine that has just installed Deno may have almost nothing else.
#
# `split_version X.Y.Z` sets v_major/v_minor/v_patch and returns 1 - setting nothing - for anything that
# is not a plain three-part version: `2.9`, `2.9.7-rc.1`, `deno 2.9.7`, an empty string. Refusing is the
# only safe answer for those, because `[ 010 -gt 7 ]` and `$((...))` on a non-number are ERRORS under
# `set -eu`, and an aborted script is a worse sentence than any refusal printed below.
strip_zeros() {
  z=$1
  while [ "${#z}" -gt 1 ]; do
    case $z in
      0*) z=${z#0} ;;
      *) break ;;
    esac
  done
  printf '%s' "$z"
}

split_version() {
  s=$1
  case $s in
    '' | .* | *. | *..* | *[!0-9.]*) return 1 ;;
    *.*.*) ;;
    *) return 1 ;;
  esac
  v_major=${s%%.*}
  s=${s#*.}
  v_minor=${s%%.*}
  v_patch=${s#*.}
  # Four parts (`1.2.3.4`) leave a dot in the patch: not a version we know how to compare.
  case $v_patch in *.*) return 1 ;; esac
  # LEADING ZEROS GO BEFORE THE ARITHMETIC: some shells read `08` as an octal literal and refuse it, and
  # a version component is decimal by definition.
  v_major=$(strip_zeros "$v_major")
  v_minor=$(strip_zeros "$v_minor")
  v_patch=$(strip_zeros "$v_patch")
}

if ! split_version "$want"; then
  printf 'loom: %s holds "%s", which is not a plain X.Y.Z version (like 2.9.7), so which Deno this\n  bundle accepts cannot be worked out. Reinstall the bundle (install.sh LOOM_FLAVOR=bundle).\n' "$pin_file" "$want" >&2
  exit 1
fi
want_major=$v_major
want_minor=$v_minor
want_patch=$v_patch
# `< 3.0` for a 2.x pin: the next major, which is the line `Deno.*` removals live on.
range=">= $want, < $((want_major + 1)).0"

deno_bin=${LOOM_DENO:-deno}
if ! command -v "$deno_bin" >/dev/null 2>&1; then
  if [ -n "${LOOM_DENO:-}" ]; then
    printf 'loom: LOOM_DENO=%s is not an executable file, and this bundle runs on Deno %s.\n' "$LOOM_DENO" "$range" >&2
  else
    printf 'loom: no "deno" on PATH, and this bundle runs on Deno %s - the version it was built and\n  verified with, and every newer 2.x.\n' "$range" >&2
  fi
  printf '  install Deno %s:  curl -fsSL https://deno.land/install.sh | sh -s v%s\n  or name one:      LOOM_DENO=/path/to/deno-%s %s\n' "$want" "$want" "$want" "$name" >&2
  exit 1
fi

# `deno --version` is three lines, the first being `deno 2.9.7 (stable, release, x86_64-apple-darwin)`; no
# awk and no sed, so this works on a machine where almost nothing is installed.
have_line=$("$deno_bin" --version 2>/dev/null | head -n 1) || have_line=""
have=${have_line#deno }
have=${have%% *}

accepted=0
have_major=
if split_version "$have"; then
  have_major=$v_major
  have_minor=$v_minor
  have_patch=$v_patch
  # SAME MAJOR, and not older than the floor: `>= want` and `< want_major + 1`. Numerically, never as text.
  if [ "$have_major" -eq "$want_major" ]; then
    if [ "$have_minor" -gt "$want_minor" ]; then
      accepted=1
    elif [ "$have_minor" -eq "$want_minor" ] && [ "$have_patch" -ge "$want_patch" ]; then
      accepted=1
    fi
  fi
fi

if [ "$accepted" -eq 0 ]; then
  # Three refusals, TOLD APART, because a person needs to know which way to move: a version that could
  # not be read, a newer MAJOR (a 2.x is what the bundle needs), or one older than the floor (upgrade).
  # Every one of them names the RANGE and the version it found, so the answer to "is this my problem or
  # yours" is on screen.
  if [ -z "$have_major" ]; then
    printf 'loom: this bundle runs on Deno %s, and no version could be read out of it:\n  %s --version  ->  %s\n' "$range" "$deno_bin" "${have_line:-nothing at all}" >&2
  elif [ "$have_major" -gt "$want_major" ]; then
    printf 'loom: this bundle runs on Deno %s; %s is %s, a NEWER MAJOR, and `Deno.*` APIs are removed\n  across majors. That is the failure this check exists to prevent, not a taste in versions.\n' "$range" "$deno_bin" "$have" >&2
  else
    printf 'loom: this bundle runs on Deno %s; %s is %s, which is older than that.\n' "$range" "$deno_bin" "$have" >&2
  fi
  printf '  a supported one:               deno upgrade --version %s   (any Deno %s is fine)\n  or install it:                 curl -fsSL https://deno.land/install.sh | sh -s v%s\n  or run another one on purpose:  LOOM_DENO=/path/to/deno-%s %s\n' "$want" "$range" "$want" "${have:-$want}" "$name" >&2
  exit 1
fi


exec "$deno_bin" run --allow-all --no-config "$root/$name.js" "$@"
