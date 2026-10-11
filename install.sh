#!/bin/sh
# loom on Linux: one script, no package manager, no root.
#
# WHAT IT DOES, in this order, and it stops at the first thing that is not true:
#   1. reads the kernel and the machine (`uname -s`, `uname -m`) and accepts only Linux on
#      x86_64 or aarch64. macOS has Homebrew; a target we did not build is one we cannot hand you.
#   2. downloads the two binaries for that target -- `loom` and `loomd`, the same pair the
#      Homebrew formula installs -- plus the release's SHA256SUMS, from one versioned directory
#      over HTTPS.
#   3. checks EACH binary against its own line in SHA256SUMS.
#   4. only then writes them into ~/.local/bin (created if missing), each by a rename, so a file
#      is at its final path already complete or not at all.
#   5. and, if ~/.local/bin is not on PATH, prints the one line that puts it there.
#
# WHAT A FAILED CHECK DOES: nothing is installed, and it exits non-zero. The digests of both
# binaries are compared before the first write, so there is no partial install -- including the
# case where one binary is good and the other is not.
#
# WHAT IT CANNOT DO, and no installer of this shape can: SHA256SUMS arrives over TLS from the same
# host as the binaries, so this catches a truncated download, a corrupted mirror and a file swapped
# on that host -- and it does NOT catch the host itself being compromised, because whoever controls
# the bytes controls the digests. Homebrew's formula has the same limit.
#
# WHAT WE PUBLISH IS THE ONE LINE, and it is one line because that is what people run:
#     curl -fsSL https://downloads.loombot.dev/install.sh | sh
# THE TWO-STEP FORM IS THE SAME SCRIPT, READ FIRST - the thing `curl | sh` cannot give you is a look at
# this file before it runs. It is the careful version of the same install, not a different one, and it
# lives here rather than on the page because the page gets one line per platform:
#     curl -fsSLO https://downloads.loombot.dev/install.sh && less install.sh && sh install.sh
#
# KNOBS (environment, all optional):
#     LOOM_VERSION      an ESCAPE HATCH: testing, and going back to an older release. Left unset, the
#                       version comes from the bucket's own pointer ($LOOM_BASE_URL/current), which is
#                       what publishing a release moves. The built-in default is only the fallback for
#                       when that pointer cannot be read (t20261010-192247-b1cd).
#     LOOM_BASE_URL     where the release is served       (default: https://downloads.loombot.dev)
#     LOOM_INSTALL_DIR  where the binaries are installed  (default: $HOME/.local/bin)
#
# PUBLISHING THIS FILE. It is served at the version-INDEPENDENT key
# https://downloads.loombot.dev/install.sh -- the root of the `loom-downloads` R2 bucket, while the
# artifacts it fetches live under v<version>/. Change it here, in the repository, and publish the
# bytes that were reviewed:
#     npx wrangler r2 object put loom-downloads/install.sh --file install.sh --remote
# `--remote` is not optional: without it wrangler writes to its LOCAL simulated bucket and still
# prints "Upload complete", and a read-back through wrangler then hits the same mock.

set -eu

base="${LOOM_BASE_URL:-https://downloads.loombot.dev}"
[ -n "${HOME:-}" ] || { printf "%s\n" "install.sh: HOME is not set" >&2; exit 1; }
install_dir="${LOOM_INSTALL_DIR:-$HOME/.local/bin}"

say() { printf "%s\n" "$*"; }
die() { printf "install.sh: %s\n" "$*" >&2; exit 1; }

# ---- the platform, first: a refusal here costs no download --------------------------------
os=$(uname -s)
[ "$os" = "Linux" ] || die "this installer is for Linux and this is $os; on macOS use: brew install loombot-ai/tap/loom"

arch=$(uname -m)
case "$arch" in
  x86_64|amd64) target="x86_64-unknown-linux-gnu" ;;
  aarch64|arm64) target="aarch64-unknown-linux-gnu" ;;
  *) die "no build for Linux/$arch: the released Linux targets are x86_64 and aarch64" ;;
esac

# ---- how to fetch, and how to digest, using what is already there --------------------------
if command -v curl >/dev/null 2>&1; then
  fetch() { curl -fsSL -o "$2" "$1"; }
elif command -v wget >/dev/null 2>&1; then
  fetch() { wget -q -O "$2" "$1"; }
else
  die "neither curl nor wget is on PATH: one of them is needed to download the release"
fi

if command -v sha256sum >/dev/null 2>&1; then
  digest() { sha256sum "$1" | cut -d" " -f1; }
