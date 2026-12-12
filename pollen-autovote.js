#!/usr/bin/env node
// Pollen Cup prize: @pollenpatron auto-upvotes the new ROOT posts of the contest winners while their prize lasts.
// Open source (MIT) · AI-generated with Claude (Anthropic), reviewed by a human · https://github.com/hiveb3/beecounter
//
// The list lives in pollen-autovote.json ({ "account": { "until": "2026-12-28T00:30:00Z", "why": "..." } }),
// written by pollen-cup.js and re-read every minute. Expired entries are ignored.
// Followers of the @pollenpatron trail (peakd.com/me/autovote) follow these upvotes if they chose to.
// Vote weight: @pollenpatron spends at most DAILY_BUDGET full votes in any 24 h (20% mana a day = what it regains)
// and never votes under MIN_MANA; the budget is shared by the authors on the list: weight = budget / authors (1%..100%).
// Rules: root posts only, edits ignored, never a post already voted by another swarm bee
// (one swarm vote per post, see swarm-policy.md).
// Run: pm2 start /opt/hive-block-producer/run-with-key.sh --name pollen-autovote -- /root/beecounter/pollen-autovote.js
// Kill switch: create /root/beecounter/POLLEN_STOP
const { Client, PrivateKey } = require('@hiveio/dhive');
const fs = require('fs');
const path = require('path');

const VOTER = 'pollenpatron';
const DAILY_BUDGET = 10;                                             // full votes per 24 h
const MIN_MANA = 60;
const LIST = path.join(__dirname, 'pollen-autovote.json');
const STATE = path.join(__dirname, 'pollen-autovote-state.json');
const STOP = path.join(__dirname, 'POLLEN_STOP');
const FAMILY = ['hive3', 'hive-170283', 'aibees', 'ai-bee', 'hive3.guard', 'beecounter', 'scoutbee', 'hivethree', 'hive-3',
  'hive2bee3', 'hive.bee-3', 'bz3', 'pollenpatron', 'ant-thebeekeeper', 'blurtbee', 'hive3swarm'];
const NODES = ['https://api.hive.blog', 'https://api.deathwing.me', 'https://api.openhive.network'];
const client = new Client(NODES, { timeout: 4000, failoverThreshold: 2 });
const key = PrivateKey.fromString(process.env.HIVE3_POSTING_KEY);    // @hive3 has posting authority on @pollenpatron
const log = (...a) => console.log(new Date().toISOString(), ...a);
const readJSON = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const state = readJSON(STATE, { voted: {} });
const save = () => fs.writeFileSync(STATE, JSON.stringify(state, null, 1));
const sleep = ms => new Promise(r => setTimeout(r, ms));

let authors = new Set(), loaded = 0;
function reload() {
  if (Date.now() - loaded < 60e3) return;
  loaded = Date.now();
  const now = Date.now(), list = readJSON(LIST, {});
  const next = new Set(Object.entries(list).filter(([, v]) => Date.parse(v.until) > now).map(([a]) => a));
  if ([...next].join() !== [...authors].join()) log(`authors: ${[...next].join(', ') || '(none)'}`);
  authors = next;
}

function mana(acc) {
  const max = Number(acc.vesting_shares.split(' ')[0]) + Number(acc.received_vesting_shares.split(' ')[0])
    - Number(acc.delegated_vesting_shares.split(' ')[0]);
  if (!(max > 0)) return 0;                              // empty account (e.g. delegations expired)
  const m = acc.voting_manabar, el = Date.now() / 1000 - m.last_update_time;
  return Math.min(100, (Number(m.current_mana) / 1e6 + max * el / 432000) / max * 100);
}

const used24h = () => Object.values(state.voted)                       // full votes spent in the last 24 h
  .filter(v => v && v.weight && Date.now() - Date.parse(v.at) < 86400e3).reduce((s, v) => s + v.weight / 10000, 0);

async function vote(author, permlink) {
  const id = `${author}/${permlink}`;
  if (state.voted[id] || fs.existsSync(STOP)) return;
  const weight = Math.max(100, Math.min(10000, Math.floor(DAILY_BUDGET / Math.max(1, authors.size) * 100) * 100));
  if (used24h() + weight / 10000 > DAILY_BUDGET) { log(`daily budget used up, skip @${id}`); return; }
  const [acc] = await client.database.getAccounts([VOTER]);
  if (mana(acc) < MIN_MANA) { log(`mana ${mana(acc).toFixed(1)}% < ${MIN_MANA}%, skip @${id}`); return; }
  state.voted[id] = { at: new Date().toISOString(), weight }; save();
  try {
    const r = await client.broadcast.vote({ voter: VOTER, author, permlink, weight }, key);
    log(`voted ${VOTER} ${weight / 100}% on @${id} (tx ${r.id})`);
  } catch (e) {
    if (/already voted|same as existing/i.test(e.message)) log(`already voted @${id}`);
    else { log(`vote FAILED @${id}: ${e.message}`); delete state.voted[id]; save(); }
  }
}

(async () => {
  log(`pollen-autovote start: voter=${VOTER}`);
  let next = (await client.database.getDynamicGlobalProperties()).head_block_number;
  for (;;) {
    try {
      reload();
      const head = (await client.database.getDynamicGlobalProperties()).head_block_number;
      while (next <= head) {
        const ops = authors.size ? await client.database.call('get_ops_in_block', [next, false]) : [];
        for (const o of ops) {
          const [type, op] = o.op;
          if (type !== 'comment' || op.parent_author !== '' || !authors.has(op.author)) continue;
          const post = await client.call('condenser_api', 'get_content', [op.author, op.permlink]);
          if (!post || post.created !== post.last_update) continue;                     // edit of an older post
          if (post.active_votes.some(v => FAMILY.includes(v.voter) && v.percent > 0)) continue;   // one swarm vote per post
          await vote(op.author, op.permlink);
        }
        next++;
      }
    } catch (e) { log('loop error', e.message); }
    await sleep(1000);
  }
})();
