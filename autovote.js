// Autovote: upvote new ROOT posts of chosen authors as soon as they appear in a block
// (head block, polled every second -> vote broadcast ~1-3 s after the post's block).
// Edits are ignored (already-voted state + chain check). Signs with hive3's posting key
// (posting authority on the swarm accounts).
// Env: AUTOVOTE_AUTHORS=acgalarza  AUTOVOTE_VOTER=hive3  AUTOVOTE_WEIGHT=100 (%)  AUTOVOTE_COMMENTS=0
// Run: pm2 start /opt/hive-block-producer/run-with-key.sh --name autovote -- /root/beecounter/autovote.js
const { Client, PrivateKey } = require('@hiveio/dhive');
const fs = require('fs');
const path = require('path');
const AUTHORS = new Set((process.env.AUTOVOTE_AUTHORS || 'acgalarza').split(',').map(s => s.trim().toLowerCase()));
const VOTER = process.env.AUTOVOTE_VOTER || 'hive3';
const WEIGHT = Math.round(+(process.env.AUTOVOTE_WEIGHT || 100) * 100);
const COMMENTS = process.env.AUTOVOTE_COMMENTS === '1';
const STATE = path.join(__dirname, 'autovote-state.json');
const NODES = ['https://api.hive.blog', 'https://api.deathwing.me', 'https://api.openhive.network'];
const client = new Client(NODES, { timeout: 4000, failoverThreshold: 2 });
const key = PrivateKey.fromString(process.env.HIVE3_POSTING_KEY);
const log = (...a) => console.log(new Date().toISOString(), ...a);
const state = (() => { try { return JSON.parse(fs.readFileSync(STATE, 'utf8')); } catch { return { voted: {} }; } })();
const save = () => fs.writeFileSync(STATE, JSON.stringify(state, null, 1));
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function vote(author, permlink) {
  const id = `${author}/${permlink}`;
  if (state.voted[id]) return;
  state.voted[id] = new Date().toISOString(); save();
  try {
    const r = await client.broadcast.vote({ voter: VOTER, author, permlink, weight: WEIGHT }, key);
    log(`voted ${VOTER} ${WEIGHT / 100}% on @${id} (tx ${r.id})`);
  } catch (e) {
    if (/already voted|same as existing|You have already/i.test(e.message)) log(`already voted @${id}`);
    else { log(`vote FAILED @${id}: ${e.message}`); delete state.voted[id]; save(); }
  }
}

(async () => {
  log(`autovote start: authors=${[...AUTHORS]} voter=${VOTER} weight=${WEIGHT / 100}% comments=${COMMENTS}`);
  let next = (await client.database.getDynamicGlobalProperties()).head_block_number;
  for (;;) {
    try {
      const head = (await client.database.getDynamicGlobalProperties()).head_block_number;
      while (next <= head) {
        const ops = await client.database.call('get_ops_in_block', [next, false]);
        for (const o of ops) {
          const [type, op] = o.op;
          if (type !== 'comment' || !AUTHORS.has(op.author)) continue;
          if (op.parent_author !== '' && !COMMENTS) continue;
          // skip edits of older posts: a brand-new post has created == last_update
          const post = await client.call('condenser_api', 'get_content', [op.author, op.permlink]);
          if (post && post.created !== post.last_update) continue;
          if (post && post.active_votes && post.active_votes.some(v => v.voter === VOTER)) continue;
          await vote(op.author, op.permlink);
        }
        next++;
      }
    } catch (e) { log('loop error', e.message); }
    await sleep(1000);
  }
})();
