#!/bin/zsh
# 解除班サーバーの自動起動（LaunchAgent）を操作する
#   install   … ビルドして LaunchAgent を登録・起動
#   restart   … ビルドし直して再起動（コードを更新したとき）
#   stop      … 止めて登録を外す
#   status    … 状態とログの末尾を見る
set -euo pipefail
cd "$(dirname "$0")/.."

LABEL=com.kaijo-han
PLIST="$HOME/Library/LaunchAgents/$LABEL.plist"
DOMAIN="gui/$(id -u)"

case "${1:-status}" in
  install)
    npm run build
    cp scripts/$LABEL.plist "$PLIST"
    launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
    launchctl bootstrap "$DOMAIN" "$PLIST"
    echo "登録しました: $PLIST"
    ;;
  restart)
    npm run build
    launchctl kickstart -k "$DOMAIN/$LABEL"
    echo "再起動しました"
    ;;
  stop)
    launchctl bootout "$DOMAIN/$LABEL" 2>/dev/null || true
    rm -f "$PLIST"
    echo "停止して登録を外しました"
    ;;
  status)
    launchctl print "$DOMAIN/$LABEL" 2>/dev/null | grep -E "state|pid|last exit" || echo "登録されていません"
    tail -n 5 "$HOME/Library/Logs/kaijo-han.log" 2>/dev/null || true
    ;;
  *)
    echo "使い方: scripts/service.sh install|restart|stop|status" >&2
    exit 1
    ;;
esac
