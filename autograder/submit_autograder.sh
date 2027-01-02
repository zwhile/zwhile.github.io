#!/bin/sh
# Runs an assignment's checks. It does not submit anything: upload your code to Blackboard.
#
#   ./submit_autograder.sh CODE file.cpp file.h
#
# It always uses the newest version of the autograder, so you only download this once.
set -u
SITE="${AUTOGRADER_SITE:-https://zwhile.prof/autograder}"
export AUTOGRADER_SITE="$SITE"

stop() { printf '%s\n' "$1" >&2; exit 1; }

case "${1:-}" in
  ''|-h|--help) stop 'To use this, type the assignment code and then your files:
  ./submit_autograder.sh KQ7M-4XRD file.cpp file.h' ;;
esac
command -v python3 >/dev/null 2>&1 || stop 'This needs Python 3, which is not installed here. Use the web page instead.'

work=$(mktemp -d "${TMPDIR:-/tmp}/autograder.XXXXXX") || stop 'A temporary folder could not be made.'
trap 'rm -rf "$work"' EXIT
trap 'exit 130' INT TERM

if command -v curl >/dev/null 2>&1; then curl -fsSL "$SITE/submit.py" -o "$work/submit.py" 2>/dev/null
elif command -v wget >/dev/null 2>&1; then wget -q "$SITE/submit.py" -O "$work/submit.py"
else stop 'This needs curl or wget, and neither is installed here.'
fi || stop 'The autograder could not be downloaded. Check your internet connection and try again.'
head -n 1 "$work/submit.py" | grep -q python3 || stop 'The autograder did not download correctly. Try again in a moment.'

python3 "$work/submit.py" "$@"
