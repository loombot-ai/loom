#!/bin/sh
# loom: one script, no package manager, no root, and ONE command.
#
# WHAT IT INSTALLS, and it is one thing: a bundle - `loom` and `loombot` as JavaScript bundles, the files
# they read at run time, the sh launcher that runs them, and the Deno version this release was built and
# verified against. A few MB, and it runs on any machine that has that Deno.
#
# DENO COMES WITH IT, PINNED. loom cannot run without a Deno CLI (every repl is a child process), so this
# script does not ask the user to go and find one: it downloads the EXACT version the release's bundles were
# built with, from `https://dl.deno.land/release/v<version>/deno-<target>.zip`, checks the digest Deno
# publishes beside it, and unpacks it to `$LOOM_DENO_DIR/<version>/deno` (default
# `~/.loom/deno/<version>/deno`). The launchers it writes name that file, so an installed loom keeps
# running the runtime it was verified on however the machine's PATH changes afterwards.
#
# WHY THAT URL AND NOT `https://deno.land/install.sh`: that script takes NO version argument - it reads
# `dl.deno.land/release-latest.txt` and installs whatever is newest - so it cannot honour a pin, which is
# the whole point of shipping one. The versioned zip path is what it resolves to, one level down.
#
# WHAT IT DOES, in this order, and it stops at the first thing that is not true:
#   1. reads the kernel and the machine (`uname -s`, `uname -m`). Linux and macOS on x86_64 or aarch64;
#      those are the four platforms Deno publishes a zip for, so they are exactly where this can run.
#      Nothing is downloaded before this check.
#   2. downloads, from one versioned directory over HTTPS: the release's SHA256SUMS and the one bundle
#      tarball, and checks the tarball against its OWN line in SHA256SUMS.
#   3. reads the pinned Deno version OUT of the verified tarball (`tar -xzO`, nothing unpacked yet), then
#      decides about the runtime: if `deno` on PATH is already exactly that version, it is used and nothing
#      more is downloaded; otherwise the pinned one is downloaded and its digest checked too.
#   4. ONLY THEN writes anything, each piece complete or not at all: the pinned Deno by rename into
#      `$LOOM_DENO_DIR/<version>/`, the tarball unpacked into `$LOOM_BUNDLE_DIR/<version>` through a
#      staging directory and ONE rename, and `loom`/`loombot` into `$LOOM_INSTALL_DIR` by rename.
#   5. and, if `$LOOM_INSTALL_DIR` is not on PATH, prints the one line that puts it there.
#
# WHAT A FAILED CHECK DOES: nothing is installed, and it exits non-zero. Every digest is compared before
# the first write, so there is no partial install - including a machine whose bundle verifies and whose
# Deno download does not.
#
# WHAT IT CANNOT DO, and no installer of this shape can: SHA256SUMS arrives over TLS from the same host as
# the artifact, so this catches a truncated download, a corrupted mirror and a file swapped on that host -
# and it does NOT catch the host itself being compromised, because whoever controls the bytes controls the
# digests. Homebrew's formula has the same limit.
#
# WHAT WE PUBLISH IS THE ONE LINE, and it is one line because that is what people run:
#     curl -fsSL https://downloads.loombot.dev/install.sh | sh
# THE TWO-STEP FORM IS THE SAME SCRIPT, READ FIRST - the thing `curl | sh` cannot give you is a look at
# this file before it runs. It is the careful version of the same install, not a different one:
#     curl -fsSLO https://downloads.loombot.dev/install.sh && less install.sh && sh install.sh
#
# KNOBS (environment, all optional):
#     LOOM_VERSION      an ESCAPE HATCH: testing, and going back to an older release. Left unset, the
#                       version comes from the bucket's own pointer ($LOOM_BASE_URL/current), which is
#                       what publishing a release moves. The built-in default is only the fallback for
#                       when that pointer cannot be read.
#     LOOM_BASE_URL     where the release is served       (default: https://downloads.loombot.dev)
#     LOOM_INSTALL_DIR  where the launchers go            (default: $HOME/.local/bin)
#     LOOM_BUNDLE_DIR   where the bundle is unpacked, under $LOOM_BUNDLE_DIR/<version>
#                                                         (default: $HOME/.loom/bundle)
#     LOOM_DENO_DIR     where the pinned Deno is unpacked, under $LOOM_DENO_DIR/<version>
#                                                         (default: $HOME/.loom/deno)
#     LOOM_DENO         a Deno to use INSTEAD of the one this script provides. It is passed through to the
#                       launcher, which still refuses a version outside the range the release was built for.
#
# PUBLISHING THIS FILE. It is served at the version-INDEPENDENT key `install.sh` at the bucket root, so an
# installer of any age reads the release the `current` pointer names. `deno task release:r2` publishes it
# from the checkout whose deno.json names that version - the tagged tree, in the release workflow - before
# it moves the pointer, and refuses when the checkout is another version's (2026-12-27: v0.4.1 shipped
# with the bucket still serving the `loomd` script, so a fresh install got a launcher pointing at a file
# the bundle no longer has). By hand, for a fix between releases, and only the bytes that were reviewed:
#     npx wrangler r2 object put loom-downloads/install.sh --file install.sh --remote
# `--remote` is not optional: without it wrangler writes to its LOCAL simulated bucket and still
# prints "Upload complete", and a read-back through wrangler then hits the same mock.

