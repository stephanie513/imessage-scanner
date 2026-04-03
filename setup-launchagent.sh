#!/bin/bash

# ============================================================
# iMessage Scanner — macOS LaunchAgent Setup
# ============================================================
# Installs a macOS LaunchAgent that runs the iMessage task
# scanner once daily at 9am automatically.
#
# Requirements:
#   - Full Disk Access granted to Terminal in System Settings
#   - .env.local with ANTHROPIC_API_KEY
#
# To uninstall:
#   launchctl unload ~/Library/LaunchAgents/com.imessage-scanner.plist
#   rm ~/Library/LaunchAgents/com.imessage-scanner.plist
# ============================================================

set -e

PLIST_LABEL="com.imessage-scanner"
PLIST_PATH="$HOME/Library/LaunchAgents/$PLIST_LABEL.plist"
LOG_DIR="$HOME/Library/Logs"
LOG_FILE="$LOG_DIR/imessage-scanner.log"
ERROR_LOG_FILE="$LOG_DIR/imessage-scanner-error.log"

# Resolve the project root (directory this script lives in)
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$SCRIPT_DIR"
WRAPPER_SCRIPT="$SCRIPT_DIR/cron-wrapper.sh"

echo ""
echo "iMessage Scanner — LaunchAgent Setup"
echo "====================================="
echo "Project root : $PROJECT_DIR"
echo "Wrapper      : $WRAPPER_SCRIPT"
echo "Plist        : $PLIST_PATH"
echo "Log          : $LOG_FILE"
echo "Error log    : $ERROR_LOG_FILE"
echo ""

# Validate wrapper script exists and is executable
if [ ! -f "$WRAPPER_SCRIPT" ]; then
  echo "ERROR: Wrapper script not found at $WRAPPER_SCRIPT"
  exit 1
fi

if [ ! -x "$WRAPPER_SCRIPT" ]; then
  echo "Making wrapper script executable..."
  chmod +x "$WRAPPER_SCRIPT"
fi

# Validate .env.local exists
if [ ! -f "$PROJECT_DIR/.env.local" ]; then
  echo "WARNING: .env.local not found at $PROJECT_DIR/.env.local"
  echo "         Create it with your ANTHROPIC_API_KEY before the scanner will work."
  echo ""
fi

# Create log directory if needed
mkdir -p "$LOG_DIR"

# Unload existing agent if already installed
if launchctl list | grep -q "$PLIST_LABEL" 2>/dev/null; then
  echo "Unloading existing LaunchAgent..."
  launchctl unload "$PLIST_PATH" 2>/dev/null || true
fi

# Write the plist
cat > "$PLIST_PATH" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN"
  "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${PLIST_LABEL}</string>

  <key>ProgramArguments</key>
  <array>
    <string>/bin/bash</string>
    <string>${WRAPPER_SCRIPT}</string>
  </array>

  <key>WorkingDirectory</key>
  <string>${PROJECT_DIR}</string>

  <!-- Run daily at 9am -->
  <key>StartCalendarInterval</key>
  <dict>
    <key>Hour</key>
    <integer>9</integer>
    <key>Minute</key>
    <integer>0</integer>
  </dict>

  <key>StandardOutPath</key>
  <string>${LOG_FILE}</string>

  <key>StandardErrorPath</key>
  <string>${ERROR_LOG_FILE}</string>

  <!-- Start on load so the first run happens immediately -->
  <key>RunAtLoad</key>
  <true/>

  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin</string>
    <key>SCANNER_DIR</key>
    <string>${PROJECT_DIR}</string>
  </dict>
</dict>
</plist>
PLIST

echo "Plist written to $PLIST_PATH"

# Load the agent
launchctl load "$PLIST_PATH"

echo ""
echo "LaunchAgent loaded successfully!"
echo ""
echo "The iMessage scanner will now run daily at 9am."
echo "It also ran just now (RunAtLoad)."
echo ""
echo "Logs:"
echo "  stdout : $LOG_FILE"
echo "  stderr : $ERROR_LOG_FILE"
echo ""
echo "To stop the scanner:"
echo "  launchctl unload ~/Library/LaunchAgents/$PLIST_LABEL.plist"
echo ""
echo "To check if it is running:"
echo "  launchctl list | grep $PLIST_LABEL"
echo ""
