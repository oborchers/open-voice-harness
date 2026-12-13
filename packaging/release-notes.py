"""Write the changelog section for one release tag to stdout."""

from pathlib import Path
import sys


def main():
    tag, changelog = sys.argv[1:]
    notes = []
    matches = 0
    selected = False
    for line in Path(changelog).read_text(encoding="utf-8").splitlines():
        if line.startswith("## "):
            selected = line == f"## {tag}"
            matches += selected
        elif selected:
            notes.append(line)
    body = "\n".join(notes).strip()
    if matches != 1 or not body:
        sys.exit(f"Expected one nonempty changelog section headed '## {tag}'")
    print(body)


if __name__ == "__main__":
    main()