set -eu

base="${LOOM_BASE_URL:-https://downloads.loombot.dev}"
[ -n "${HOME:-}" ] || { printf "%s\n" "install.sh: HOME is not set" >&2; exit 1; }
install_dir="${LOOM_INSTALL_DIR:-$HOME/.local/bin}"
bundle_root="${LOOM_BUNDLE_DIR:-$HOME/.loom/bundle}"
deno_root="${LOOM_DENO_DIR:-$HOME/.loom/deno}"
# The staging directory the bundle is unpacked into, beside its destination so the last step is a
# rename. Empty until this gets that far, and the trap below has to be able to read it.
staging=""
# The Deno this install will run on, once it is known: a path, and the directory the launchers put in front
# of PATH. Empty means "whatever `deno` the launcher finds on PATH", which is only true when the machine
# already has exactly the pin.
deno_bin=""
deno_dir=""

say() { printf "%s\n" "$*"; }
die() { printf "install.sh: %s\n" "$*" >&2; exit 1; }

# ---- the platform, first: a refusal here costs no download --------------------------------
# ONE thing about this machine matters: which Deno zip is for it. The bundle itself is JavaScript and one
# sh script, so there is no "build for a platform" to be missing.
os=$(uname -s)
arch=$(uname -m)
target=""
case "$os:$arch" in
  Linux:x86_64|Linux:amd64) target="x86_64-unknown-linux-gnu" ;;
  Linux:aarch64|Linux:arm64) target="aarch64-unknown-linux-gnu" ;;
  Darwin:x86_64) target="x86_64-apple-darwin" ;;
  Darwin:arm64|Darwin:aarch64) target="aarch64-apple-darwin" ;;
esac
if [ -z "$target" ]; then
  die "loom runs wherever Deno runs, and this installer knows Linux (x86_64, aarch64) and macOS (Intel, Apple silicon). This machine is $os/$arch. Nothing was downloaded and nothing was installed."
fi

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
trap 'rm -rf "$tmp"; rm -f "$install_dir/.loom.new" "$install_dir/.loombot.new"; if [ -n "$staging" ]; then rm -rf "$staging"; fi' EXIT HUP INT TERM

# ---- WHICH RELEASE: the escape hatch, else the bucket's pointer, else the built-in default ----------
# THE POINTER IS HOW A NEW RELEASE REACHES AN OLD INSTALLER. The bucket root
# carries a version-independent plain-text object, `current`, holding one line: the release to install.
# Publishing moves that pointer LAST, after the artifacts are up -- so a reader sees either the old
# version with its files there, or the new one with its files there, never a pointer at an empty
# directory.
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
say "loom $version for $os/$arch"
say "  from $url_prefix/"

