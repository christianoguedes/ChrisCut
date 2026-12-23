#!/bin/sh
# ChrisCut installer for macOS (Apple Silicon) and Ubuntu.
#
#   macOS:   curl -fsSL https://raw.githubusercontent.com/christianoguedes/ChrisCut/main/install.sh | sh
#   Ubuntu:  wget -qO- https://raw.githubusercontent.com/christianoguedes/ChrisCut/main/install.sh | sh
#
# macOS: downloads the app (.zip) and puts it in /Applications. A file downloaded here carries
#   no quarantine mark, so macOS opens the app without the warning the .dmg downloaded by a
#   browser gets (the app is signed ad hoc, not notarized by Apple).
# Ubuntu: downloads the .deb and installs it with apt (it asks for your password: sudo).
#
# Running it again installs the newest version over the one that is there: projects and
# settings are kept.
#
# Options, after "| sh -s --":
#   --version X.Y.Z   that version instead of the newest
#   --dir <folder>    macOS: where ChrisCut.app goes (default /Applications, else ~/Applications)
#   --no-open         macOS: do not open the app at the end
#   --uninstall       remove the app (projects and settings stay)
#
# For tests and drafts: CHRISCUT_INSTALL_FILE (a .zip or .deb already on disk, nothing is
# downloaded) and CHRISCUT_RELEASES (another base address in the place of the releases page).
# Plain ASCII on purpose: macOS's sh reads a byte above 127 right after a variable as part of its
# name (test/install-script.test.ts checks).
set -eu

REPO_URL="https://github.com/christianoguedes/ChrisCut"
RELEASES="${CHRISCUT_RELEASES:-$REPO_URL/releases}"
TERMS_URL="$REPO_URL/blob/main/assets/terms/terms.txt"
# The Ubuntu the package is made for and tested on.
UBUNTU_SUPPORTED=26

say() { printf '%s\n' "$*"; }
warn() { printf 'warning: %s\n' "$*" >&2; }
fail() {
  printf 'error: %s\n' "$*" >&2
  exit 1
}
has() { command -v "$1" >/dev/null 2>&1; }
usage() {
  say "Installs ChrisCut on macOS (Apple Silicon) and Ubuntu. Options:"
  say "  --version X.Y.Z   that version instead of the newest"
  say "  --dir <folder>    macOS: where ChrisCut.app goes (default /Applications)"
  say "  --no-open         macOS: do not open the app at the end"
  say "  --uninstall       remove the app (projects and settings stay)"
}

WORK=""
STAGE=""
# Leaves with the status the script ended with (an old sh would leave with this function's).
cleanup() {
  status=$?
  trap - EXIT
  if [ -n "$WORK" ]; then rm -rf "$WORK"; fi
  if [ -n "$STAGE" ]; then rm -rf "$STAGE"; fi
  exit "$status"
}

# The newest published version: the releases page's "latest" answers with a redirect to its tag.
latest_version() {
  where=""
  if has curl; then
    where=$(curl -fsSLI -o /dev/null -w '%{url_effective}' "$RELEASES/latest") || where=""
  elif has wget; then
    where=$(wget -q -S --spider --max-redirect=0 "$RELEASES/latest" 2>&1 | sed -n 's/^ *[Ll]ocation: *//p' | head -n 1 | tr -d '\r') || where=""
  fi
  tag=${where##*/}
  case "$tag" in
    v[0-9]*.[0-9]*.[0-9]*) say "${tag#v}" ;;
    *) return 1 ;;
  esac
}

# download <url> <file>: with a progress bar on a terminal.
download() {
  if has curl; then
    if [ -t 2 ]; then
      curl -fL --retry 3 --retry-delay 2 --progress-bar -o "$2" "$1"
    else
      curl -fsSL --retry 3 --retry-delay 2 -o "$2" "$1"
    fi
  else
    if [ -t 2 ]; then
      wget --tries=3 --show-progress -q -O "$2" "$1"
    else
      wget --tries=3 -q -O "$2" "$1"
    fi
  fi
}

