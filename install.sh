#!/bin/sh
# loom: one script, no package manager, no root -- and TWO DOORS, picked by LOOM_FLAVOR.
#
# THE TWO DOORS, and why there are two (Xiaohu, 2026-10-15 -- "让用户安装 deno，我们指定版本就好", 走1:
# the pinned Deno plus a bundle, gzipped):
#
#   LOOM_FLAVOR=compiled   THE DEFAULT, and what every existing user already gets. Two standalone
#                          binaries -- `loom` and `loomd` -- that need neither Deno nor a checkout on
#                          the machine. ~104 MB each to download.
#   LOOM_FLAVOR=bundle     ONE .tar.gz holding the same two programs as JavaScript bundles, the files
#                          they read at run time, a launcher and the PINNED Deno version. A few MB,
#                          and it needs that exact Deno version on PATH -- which the launcher refuses
#                          to run without, naming the version and how to get it.
#
# Nothing about the compiled door changed on 2026-10-15: unset LOOM_FLAVOR and this script does exactly
# what it did before, artifact for artifact.
#
# WHAT IT DOES, in this order, and it stops at the first thing that is not true:
#   1. reads the kernel and the machine (`uname -s`, `uname -m`). Both doors accept Linux on x86_64 or
#      aarch64; the BUNDLE door also accepts macOS, because what it installs is a bundle and a shell
#      script rather than a binary for a platform. macOS + the compiled door still says: use Homebrew.
#   2. downloads, from one versioned directory over HTTPS: the release's SHA256SUMS, and then the two
#      binaries (compiled) or the one bundle tarball (bundle).
#   3. checks EACH downloaded file against its OWN line in SHA256SUMS -- for the bundle that is the
#      .tar.gz's digest, over the bytes that were downloaded, before anything is unpacked.
#   4. only then writes anything: the binaries into ~/.local/bin by rename (compiled), or the tarball
#      unpacked into ~/.loom/bundle/<version> plus two two-line launchers in ~/.local/bin (bundle),
#      each of which execs the bundle's own launcher. Every file is at its final path already complete
#      or not at all.
#   5. and, if ~/.local/bin is not on PATH, prints the one line that puts it there.
#
# WHAT A FAILED CHECK DOES: nothing is installed, and it exits non-zero. Every digest is compared
# before the first write, so there is no partial install -- including the case where one file is good
# and the other is not.
#
# WHAT IT CANNOT DO, and no installer of this shape can: SHA256SUMS arrives over TLS from the same
# host as the artifacts, so this catches a truncated download, a corrupted mirror and a file swapped
# on that host -- and it does NOT catch the host itself being compromised, because whoever controls
# the bytes controls the digests. Homebrew's formula has the same limit.
#
# WHAT WE PUBLISH IS THE ONE LINE, and it is one line because that is what people run:
#     curl -fsSL https://downloads.loombot.dev/install.sh | sh
#     curl -fsSL https://downloads.loombot.dev/install.sh | LOOM_FLAVOR=bundle sh
# THE TWO-STEP FORM IS THE SAME SCRIPT, READ FIRST - the thing `curl | sh` cannot give you is a look at
# this file before it runs. It is the careful version of the same install, not a different one, and it
# lives here rather than on the page because the page gets one line per platform:
#     curl -fsSLO https://downloads.loombot.dev/install.sh && less install.sh && sh install.sh
#
# KNOBS (environment, all optional):
#     LOOM_FLAVOR       compiled (default) or bundle -- see the two doors above. Anything else is
#                       refused before a byte is downloaded.
#     LOOM_VERSION      an ESCAPE HATCH: testing, and going back to an older release. Left unset, the
#                       version comes from the bucket's own pointer ($LOOM_BASE_URL/current), which is
#                       what publishing a release moves. The built-in default is only the fallback for
#                       when that pointer cannot be read (t20261010-192247-b1cd).
#     LOOM_BASE_URL     where the release is served       (default: https://downloads.loombot.dev)
#     LOOM_INSTALL_DIR  where the launchers go            (default: $HOME/.local/bin)
#     LOOM_BUNDLE_DIR   where the bundle is unpacked, under $LOOM_BUNDLE_DIR/<version>
#                                                         (default: $HOME/.loom/bundle)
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
flavor="${LOOM_FLAVOR:-compiled}"
install_dir="${LOOM_INSTALL_DIR:-$HOME/.local/bin}"
bundle_root="${LOOM_BUNDLE_DIR:-$HOME/.loom/bundle}"
# The staging directory the bundle is unpacked into, beside its destination so the last step is a
# rename. Empty until the bundle door gets that far, and the trap below has to be able to read it.
staging=""

