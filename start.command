#!/bin/bash
# Double-click this file to start the funding tool.
# It launches the local helper and opens the tool in your browser.
cd "$(dirname "$0")"
echo "Starting the funding tool… keep this window open while you use it."
exec node funds-server.mjs