fetch "$url_prefix/SHA256SUMS" "$tmp/SHA256SUMS" || die "could not download $url_prefix/SHA256SUMS"

# ---- the one artifact, verified before anything is unpacked --------------------------------
artifact="loom-bundle-${version#v}.tar.gz"
top="loom-bundle-${version#v}"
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

# ---- the pinned runtime, read OUT of the verified tarball, before anything is written -----
# The pin travels INSIDE the file, so what is checked here is the number the released bundles were
# built and verified with and not a copy of it that can go stale -- and `tar -O` writes one member to
# stdout, so nothing has been unpacked yet.
want_deno=$(tar -xzOf "$tmp/$artifact" "$top/DENO_VERSION" 2>/dev/null | head -n 1 | tr -d ' \t\r')
case "$want_deno" in
  [0-9]*.[0-9]*.[0-9]*) ;;
  *) die "$artifact does not carry a usable $top/DENO_VERSION (got '$want_deno'): this release does not say which Deno its bundles need, so nothing was installed" ;;
esac

# THE RUNTIME THIS INSTALL WILL USE. A `deno` on PATH that is EXACTLY the pin is used as it is - that is the
# one case where nothing has to be downloaded, and it is a comparison against a number this script already
# read, not the launcher's version RANGE (that policy lives in one place, inside the bundle). Anything else -
# older, newer, or missing - gets the pinned one, unpacked under $deno_root/$want_deno. A newer Deno on the
# machine is NOT an argument for using it and NOT a reason to refuse: the release was built and verified on
# this one, and the pinned copy is what makes that true tomorrow as well.
use_machine_deno=no
if [ -n "${LOOM_DENO:-}" ]; then
  say "  LOOM_DENO is set, so the launcher will use $LOOM_DENO and this script will not provide a Deno"
  say "    (the release was built and verified on Deno $want_deno, and the launcher refuses anything outside its range)"
