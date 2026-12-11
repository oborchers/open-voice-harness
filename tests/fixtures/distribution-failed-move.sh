#!/bin/sh
# Simulate a cross-filesystem copy that stops after creating a partial target.
mkdir -p "$2"
printf 'partial program' > "$2/ovh"
printf 'simulated failed transfer\n' >&2
exit 23