elif command -v shasum >/dev/null 2>&1; then
  digest() { shasum -a 256 "$1" | cut -d" " -f1; }
elif command -v openssl >/dev/null 2>&1; then
  digest() { openssl dgst -sha256 "$1" | awk '{ print $NF }'; }
else
  die "no sha256 tool on PATH (sha256sum, shasum, openssl): the download cannot be checked, so nothing is installed"
fi

tmp=$(mktemp -d) || die "could not create a temporary directory"
trap 'rm -rf "$tmp"; rm -f "$install_dir/.loom.new" "$install_dir/.loomd.new"' EXIT HUP INT TERM

# ---- WHICH RELEASE: the escape hatch, else the bucket's pointer, else the built-in default ----------
# THE POINTER IS HOW A NEW RELEASE REACHES AN OLD INSTALLER (t20261010-192247-b1cd). The bucket root
# carries a version-independent plain-text object, `current`, holding one line: the release to install.
# Publishing moves that pointer LAST, after the artifacts are up -- so a reader sees either the old
# version with its files there, or the new one with its files there, never a pointer at an empty
# directory. Before this, the default below was the only place the version lived, and a release that
# forgot to edit it handed every new Linux user the OLD version, silently.
#
# NOTHING HERE IS ALLOWED TO FAIL, and that is why it does not use `fetch` directly: a bucket with no
# pointer yet (404), an empty body, a proxy's HTML error page, a body that is not a version -- every one
# of them falls back to the built-in default with one line of explanation. An installer that REFUSES to
# run because a convenience pointer is missing would be worse than one that installs the version it was
# published with. Plain text and not JSON on purpose: a parser is one more way to fail.
FALLBACK_VERSION="v0.1.0"
if [ -n "${LOOM_VERSION:-}" ]; then
  version="$LOOM_VERSION"
else
  pointed=""
  if fetch "$base/current" "$tmp/current" 2>/dev/null; then
    pointed=$(head -n 1 "$tmp/current" | tr -d " \t\r\n")
  fi
  case "$pointed" in
    v[0-9]*.[0-9]*.[0-9]*) version="$pointed" ;;
    *)
      say "install.sh: no usable version pointer at $base/current, using $FALLBACK_VERSION"
      version="$FALLBACK_VERSION"
      ;;
  esac
fi
# The release directory is always v<version>, whatever form LOOM_VERSION was given in.
case "$version" in v*) ;; *) version="v$version" ;; esac

url_prefix="$base/$version"
say "loom $version for $target"
say "  from $url_prefix/"

fetch "$url_prefix/SHA256SUMS" "$tmp/SHA256SUMS" || die "could not download $url_prefix/SHA256SUMS"

# ---- every digest is checked BEFORE anything is written to $install_dir --------------------
for name in loom loomd; do
  artifact="$name-${version#v}-$target"
  fetch "$url_prefix/$artifact" "$tmp/$artifact" || die "could not download $url_prefix/$artifact"
  expected=$(awk -v want="$artifact" '{ n = $2; sub(/^\*/, "", n); if (n == want) { print $1; exit } }' "$tmp/SHA256SUMS")
  [ -n "$expected" ] || die "$artifact is not listed in SHA256SUMS: nothing is installed"
  actual=$(digest "$tmp/$artifact")
  if [ "$actual" != "$expected" ]; then
    say "" >&2
    say "  $artifact" >&2
    say "    expected sha256  $expected" >&2
    say "    downloaded       $actual" >&2
    die "checksum mismatch: this file is not the one the release published. Nothing was installed."
  fi
  say "  $artifact"
  say "    sha256 ok  $actual"
done

# ---- install, by rename, so each file appears complete or not at all -----------------------
mkdir -p "$install_dir" || die "could not create $install_dir"
for name in loom loomd; do
  artifact="$name-${version#v}-$target"
  cp "$tmp/$artifact" "$install_dir/.$name.new" || die "could not write into $install_dir"
  chmod 0755 "$install_dir/.$name.new"
  mv -f "$install_dir/.$name.new" "$install_dir/$name"
done

case ":$PATH:" in
  *":$install_dir:"*) ;;
  *)
    say ""
    say "NOTE: $install_dir is not on your PATH, so the shell will not find 'loom' yet. Add it:"
    say ""
    say "    export PATH=\"$install_dir:\$PATH\""
    say ""
    say "...and put that line in ~/.profile (or ~/.bashrc / ~/.zshrc) to keep it."
    ;;
esac

say ""
say "loom $version installed: $install_dir/loom and $install_dir/loomd"
say "  loom --version    what was installed"
say "  loom              a conversation, in the directory you are in"
