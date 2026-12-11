#!/usr/bin/env bash
# Installs the Pollen Cup on the VPS: pollen-cup.js (weekly timer) + pollen-autovote.js (pm2).
# Open source (MIT) · AI-generated with Claude (Anthropic), reviewed by a human · https://github.com/hiveb3/beecounter
# Usage: bash install_pollen_cup.sh            (downloads the scripts from GitHub into /root/beecounter)
set -euo pipefail
DIR=/root/beecounter
RAW=https://raw.githubusercontent.com/hiveb3/beecounter/main
RUN=/opt/hive-block-producer/run-with-key.sh

cd "$DIR"
# lib.sh: the VPS copy still looks for the old Italian publish messages, the repo copy matches publish.js
for f in pollen-cup.js pollen-autovote.js lib.sh approve.sh; do
  tmp="new.$f"                                   # keeps the extension: Node 22 refuses --check on unknown ones
  curl -fsSL "$RAW/$f" -o "$tmp"
  case $f in *.js) node --check "$tmp";; *.sh) bash -n "$tmp"; chmod +x "$tmp";; esac
  mv "$tmp" "$f"
done
[ -f pollen-autovote.json ] || echo '{}' > pollen-autovote.json

# weekly run: Monday 00:30 UTC (the week closes Sunday 23:59:59 UTC; the draw needs the first block after it)
cat > /etc/systemd/system/pollen-cup.service <<EOF
[Unit]
Description=Pollen Cup weekly count, draw and Honey back votes
After=network-online.target
[Service]
Type=oneshot
WorkingDirectory=$DIR
ExecStart=$RUN $DIR/pollen-cup.js --live
ExecStartPost=-/bin/bash -c '[ -x $DIR/notify.sh ] && $DIR/notify.sh "Pollen Cup: draft ready in $DIR/out (./approve.sh out/pollen-cup-wN)" || true'
EOF
cat > /etc/systemd/system/pollen-cup.timer <<EOF
[Unit]
Description=Pollen Cup weekly run (Monday 00:30 UTC)
[Timer]
OnCalendar=Mon *-*-* 00:30:00 UTC
Persistent=true
[Install]
WantedBy=timers.target
EOF
systemctl daemon-reload
systemctl enable --now pollen-cup.timer

pm2 describe pollen-autovote >/dev/null 2>&1 && pm2 restart pollen-autovote || \
  pm2 start "$RUN" --name pollen-autovote -- "$DIR/pollen-autovote.js"
pm2 save
systemctl list-timers pollen-cup.timer --no-pager
echo "Pollen Cup installed. Kill switch: touch $DIR/POLLEN_STOP"
