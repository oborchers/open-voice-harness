#!/bin/sh
# A monitor should run this from outside the service host. No cookies or tokens.
set -eu

usage() {
  printf 'Usage: %s https://public-host [--loopback PORT]\n' "$0" >&2
  exit 2
}

case "${1-}" in
  https://?*) origin=${1%/} ;;
  *) usage ;;
esac
host=${origin#https://}
case "$host" in
  ''|*[/?#@]*) usage ;;
esac
case $# in
  1) url="$origin/"; set -- ;;
  3)
    [ "$2" = "--loopback" ] || usage
    case "$3" in ''|*[!0-9]*) usage ;; esac
    url="http://127.0.0.1:$3/"
    set -- --noproxy '*' -H "Host: $host"
    ;;
  *) usage ;;
esac

if response=$(curl --disable --silent --show-error --max-time 10 --max-filesize 16384 \
    --write-out '\n%{http_code}' "$@" -- "$url"); then
  newline='
'
  case "$response" in
    *'href="/auth/login"'*"${newline}401") exit 0 ;;
  esac
fi
printf 'OVH unavailable at %s. Expected its sign-in page (HTTP 401).\n' "$url" >&2
exit 1
