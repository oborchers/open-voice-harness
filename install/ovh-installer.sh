#!/bin/sh
set -eu

fail() { printf 'ovh installer: %s\n' "$*" >&2; exit 1; }
version=latest
prefix=${OVH_INSTALL_PREFIX:-${HOME:?HOME is required}/.local}
while [ "$#" -gt 0 ]; do
  case "$1" in
    --version|--prefix)
      [ "$#" -ge 2 ] || fail "$1 needs a value"
      case "$1" in --version) version=$2 ;; --prefix) prefix=$2 ;; esac
      shift 2 ;;
    --help|-h)
      printf 'Usage: ovh-installer.sh [--version vX.Y.Z|latest] [--prefix /absolute/path]\n'
      exit 0 ;;
    *) fail "Unknown argument: $1" ;;
  esac
done
case "$prefix" in /*) ;; *) fail 'Prefix must be absolute' ;; esac
case "$version" in
  latest) download=latest/download ;;
  v[0-9]*)
    case "$version" in *[!a-zA-Z0-9._-]*) fail 'Invalid release tag' ;; esac
    download=download/$version ;;
  *) fail 'Version must be latest or a v-prefixed release tag' ;;
esac
for tool in curl tar uname mktemp awk mkdir mv chmod ln; do
  command -v "$tool" >/dev/null 2>&1 || fail "Required command missing: $tool"
done
case "$(uname -s)" in Darwin) os=darwin ;; Linux) os=linux ;; *) fail 'Unsupported operating system' ;; esac
case "$(uname -m)" in arm64|aarch64) arch=arm64 ;; x86_64|amd64) arch=x64 ;; *) fail 'Unsupported architecture' ;; esac
asset=ovh-$os-$arch.tar.gz
release_root=${OVH_RELEASE_ROOT:-https://github.com/oborchers/open-voice-harness/releases}
# HTTP is reserved for the loopback release fixture used by the local gate.
case "$release_root" in
  https://*) protocols='=https' ;;
  http://127.0.0.1:*/*|http://localhost:*/*)
    authority=${release_root#http://}
    authority=${authority%%/*}
    port=${authority#*:}
    case "$port" in ''|*[!0-9]*) fail 'Invalid loopback HTTP release root' ;; esac
    case "$release_root" in *@*) fail 'Invalid loopback HTTP release root' ;; esac
    protocols='=http' ;;
  *) fail 'Release root must use HTTPS (or loopback HTTP for tests)' ;;
esac
work=$(mktemp -d)
staged=
trap 'rm -rf "$work"; if [ -n "$staged" ]; then rm -rf "$staged"; fi' EXIT HUP INT TERM
fetch() {
  curl --fail --silent --show-error --location --proto "$protocols" --proto-redir "$protocols" \
    --connect-timeout 10 --max-time 180 --output "$2" "$release_root/$download/$1"
}
fetch "$asset" "$work/$asset"
fetch "$asset.sha256" "$work/checksum"
expected=$(awk -v name="$asset" '$2 == name {print $1}' "$work/checksum")
[ "${#expected}" -eq 64 ] || fail 'Invalid SHA-256 checksum file'
case "$expected" in *[!a-fA-F0-9]*) fail 'Invalid SHA-256 digest' ;; esac
if command -v sha256sum >/dev/null 2>&1; then
  actual=$(sha256sum "$work/$asset" | awk '{print $1}')
elif command -v shasum >/dev/null 2>&1; then
  actual=$(shasum -a 256 "$work/$asset" | awk '{print $1}')
else
  fail 'Required command missing: sha256sum or shasum'
fi
[ "$actual" = "$expected" ] || fail 'SHA-256 mismatch; nothing installed'
mkdir "$work/package"
tar -xzf "$work/$asset" -C "$work/package"
[ -f "$work/package/ovh" ] && [ -f "$work/package/web/index.html" ] || fail 'Incomplete distribution'
chmod 755 "$work/package/ovh"
mkdir -p "$prefix/lib/ovh" "$prefix/bin"
installation=$prefix/lib/ovh/$expected
if [ ! -d "$installation" ]; then
  staged=$installation.tmp.$$
  mv "$work/package" "$staged"
  mv "$staged" "$installation"
  staged=
fi
ln -sfn "$installation/ovh" "$prefix/bin/ovh"
printf 'Installed ovh at %s/bin/ovh\nAdd %s/bin to PATH if needed.\n' "$prefix" "$prefix"