# fetch <file name>: sets FILE to the package (downloaded, or the one given in CHRISCUT_INSTALL_FILE).
fetch() {
  if [ -n "${CHRISCUT_INSTALL_FILE:-}" ]; then
    [ -f "$CHRISCUT_INSTALL_FILE" ] || fail "$CHRISCUT_INSTALL_FILE does not exist."
    FILE=$CHRISCUT_INSTALL_FILE
    return
  fi
  FILE="$WORK/$1"
  say "Downloading ChrisCut ${VERSION}..."
  download "$RELEASES/download/v$VERSION/$1" "$FILE" ||
    fail "could not download $1 of version $VERSION. See what that version offers: $RELEASES"
}

# ------------------------------------------------------------------ macOS

mac_dest() {
  if [ -n "$DIR" ]; then
    say "$DIR"
  elif [ -w /Applications ]; then
    say /Applications
  else
    say "$HOME/Applications"
  fi
}

mac_running() {
  ps -axo command= | grep -F "$1/Contents/MacOS/" | grep -v -F "grep" >/dev/null 2>&1
}

install_mac() {
  if [ "$(uname -m)" != arm64 ] && [ "$(sysctl -n hw.optional.arm64 2>/dev/null || say 0)" != 1 ]; then
    fail "ChrisCut needs a Mac with Apple Silicon (M1 or newer)."
  fi
  dest=$(mac_dest)
  app="$dest/ChrisCut.app"
  if [ -d "$app" ] && mac_running "$app"; then fail "ChrisCut is open. Quit it (Cmd+Q) and run this again."; fi
  mkdir -p "$dest" || fail "cannot create $dest."
  [ -w "$dest" ] || fail "cannot write to $dest. Choose another folder with --dir."

  fetch "ChrisCut-$VERSION-mac-arm64.zip"
  # Unpacked next to where it goes, so putting it in place is one rename.
  STAGE=$(mktemp -d "$dest/.chriscut-install.XXXXXX")
  say "Installing in ${dest}..."
  ditto -x -k "$FILE" "$STAGE" || fail "the downloaded file could not be opened. Try again."
  new="$STAGE/ChrisCut.app"
  [ -x "$new/Contents/MacOS/ChrisCut" ] || fail "the downloaded file does not hold ChrisCut.app."
  # Nothing downloaded here is quarantined; this only covers a file given by hand.
  xattr -dr com.apple.quarantine "$new" 2>/dev/null || true
  codesign --verify --deep --strict "$new" 2>/dev/null || fail "the downloaded app is damaged (its signature does not match). Try again."

  if [ -e "$app" ]; then mv "$app" "$STAGE/previous.app"; fi
  if ! mv "$new" "$app"; then
    if [ -e "$STAGE/previous.app" ]; then mv "$STAGE/previous.app" "$app"; fi
    fail "could not put ChrisCut in $dest."
  fi
  say "ChrisCut $VERSION is installed in $dest."
  if [ "$OPEN" = 1 ]; then
    open "$app" || true
  else
    say "Open it from Launchpad or Spotlight."
  fi
}

uninstall_mac() {
  found=0
  # A folder given with --dir: only that one. Otherwise the two places an install uses.
  for dest in "${DIR:-/Applications}" "${DIR:-$HOME/Applications}"; do
    [ -d "$dest/ChrisCut.app" ] || continue
    found=1
    if mac_running "$dest/ChrisCut.app"; then fail "ChrisCut is open. Quit it (Cmd+Q) and run this again."; fi
    rm -rf "$dest/ChrisCut.app" || fail "could not remove $dest/ChrisCut.app."
    say "Removed $dest/ChrisCut.app."
  done
  [ "$found" = 1 ] || say "ChrisCut is not installed."
  say "Your projects stay where they are; the settings are in ~/Library/Application Support/ChrisCut."
}

# ------------------------------------------------------------------ Ubuntu

as_root() {
  if [ "$(id -u)" = 0 ]; then
    "$@"
  else
    has sudo || fail "this needs administrator rights, and sudo is not installed."
    sudo "$@"
  fi
}

