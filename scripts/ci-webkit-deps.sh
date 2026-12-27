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

update() {
  sudo timeout 90 apt-get update -q
}

next_mirror() {
  echo 'The download took too long, trying the next mirror'
  sudo sed -i '/azure\.archive\.ubuntu\.com/d' /etc/apt/apt-mirrors.txt
}

update || { next_mirror && update; }
# The dry run lists what is missing, one indented name per line, and then fails.
mapfile -t packages < <("${playwright[@]}" --dry-run webkit | sed -n 's/^  //p')
if ((${#packages[@]})); then
  for attempt in 1 2 3; do
    sudo timeout 150 apt-get install -y -q --no-install-recommends --download-only "${packages[@]}" &&
      break
    ((attempt < 3)) || exit 1
    next_mirror
    update
  done
  find "$archives" -maxdepth 1 -name '*.deb' -exec cp -t "$store" {} +
fi
"${playwright[@]}" webkit