say() { printf "%s\n" "$*"; }
die() { printf "install.sh: %s\n" "$*" >&2; exit 1; }

case "$flavor" in
  compiled|bundle) ;;
  *) die "LOOM_FLAVOR is '$flavor', and it is 'compiled' (the two standalone binaries) or 'bundle' (the .tar.gz for a machine that already has the pinned Deno). Nothing was downloaded and nothing was installed." ;;
esac

# ---- the platform, first: a refusal here costs no download --------------------------------
os=$(uname -s)
arch=$(uname -m)
target=""
case "$os:$arch" in
  Linux:x86_64|Linux:amd64) target="x86_64-unknown-linux-gnu" ;;
  Linux:aarch64|Linux:arm64) target="aarch64-unknown-linux-gnu" ;;
esac
if [ -z "$target" ] && [ "$flavor" = "bundle" ]; then
  # macOS, and only for the bundle: what this door installs is JavaScript and one sh script, so there
  # is no binary "for a platform" to be missing. The compiled door's answer for a mac is still Homebrew.
  case "$arch" in
    x86_64) target="x86_64-apple-darwin" ;;
    arm64|aarch64) target="aarch64-apple-darwin" ;;
  esac
fi
if [ -z "$target" ]; then
  if [ "$flavor" = "compiled" ] && [ "$os" = "Darwin" ]; then
    die "this installer's compiled door is for Linux and this is $os; on macOS use: brew install loombot-ai/tap/loom -- or the bundle door: LOOM_FLAVOR=bundle sh install.sh"
  fi
  die "no build for $os/$arch: the released Linux targets are x86_64 and aarch64, and the bundle door also ships macOS on x86_64 and arm64"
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
trap 'rm -rf "$tmp"; rm -f "$install_dir/.loom.new" "$install_dir/.loomd.new"; if [ -n "$staging" ]; then rm -rf "$staging"; fi' EXIT HUP INT TERM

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
say "loom $version for $target, $flavor"
say "  from $url_prefix/"

fetch "$url_prefix/SHA256SUMS" "$tmp/SHA256SUMS" || die "could not download $url_prefix/SHA256SUMS"

