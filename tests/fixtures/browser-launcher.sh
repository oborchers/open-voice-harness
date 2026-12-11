#!/bin/sh
if [ "${OVH_BROWSER_EXIT:-0}" = "block" ]; then exec /bin/sleep 30; fi
printf '%s\n' "$@" > "$OVH_BROWSER_MARKER"
exit "${OVH_BROWSER_EXIT:-0}"
