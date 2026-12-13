"""Render the ovh formula from a verified set of release archives."""

import argparse
import hashlib
from pathlib import Path
import re


def verified_checksum(archive):
    checksum = archive.with_suffix(".gz.sha256").read_text(encoding="ascii")
    digest = hashlib.sha256()
    with archive.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    if checksum != f"{digest.hexdigest()}  {archive.name}\n":
        raise ValueError(f"SHA-256 mismatch or invalid checksum file for {archive.name}")
    return digest.hexdigest()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("tag", help="release tag, for example v0.1.0")
    parser.add_argument("archives", type=Path, help="directory with all four archives and checksums")
    parser.add_argument(
        "--local", dest="local_archives", action="store_true",
        help="use file URLs for a local brew test",
    )
    args = parser.parse_args()
    if not re.fullmatch(r"v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)", args.tag):
        parser.error("tag must be a stable vMAJOR.MINOR.PATCH version")

    root = args.archives.resolve()
    asset_root = (
        root.as_uri() if args.local_archives else
        f"https://github.com/oborchers/open-voice-harness/releases/download/{args.tag}"
    )
    template = Path(__file__).with_name("ovh.rb").read_text(encoding="utf-8")
    formula = template.replace("@ASSET_ROOT@", asset_root)
    if args.local_archives:
        # File URLs lack the release tag pattern that Homebrew uses to infer the version.
        formula = formula.replace('  license "MIT"', f'  version "{args.tag[1:]}"\n  license "MIT"')
    try:
        for target in ("darwin-arm64", "darwin-x64", "linux-arm64", "linux-x64"):
            checksum = verified_checksum(root / f"ovh-{target}.tar.gz")
            formula = formula.replace(f"@{target.upper().replace('-', '_')}@", checksum)
    except (OSError, ValueError) as error:
        parser.exit(1, f"{error}\n")
    print(formula, end="")


if __name__ == "__main__":
    main()