linux_check() {
  [ "$(uname -m)" = x86_64 ] || fail "ChrisCut for Linux needs a 64-bit Intel or AMD computer (x86_64)."
  has apt-get || fail "ChrisCut for Linux is a .deb package for Ubuntu, and this system has no apt-get."
  os=$( (. /etc/os-release 2>/dev/null && say "${ID:-}") || true)
  release=$( (. /etc/os-release 2>/dev/null && say "${VERSION_ID:-}") || true)
  if [ "$os" != ubuntu ]; then
    warn "ChrisCut is made for Ubuntu $UBUNTU_SUPPORTED.04 or newer. It may work on this system, but it is not tested here."
  elif [ "${release%%.*}" -lt "$UBUNTU_SUPPORTED" ] 2>/dev/null; then
    warn "ChrisCut is made for Ubuntu $UBUNTU_SUPPORTED.04 or newer. It may work on Ubuntu $release, but it is not tested here."
  fi
}

install_linux() {
  linux_check
  fetch "ChrisCut-$VERSION-linux-x64.deb"
  # apt reads the file as its own user: the copy sits in a folder everyone can read.
  chmod 755 "$WORK"
  deb="$WORK/chriscut.deb"
  cp "$FILE" "$deb"
  chmod 644 "$deb"
  if [ "$(id -u)" != 0 ]; then say "Installing (asks for your password)..."; else say "Installing..."; fi
  as_root apt-get install -y "$deb" </dev/null || fail "apt could not install ChrisCut."
  say "ChrisCut $VERSION is installed. Open it from the applications menu, or run: chriscut"
}

uninstall_linux() {
  has apt-get || fail "this system has no apt-get."
  as_root apt-get remove -y chriscut </dev/null || fail "apt could not remove ChrisCut."
  say "Your projects stay where they are; the settings are in ~/.config/ChrisCut."
}

# ------------------------------------------------------------------ start

main() {
  VERSION="${CHRISCUT_VERSION:-}"
  DIR="${CHRISCUT_INSTALL_DIR:-}"
  OPEN=1
  UNINSTALL=0
  while [ $# -gt 0 ]; do
    case "$1" in
      --version)
        [ $# -ge 2 ] || fail "--version needs a version, like 1.2.3."
        VERSION=$2
        shift
        ;;
      --dir)
        [ $# -ge 2 ] || fail "--dir needs a folder."
        DIR=$2
        shift
        ;;
      --no-open) OPEN=0 ;;
      --uninstall) UNINSTALL=1 ;;
      -h | --help)
        usage
        exit 0
        ;;
      *) fail "unknown option $1 (see --help)." ;;
    esac
    shift
  done

  system=$(uname -s)
  case "$system" in
    Darwin | Linux) ;;
    *) fail "this installs ChrisCut on macOS and Ubuntu. On Windows, paste this in PowerShell: irm https://raw.githubusercontent.com/christianoguedes/ChrisCut/main/install.ps1 | iex" ;;
  esac

  if [ "$UNINSTALL" = 1 ]; then
    if [ "$system" = Darwin ]; then uninstall_mac; else uninstall_linux; fi
    return
  fi

  if [ -z "${CHRISCUT_INSTALL_FILE:-}" ]; then
    has curl || has wget || fail "this needs curl or wget."
  fi
  if [ -z "$VERSION" ]; then
    if [ -n "${CHRISCUT_INSTALL_FILE:-}" ]; then
      VERSION=$(basename "$CHRISCUT_INSTALL_FILE" | sed -n 's/^ChrisCut-\([0-9][0-9]*\.[0-9][0-9]*\.[0-9][0-9]*\)-.*/\1/p')
      [ -n "$VERSION" ] || VERSION="(local file)"
    else
      VERSION=$(latest_version) || fail "could not find the newest version. Check your connection, or see $RELEASES"
    fi
  elif ! printf '%s' "$VERSION" | grep -E -x '[0-9]+\.[0-9]+\.[0-9]+' >/dev/null; then
    fail "$VERSION is not a version (like 1.2.3)."
  fi

  WORK=$(mktemp -d "${TMPDIR:-/tmp}/chriscut-install.XXXXXX")
  trap cleanup EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM

  say "By installing ChrisCut you accept its terms of use: $TERMS_URL"
  if [ "$system" = Darwin ]; then install_mac; else install_linux; fi
}

# The whole file is read before anything runs: a download cut short does nothing.
main "$@"
