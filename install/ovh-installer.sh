#!/bin/sh

main() {
  set -eu

  fail() { printf 'ovh installer: %s\n' "$*" >&2; exit 1; }
  version=latest
  archive=
  prefix=${OVH_INSTALL_PREFIX:-${HOME:?HOME is required}/.local}
  while [ "$#" -gt 0 ]; do
    case "$1" in
      --version|--prefix|--archive)
        [ "$#" -ge 2 ] || fail "$1 needs a value"
        case "$1" in
          --version) version=$2 ;;
          --prefix) prefix=$2 ;;
          --archive) [ -n "$2" ] || fail '--archive needs a path'; archive=$2 ;;
        esac
        shift 2 ;;
      --help|-h)
        printf 'Usage: ovh-installer.sh [--version vX.Y.Z|latest | --archive /path/to/ovh-PLATFORM.tar.gz] [--prefix /absolute/path]\n'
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
  for tool in tar uname mktemp awk mkdir mv chmod ln readlink; do
    command -v "$tool" >/dev/null 2>&1 || fail "Required command missing: $tool"
  done
  case "$(uname -s)" in Darwin) os=darwin ;; Linux) os=linux ;; *) fail 'Unsupported operating system' ;; esac
  case "$(uname -m)" in arm64|aarch64) arch=arm64 ;; x86_64|amd64) arch=x64 ;; *) fail 'Unsupported architecture' ;; esac
  asset=ovh-$os-$arch.tar.gz
  release_root=https://github.com/oborchers/open-voice-harness/releases
  work=$(mktemp -d)
  staged=
  link_stage=
  cleanup() {
    rm -rf "$work"
    if [ -n "$staged" ]; then rm -rf "$staged"; fi
    if [ -n "$link_stage" ]; then rm -rf "$link_stage"; fi
  }
  trap cleanup 0
  trap 'exit 1' HUP INT TERM
  fetch() {
    url=$release_root/$download/$1
    for attempt in 1 2 3 4; do
      # Check GitHub's redirect before making the next request.
      case "$url" in
        "$release_root/"*|https://release-assets.githubusercontent.com/*|https://objects.githubusercontent.com/*) ;;
        *) fail 'Unexpected release download redirect' ;;
      esac
      url=$(curl --disable --fail --silent --show-error --globoff --proto '=https' \
        --connect-timeout 10 --max-time 180 --output "$2" --write-out '%{redirect_url}' "$url") ||
        fail "Could not download $1"
      [ -n "$url" ] || return 0
    done
    fail "Too many redirects for $1"
  }
  if [ -n "$archive" ]; then
    [ "$version" = latest ] || fail 'Use either --archive or --version'
    [ "${archive##*/}" = "$asset" ] || fail "Expected an archive named $asset for this platform"
    case "$archive" in /*) ;; *) archive=./$archive ;; esac
    cp "$archive" "$work/$asset"
    cp "$archive.sha256" "$work/checksum"
  else
    command -v curl >/dev/null 2>&1 || fail 'Required command missing: curl'
    fetch "$asset" "$work/$asset"
    fetch "$asset.sha256" "$work/checksum"
  fi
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
  installed_root=$prefix/lib/ovh
  mkdir -p "$installed_root" "$prefix/bin"
  installation=$installed_root/$expected

  # Creating our stage before looking for another owner serializes the link switch
  # and pruning. A competing installer leaves the active installation alone.
  staged=$(mktemp -d "$installed_root/.stage.$$.XXXXXX")
  for other in "$installed_root"/.stage.*; do
    [ "$other" != "$staged" ] && [ -d "$other" ] && [ ! -L "$other" ] || continue
    stage_name=${other##*/}
    stage_pid=${stage_name#.stage.}
    stage_pid=${stage_pid%%.*}
    case "$stage_pid" in ''|0|*[!0-9]*) continue ;; esac
    if kill -0 "$stage_pid" 2>/dev/null; then
      fail 'Another installer is using this prefix; retry when it finishes'
    fi
    rm -rf "$other"
  done

  is_installation() {
    [ -d "$1" ] && [ ! -L "$1" ] || return 1
    id=${1##*/}
    [ "${#id}" -eq 64 ] || return 1
    case "$id" in *[!0-9a-f]*) return 1 ;; esac
  }
  prune_installations() {
    previous=${2%/ovh}
    # On a reinstall the link already points at the current version. Keep the
    # newest remaining installation in that case.
    if [ "${previous%/*}" != "$installed_root" ] || [ "$previous" = "$1" ] ||
      ! is_installation "$previous"; then
      previous=
      for candidate in "$installed_root"/*; do
        [ "$candidate" != "$1" ] && is_installation "$candidate" || continue
        if [ -z "$previous" ] || [ "$candidate" -nt "$previous" ]; then
          previous=$candidate
        fi
      done
    fi
    for candidate in "$installed_root"/*; do
      [ "$candidate" != "$1" ] && [ "$candidate" != "$previous" ] &&
        is_installation "$candidate" || continue
      rm -rf "$candidate" || printf 'ovh installer: Could not remove %s\n' "$candidate" >&2
    done
  }

  if [ ! -d "$installation" ]; then
    mv "$work/package" "$staged/package"
    mv "$staged/package" "$installation"
  fi
  command_path=$prefix/bin/ovh
  [ ! -d "$command_path" ] || fail "Cannot replace directory $command_path"
  old_link=$(readlink "$command_path") || old_link=
  link_stage=$(mktemp -d "$prefix/bin/.ovh.XXXXXX")
  ln -s "$installation/ovh" "$link_stage/ovh"
  # Rename within the same filesystem so the command always resolves to a complete installation.
  mv -f "$link_stage/ovh" "$command_path"
  prune_installations "$installation" "$old_link"
  printf 'Installed ovh at %s/bin/ovh\nAdd %s/bin to PATH if needed.\n' "$prefix" "$prefix"
}

main "$@"
