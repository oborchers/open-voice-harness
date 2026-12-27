#!/usr/bin/env bash
# Installs the system libraries that WebKit needs and the runner image does not have, for CI.
# The Ubuntu mirror of some runners delivers them at a few kB/s, which once filled the whole job
# time. So the packages are kept between runs, a download has a time limit and it is repeated, from
# the next mirror of the list. Only the download is cut off, never an installation.
set -euo pipefail

store=${1:?directory that the workflow caches}
archives=/var/cache/apt/archives
playwright=(bun node_modules/.bin/playwright install-deps)

mkdir -p "$store"
sudo find "$store" -name '*.deb' -exec cp -t "$archives" {} +

# The limits fit two tries into the time of the job. A second try resumes what the first one got.
update() {
  sudo timeout 60 apt-get update -q
}

download() {
  sudo timeout "$1" apt-get install -y -q --no-install-recommends --download-only "${packages[@]}"
}

next_mirror() {
  echo 'The mirror took too long, trying the next one'
  sudo sed -i '/azure\.archive\.ubuntu\.com/d' /etc/apt/apt-mirrors.txt
}

update || { next_mirror && update; }
# The dry run lists what is missing, one indented name per line, and then fails.
status=0
report=$("${playwright[@]}" --dry-run webkit) || status=$?
if ((status)) && [[ $report != *'Missing system dependencies'* ]]; then
  printf '%s\n' "$report"
  exit "$status"
fi
mapfile -t packages < <(sed -n 's/^  //p' <<<"$report")
if ((${#packages[@]})); then
  if ! download 90; then
    next_mirror
    update
    download 180
  fi
  find "$archives" -maxdepth 1 -name '*.deb' -exec cp -t "$store" {} +
  # Without another download, so nothing here depends on a mirror any more.
  sudo apt-get install -y -q --no-install-recommends --no-download "${packages[@]}"
fi