elif command -v deno >/dev/null 2>&1; then
  have=$(deno --version 2>/dev/null | head -n 1)
  have=${have#deno }
  have=${have%% *}
  if [ "$have" = "$want_deno" ]; then
    use_machine_deno=yes
    say "  deno $have on PATH: the version this release is pinned to"
  else
    say "  deno ${have:-?} on PATH, and this release is pinned to $want_deno: installing the pinned one"
  fi
else
  say "  no deno on PATH: installing the pinned one, Deno $want_deno"
fi

if [ "$use_machine_deno" = "no" ] && [ -z "${LOOM_DENO:-}" ]; then
  # A PINNED COPY ALREADY HERE IS ASKED WHAT IT IS, and a 40 MB download is skipped if it answers right.
  # That is not trust in a file written earlier: it is the same question the launcher asks at every start.
  deno_dir="$deno_root/$want_deno"
  deno_bin="$deno_dir/deno"
  have_pinned=no
  if [ -x "$deno_bin" ]; then
    pv=$("$deno_bin" --version 2>/dev/null | head -n 1)
    pv=${pv#deno }
    pv=${pv%% *}
    [ "$pv" = "$want_deno" ] && have_pinned=yes
  fi

  if [ "$have_pinned" = "yes" ]; then
    say "  pinned Deno   $deno_bin (already installed)"
  else
    deno_url="https://dl.deno.land/release/v$want_deno/deno-$target.zip"
    command -v unzip >/dev/null 2>&1 ||
      die "unzip is not on PATH, and it is needed to unpack the pinned Deno $want_deno from $deno_url. Install unzip and run this again. Nothing was installed."
    fetch "$deno_url" "$tmp/deno.zip" || die "could not download $deno_url - nothing was installed"
    # DENO'S OWN DIGEST, published beside every release file, checked against the bytes we got.
    fetch "$deno_url.sha256sum" "$tmp/deno.sha256" ||
      die "could not download $deno_url.sha256sum, so the runtime cannot be verified. Nothing was installed."
    want_sum=$(awk '{ print $1; exit }' "$tmp/deno.sha256")
    got_sum=$(digest "$tmp/deno.zip")
    if [ -z "$want_sum" ] || [ "$want_sum" != "$got_sum" ]; then
      say "" >&2
      say "  $deno_url" >&2
      say "    expected sha256  ${want_sum:-(none published)}" >&2
      say "    downloaded       $got_sum" >&2
      die "checksum mismatch on the Deno download. Nothing was installed."
    fi
    say "  deno-$target.zip"
    say "    sha256 ok  $got_sum"
    # Unpacked in the temporary directory first: a partly-unpacked runtime must never appear under its
    # final name.
    rm -rf "$tmp/unzip"
    mkdir -p "$tmp/unzip"
    unzip -q "$tmp/deno.zip" -d "$tmp/unzip" ||
      die "deno-$target.zip did not unpack: nothing was installed"
    [ -f "$tmp/unzip/deno" ] || die "deno-$target.zip holds no 'deno' file: nothing was installed"
    mkdir -p "$deno_dir" || die "could not create $deno_dir"
    cp "$tmp/unzip/deno" "$deno_dir/.deno.new" || die "could not write into $deno_dir"
    chmod 0755 "$deno_dir/.deno.new"
    mv -f "$deno_dir/.deno.new" "$deno_bin" || die "could not move the Deno into $deno_dir"
    say "  pinned Deno   $deno_bin"
  fi
fi

mkdir -p "$bundle_root" || die "could not create $bundle_root"
staging="$bundle_root/.${version#v}.$$"
rm -rf "$staging"
mkdir -p "$staging" || die "could not create $staging"
tar -xzf "$tmp/$artifact" -C "$staging" || die "$artifact did not unpack: nothing was installed"
[ -x "$staging/$top/bin/loom" ] || die "the unpacked bundle has no executable bin/loom: nothing was installed"
# THIS version's directory is replaced; any OTHER version's is left alone, so a loombot that is
# running keeps running, and going back is one LOOM_VERSION away.
rm -rf "$bundle_root/${version#v}"
mv "$staging/$top" "$bundle_root/${version#v}" || die "could not move the bundle into $bundle_root/${version#v}"
rmdir "$staging" 2>/dev/null || true
staging=""
installed="$bundle_root/${version#v}"
say "  unpacked      $installed"

# ---- the launchers, by rename -------------------------------------------------------------
# The logic lives in the bundle: one copy of it, whether you run bin/loom from the unpacked tarball or the
# launcher this puts on your PATH. What this adds is WHERE the runtime is, in the one place the bundle's
# launcher looks for it (LOOM_DENO) - so an installed loom does not quietly change runtime the day the
# user's PATH does.
mkdir -p "$install_dir" || die "could not create $install_dir"
for name in loom loombot; do
  {
    printf '#!/bin/sh\n'
    printf '# install.sh %s: the bundle is in %s, and its launcher decides which Deno runs it.\n' "$version" "$installed"
    if [ -n "$deno_bin" ]; then
      printf 'LOOM_DENO=%s\n' "$(printf "'%s'" "$deno_bin")"
      printf 'export LOOM_DENO\n'
    fi
    printf 'exec "%s" "$@"\n' "$installed/bin/$name"
  } > "$install_dir/.$name.new" || die "could not write into $install_dir"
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
say "loom $version installed: $install_dir/loom and $install_dir/loombot"
say "  the bundle is $installed, and it runs on Deno $want_deno (the version it is pinned to)"
if [ -n "$deno_bin" ]; then
  say "  that Deno is $deno_bin, named by the launchers, so it is used whatever your PATH says"
fi
say "  loom --version    what was installed"
say "  loom              a conversation, in the directory you are in"