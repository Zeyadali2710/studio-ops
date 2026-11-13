#!/bin/sh
# Runs Studio Ops as a macOS LaunchAgent so it keeps working after the terminal
# (and any Claude session) closes, and restarts on crash or login.
#   scripts/service.sh install | uninstall | restart | status | logs
set -eu
LABEL=com.studio-ops.service
ROOT=$(cd "$(dirname "$0")/.." && pwd)
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
# Outside ~/Desktop: macOS privacy controls stop background agents opening files there.
LOGDIR="$HOME/Library/Logs/studio-ops"
NODE=$(realpath "$(command -v node)")  # resolve fnm/nvm per-shell shims to the real binary
PATHS="$(dirname "$NODE"):$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
case "${1:-status}" in
  install)
    mkdir -p "$LOGDIR" "$HOME/Library/LaunchAgents"
    cat > "$PLIST" <<PL
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$LABEL</string>
  <key>ProgramArguments</key><array><string>$NODE</string><string>$ROOT/src/main.ts</string><string>all</string></array>
  <key>WorkingDirectory</key><string>$HOME</string>
  <key>EnvironmentVariables</key><dict><key>PATH</key><string>$PATHS</string><key>HOME</key><string>$HOME</string></dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>StandardOutPath</key><string>$LOGDIR/ops.log</string>
  <key>StandardErrorPath</key><string>$LOGDIR/ops.err.log</string>
</dict></plist>
PL
    launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
    launchctl bootstrap "gui/$(id -u)" "$PLIST"
    echo "installed: $PLIST"; ;;
  uninstall) launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true; rm -f "$PLIST"; echo "removed"; ;;
  restart) launchctl kickstart -k "gui/$(id -u)/$LABEL"; ;;
  status) launchctl print "gui/$(id -u)/$LABEL" 2>/dev/null | grep -E 'state|pid|last exit' || echo "not installed"; ;;
  logs) tail -n 50 "$LOGDIR/ops.log" "$LOGDIR/ops.err.log"; ;;
  *) echo "usage: $0 install|uninstall|restart|status|logs"; exit 2; ;;
esac
