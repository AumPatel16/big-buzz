#!/bin/bash
# Double-click to play at home without the internet. Phones must be on the same Wi-Fi.
cd "$(dirname "$0")" || exit 1
if ! /usr/bin/python3 -c "" 2>/dev/null; then
  echo "This Mac needs Apple's free command line tools. Click Install in the window that opens, then try again."
  exit 1
fi
# caffeinate keeps the Mac awake for as long as the game is running
exec caffeinate -dims /usr/bin/python3 play.py --open
