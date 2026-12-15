#!/bin/sh
# Model release downloads without permitting a real network request.
set -eu
[ "$#" -eq 16 ]
[ "$1 $2 $3 $4 $5 $6 $7" = '--disable --fail --silent --show-error --globoff --proto =https' ]
shift 7
[ "$1 $2 $3 $4 $5" = '--connect-timeout 10 --max-time 180 --output' ]
[ "$7 $8" = '--write-out %{redirect_url}' ]
output=$6
url=$9
basename=${OVH_TEST_ARCHIVE##*/}
printf '%s\n' "$url" >> "$OVH_TEST_REQUESTS"
case "$url" in
  "https://github.com/oborchers/open-voice-harness/releases/$OVH_TEST_DOWNLOAD/$basename")
    printf '%s/%s' "${OVH_TEST_ASSET_ROOT:-https://release-assets.githubusercontent.com}" "$basename"
    ;;
  "https://release-assets.githubusercontent.com/$basename")
    case "${OVH_TEST_DOWNLOAD_ERROR:-}" in
      offline)
        printf 'fixture: network unavailable\n' >&2
        exit 6 ;;
      partial)
        printf 'partial archive' > "$output"
        printf 'fixture: transfer interrupted\n' >&2
        exit 18 ;;
    esac
    cp "$OVH_TEST_ARCHIVE" "$output"
    ;;
  "https://github.com/oborchers/open-voice-harness/releases/$OVH_TEST_DOWNLOAD/$basename.sha256")
    cp "$OVH_TEST_ARCHIVE.sha256" "$output"
    ;;
  *) exit 99 ;;
esac
