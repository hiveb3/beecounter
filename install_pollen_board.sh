#!/usr/bin/env bash
# Installs the Pollen Cup leaderboard publisher on the VPS: pollen-board.js, every hour at :05.
# It computes the standings (Hive API + HAFSQL) and publishes board.json on hiveb3/pollenpatron,
# so https://hiveb3.github.io/pollenpatron/ loads in one request.
# Needs a fine-grained GitHub token (repo hiveb3/pollenpatron only, Contents: read and write) in /root/beecounter/.github_token
# Open source (MIT) · AI-generated with Claude (Anthropic), reviewed by a human · https://github.com/hiveb3/beecounter
set -euo pipefail
DIR=/root/beecounter
RAW=https://raw.githubusercontent.com/hiveb3/beecounter/main
cd "$DIR"
for f in pollen-cup.js pollen-board.js; do
  curl -fsSL "$RAW/$f" -o "new.$f"
  node --check "new.$f"
  mv "new.$f" "$f"
done
if [ ! -s .github_token ]; then
  echo "Missing $DIR/.github_token: paste the token with:  nano $DIR/.github_token  then run this script again."; exit 1
fi
chmod 600 .github_token

cat > /etc/systemd/system/pollen-board.service <<UNIT
[Unit]
Description=Pollen Cup leaderboard: publish board.json
After=network-online.target
[Service]
Type=oneshot
WorkingDirectory=$DIR
ExecStart=/usr/bin/env node $DIR/pollen-board.js
TimeoutStartSec=1500
UNIT
cat > /etc/systemd/system/pollen-board.timer <<UNIT
[Unit]
Description=Pollen Cup leaderboard, every hour at :05
[Timer]
OnCalendar=*-*-* *:05:00
Persistent=true
[Install]
WantedBy=timers.target
UNIT
systemctl daemon-reload
systemctl enable --now pollen-board.timer
echo "First run (a few minutes)..."
systemctl start pollen-board.service && journalctl -u pollen-board.service -n 5 --no-pager