if [ "$flavor" = "bundle" ]; then
  # ---- the bundle door: ONE file, verified before anything is unpacked ----------------------
  artifact="loom-bundle-${version#v}-$target.tar.gz"
  top="loom-bundle-${version#v}-$target"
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
  # built with and not a copy of it that can go stale -- and `tar -O` writes one member to stdout, so
  # nothing has been unpacked yet. (This is the same order as the binaries above: verify, then write.)
  want_deno=$(tar -xzOf "$tmp/$artifact" "$top/DENO_VERSION" 2>/dev/null | head -n 1 | tr -d ' \t\r')
  case "$want_deno" in
    [0-9]*.[0-9]*.[0-9]*) ;;
    *) die "$artifact does not carry a usable $top/DENO_VERSION (got '$want_deno'): this release does not say which Deno its bundles need, so nothing was installed" ;;
  esac
  if ! command -v deno >/dev/null 2>&1; then
    say "" >&2
    say "  LOOM_FLAVOR=bundle needs Deno $want_deno on PATH, and there is no 'deno' at all." >&2
    say "  install that version:  curl -fsSL https://deno.land/install.sh | sh -s v$want_deno" >&2
    say "  or, if you would rather not install Deno:" >&2
    say "    LOOM_FLAVOR=compiled sh install.sh   # the ~104 MB binaries, which need no Deno" >&2
    die "nothing was installed"
  fi
  have_deno=$(deno --version 2>/dev/null | head -n 1)
  have_deno=${have_deno#deno }
  have_deno=${have_deno%% *}
  if [ "$have_deno" != "$want_deno" ]; then
    say "" >&2
    say "  LOOM_FLAVOR=bundle needs Deno $want_deno and this machine has $have_deno." >&2
    say "  get the pinned one:     deno upgrade --version $want_deno" >&2
    say "  or install it fresh:    curl -fsSL https://deno.land/install.sh | sh -s v$want_deno" >&2
    say "  or take the other door: LOOM_FLAVOR=compiled sh install.sh   # the binaries, no Deno needed" >&2
    die "nothing was installed"
  fi
  say "  deno $have_deno on PATH: the version this bundle is pinned to"

  # ---- unpack beside the destination, then ONE rename ---------------------------------------
  mkdir -p "$bundle_root" || die "could not create $bundle_root"
  staging="$bundle_root/.${version#v}.$$"
  rm -rf "$staging"
  mkdir -p "$staging" || die "could not create $staging"
  tar -xzf "$tmp/$artifact" -C "$staging" || die "$artifact did not unpack: nothing was installed"
  [ -x "$staging/$top/bin/loom" ] || die "the unpacked bundle has no executable bin/loom: nothing was installed"
  # THIS version's directory is replaced; any OTHER version's is left alone, so a loomd that is
  # running keeps running, and going back is one LOOM_VERSION away.
  rm -rf "$bundle_root/${version#v}"
  mv "$staging/$top" "$bundle_root/${version#v}" || die "could not move the bundle into $bundle_root/${version#v}"
  rmdir "$staging" 2>/dev/null || true
  staging=""
  say "  unpacked   $bundle_root/${version#v}"

  # ---- the launchers, by rename, like the binaries above ------------------------------------
  # Two lines each, and the logic lives in the bundle: one copy of it, whether you run bin/loom from
  # the unpacked tarball or the launcher this puts on your PATH.
  mkdir -p "$install_dir" || die "could not create $install_dir"
  for name in loom loomd; do
    {
      printf '#!/bin/sh\n'
      printf '# install.sh %s: the bundle is in %s, and its launcher decides which Deno runs it.\n' "$version" "$bundle_root/${version#v}"
      printf 'exec "%s" "$@"\n' "$bundle_root/${version#v}/bin/$name"
    } > "$install_dir/.$name.new" || die "could not write into $install_dir"
    chmod 0755 "$install_dir/.$name.new"
    mv -f "$install_dir/.$name.new" "$install_dir/$name"
  done
else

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

# ---- the system library, written ONCE, here, BESIDE THE BINARY ------------------------------
# A compiled loom carries its system library INSIDE the binary, and an embedded file can be opened only by
# that binary's own Deno: every other process - a repl child's `read`, the file viewer, the task board -
# gets NotFound or Module not found for it. So the tree has to exist on disk as ordinary files, and the only
# questions are WHO writes it and WHERE.
#
# WHO: the binary, because it is the one thing that knows which tree it carries and what version it is. This
# line says WHEN - at install, once - instead of leaving every process that starts to decide whether its own
# copy is still current.
#
# WHERE: the binary decides that too, from where it now IS. It was just put in a `bin` directory, so the
# tree goes to that prefix's share directory ($install_dir/../share/loom/<version>): not $HOME, which may be
# read-only, absent, or somewhere else entirely; not $install_dir, which holds executables; and not a temp
# directory, which loom's own next start would sweep away. The installer computing the path instead would be
# a second copy of the rule, and the two would drift.
#
# A FAILURE HERE FAILS THE INSTALL (Xiaohu, 2026-10-21), and it is one that cannot normally happen - and that
# question is the one that settled it: if the prefix were unwritable, how did the binary just get written into
# it? There is no fallback any more either: no run copies this tree, anywhere, so a prefix that will not take
# it is an install that did not finish rather than one with a worse system library.
if "$install_dir/loom" --install-system-library; then :; else
  say "  ERROR: the system library was NOT written beside the binary (see above)." >&2
  say "         loom writes that tree once, here; a run only reads it. Nothing it starts - a repl's read of a" >&2
  say "         library entry, the file viewer, the task board - can open it until the prefix takes it." >&2
  exit 1
fi
fi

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
if [ "$flavor" = "bundle" ]; then
  say "  the bundle is $bundle_root/${version#v}, and it runs on Deno $want_deno (the version it is pinned to)"
fi
say "  loom --version    what was installed"
say "  loom              a conversation, in the directory you are in"
