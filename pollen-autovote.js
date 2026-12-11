#!/usr/bin/env node
// Pollen Cup prize: @pollenpatron auto-upvotes the new ROOT posts of the contest winners while their prize lasts.
// Open source (MIT) · AI-generated with Claude (Anthropic), reviewed by a human · https://github.com/hiveb3/beecounter
//
// The list lives in pollen-autovote.json ({ "account": { "until": "2026-12-28T00:30:00Z", "why": "..." } }),
// written by pollen-cup.js and re-read every minute. Expired entries are ignored.
// Followers of the @pollenpatron trail (peakd.com/me/autovote) follow these upvotes if they chose to.
// Rules: 100% vote, root posts only, edits ignored, never a post already voted by another swarm bee
// (one swarm vote per post, see swarm-policy.md).
// Run: pm2 start /opt/hive-block-producer/run-with-key.sh --name pollen-autovote -- /root/beecounter/pollen-autovote.js
// Kill switch: create /root/beecounter/POLLEN_STOP
const { Client, PrivateKey } = require('@hiveio/dhive');
const fs = require('fs');
const path = require('path');

const VOTER = 'pollenpatron';
const WEIGHT = 10000;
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

async function vote(author, permlink) {
  const id = `${author}/${permlink}`;
  if (state.voted[id] || fs.existsSync(STOP)) return;
  state.voted[id] = new Date().toISOString(); save();
  try {
    const r = await client.broadcast.vote({ voter: VOTER, author, permlink, weight: WEIGHT }, key);
    log(`voted ${VOTER} 100% on @${id} (tx ${r.id})`);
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
