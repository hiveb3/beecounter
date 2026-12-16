#!/usr/bin/env node
// Pollen Cup: computes the season standings on the VPS (Hive API + HAFSQL, same code as the official count)
// and publishes them as board.json on hiveb3/pollenpatron, so the live leaderboard loads with one request
// instead of hundreds of API calls from the reader's browser.
// Open source (MIT) · AI-generated with Claude (Anthropic), reviewed by a human · https://github.com/hiveb3/beecounter
// Usage: node pollen-board.js          (token in .github_token next to this file, or in POLLEN_GH_TOKEN)
const fs = require('fs');
const path = require('path');
const { SEASON, standings, log } = require('./pollen-cup.js');

const REPO = 'hiveb3/pollenpatron', FILE = 'board.json', WEEK = 7 * 86400e3;
const TOKEN = (process.env.POLLEN_GH_TOKEN || fs.readFileSync(path.join(__dirname, '.github_token'), 'utf8')).trim();

async function publish(body, message) {
  const api = `https://api.github.com/repos/${REPO}/contents/${FILE}`;
  const headers = { Authorization: `Bearer ${TOKEN}`, Accept: 'application/vnd.github+json', 'User-Agent': 'pollen-board' };
  const cur = await fetch(api, { headers });
  const sha = cur.ok ? (await cur.json()).sha : undefined;
  const r = await fetch(api, { method: 'PUT', headers,
    body: JSON.stringify({ message, content: Buffer.from(body).toString('base64'), ...(sha ? { sha } : {}) }) });
  if (!r.ok) throw new Error(`GitHub ${r.status}: ${(await r.text()).slice(0, 200)}`);
}

(async () => {
  const s = await standings();
  const board = {
    updated: new Date().toISOString(),
    season: { start: SEASON.start, weeks: SEASON.weeks },
    weeks: s.weeks.map(w => ({
      n: w.week, s: w.wStart, e: w.wStart + WEEK,
      count: w.count, canWin: [...w.canWin],
      witness: w.witnessPoints, referrals: w.referrals, delegations: w.delegations, trail: w.trailers,
    })),
    excluded: Object.keys(s.current ? s.current.excluded : {}).length,
  };
  const body = JSON.stringify(board);
  fs.mkdirSync(path.join(__dirname, 'out'), { recursive: true });
  fs.writeFileSync(path.join(__dirname, 'out', FILE), body);
  await publish(body, `board ${board.updated.slice(0, 16)}Z`);
  log(`board.json published: ${s.ranked.length} pollinators with points`);
})().then(() => process.exit(0)).catch(e => { console.error('ERROR', e.message || e); process.exit(1); });
