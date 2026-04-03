#!/bin/bash

# iMessage Scanner — Cron Wrapper
# Called by macOS LaunchAgent on a schedule.
# Set SCANNER_DIR to override the default location.

SCANNER_DIR="${SCANNER_DIR:-$HOME/imessage-scanner}"

cd "$SCANNER_DIR" || {
  echo "[imessage-scanner] ERROR: Could not cd to $SCANNER_DIR" >&2
  exit 1
}

if [ ! -f .env.local ]; then
  echo "[imessage-scanner] ERROR: .env.local not found in $SCANNER_DIR" >&2
  exit 1
fi

# Load environment variables from .env.local
export $(grep -v '^#' .env.local | xargs)

# Run the scanner; tee output to log file
npx tsx imessage-tasks.ts 2>&1 | tee -a ~/Library/Logs/imessage-scanner.log
