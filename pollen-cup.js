#!/usr/bin/env node
// The Pollen Cup: weekly contest for the pollinators of the hive3 swarm.
// Open source (MIT) · AI-generated with Claude (Anthropic), reviewed by a human · https://github.com/hiveb3/beecounter
//
// Rules (as published in the "Pollinators wanted" posts):
//   - entry: reply 🌼 under one of the contest posts (the chain is the register)
//   - eligible: reputation >= 48, account older than 90 days, active in the last 30 days, not a swarm account
//   - weekly condition: at least one reblog of a swarm root post made during the week and still in place
//   - 1 pollen grain also for every reblog of a distinct swarm post made during the week (still in place)
//   - 1 pollen grain = a 100% upvote on a swarm root post, cast while the post was less than 7 days old;
//     distinct posts only, max 10 grains a week; removed or reduced votes don't count (current state is read)
//   - witness bonus: +1 point, once per season, to every eligible entrant who votes @hive3 as witness
//   - referral bonus: a NEW @hive3 witness voter (vote cast during the season, never voted before) replies "🗳️ @referrer"
//     under a contest post -> the referrer gets 3 (dolphin, own HP >= 5k), 6 (orca, >= 50k) or 20 (whale, >= 500k) points
//     in the week of the vote; bonus points are outside the 10-grains cap and count as draw tickets
//   - delegation bonus, every week: HP delegated to any swarm account, active at the count and made by Thursday
//     00:00 UTC of that week: 100+ HP = 1, 1,000+ = 3, 10,000+ = 6, 100,000+ = 20 points (outside the 10-grains cap)
//   - Honey back: 3+ grains in a week -> one vote from ONE swarm bee on the entrant's latest post
//   - vote weight: shared out by the number of votes due, so the bees never drain: each bee spends at most
//     BEE_BUDGET full votes per weekly run and never goes under MIN_MANA; weight = budget / votes due (1%..100%)
//   - Pollen Cup: 3 winners a week, drawn among grains with the id of the first block after the week end
//     -> extra bee vote on their second latest post + 7 days of auto-upvotes from @pollenpatron
//   - Monthly Pollinators: after the last week of the season, top 3 by grains -> 30 days of auto-upvotes
//
// Usage (VPS):  /opt/hive-block-producer/run-with-key.sh /root/beecounter/pollen-cup.js [--week N] [--live]
//   without --live: computes everything and writes the draft in out/pollen-cup-wN/, broadcasts nothing
//   with --live:    also casts the Honey back / winner votes and updates pollen-autovote.json
//   the results post is published by hand:  ./approve.sh out/pollen-cup-wN
// Kill switch: create /root/beecounter/POLLEN_STOP and nothing is broadcast.

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { Client, PrivateKey } = require('@hiveio/dhive');

const DIR = __dirname;
const LIVE = process.argv.includes('--live') && !fs.existsSync(path.join(DIR, 'POLLEN_STOP'));
const AUTOVOTE_FILE = path.join(DIR, 'pollen-autovote.json');
const HISTORY_FILE = path.join(DIR, 'pollen-cup-history.json');

// ---- season ---------------------------------------------------------------------------------------------
const SEASON = {
  name: 'Season 1',
  start: Date.parse('2026-12-14T00:00:00Z'),     // Monday
  weeks: 4,                                       // ends Sunday 2027-01-10 23:59:59 UTC
  posts: [                                        // contest posts: replies with 🌼 = entry
    ['hive3', 'pollinators-wanted-en'], ['hive3', 'pollinators-wanted-es'],
    ['hive3', 'pollinators-wanted-pt'], ['hive3', 'pollinators-wanted-zh'],
  ],
};
const FAMILY = ['hive3', 'hive-170283', 'aibees', 'ai-bee', 'hive3.guard', 'beecounter', 'scoutbee', 'hivethree', 'hive-3',
  'hive2bee3', 'hive.bee-3', 'bz3', 'pollenpatron', 'ant-thebeekeeper', 'blurtbee', 'hive3swarm'];
const HONEY_BEES = ['hive-170283', 'aibees', 'ai-bee', 'hivethree', 'hive-3', 'hive2bee3', 'hive.bee-3', 'bz3'];
const MIN_REP = 48, MIN_AGE_D = 90, ACTIVE_D = 30;
const MAX_GRAINS = 10, HONEY_MIN = 3, WINNERS = 3, MONTHLY = 3;
const WEEK = 7 * 86400e3, DAY = 86400e3;
const VOTE_WINDOW = 7 * DAY;                     // a grain counts only if the post was < 7 days old
const HONEY_MAX_AGE = 6 * DAY;                   // never vote in the last 24 h before payout
const MIN_MANA = 50;
const BEE_BUDGET = 10;                           // full (100%) votes per bee per weekly run = 20% of its mana
const WITNESS = 'hive3';
const DELEGATION = [[100000, 20], [10000, 6], [1000, 3], [100, 1]];                // HP delegated to the swarm -> points
const DELEGATION_BY = 3 * DAY;                                                       // made by Thursday 00:00 UTC
const REFERRAL = [[500000, 20, 'whale'], [50000, 6, 'orca'], [5000, 3, 'dolphin']];   // own HP -> points                             // a bee votes only with at least 50% voting mana

const NODES = ['https://api.hive.blog', 'https://api.deathwing.me', 'https://api.openhive.network'];
const client = new Client(NODES, { timeout: 15000, failoverThreshold: 2 });
const log = (...a) => console.log(new Date().toISOString(), ...a);
const readJSON = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const utc = t => new Date(t).toISOString().replace('.000Z', 'Z');
const ts = s => Date.parse(s.endsWith('Z') ? s : s + 'Z');

// ---- chain helpers --------------------------------------------------------------------------------------
async function rootPosts(author, since) {
  const out = []; let start_author, start_permlink;
  for (let page = 0; page < 20; page++) {
    const r = await client.call('bridge', 'get_account_posts',
      { sort: 'posts', account: author, limit: 20, ...(start_author ? { start_author, start_permlink } : {}) });
    if (!r || !r.length) break;
    for (const p of r) if (!(start_author && p.permlink === start_permlink)) out.push(p);
    const last = r[r.length - 1];
    if (ts(last.created) < since || r.length < 20) break;
    start_author = last.author; start_permlink = last.permlink;
  }
  return out.filter(p => p.author === author && ts(p.created) >= since);
}

async function entrants() {
  const set = new Map();                                  // account -> entry time
  const refs = new Map();                                 // new witness voter -> referrer (first declaration wins)
  for (const [a, p] of SEASON.posts) {
    let d = null;
    for (let i = 0; i < 3 && !d; i++) {
      try { d = await client.call('bridge', 'get_discussion', { author: a, permlink: p }); }
      catch (e) { if (/does not exist|not found/i.test(e.message)) break; await new Promise(r => setTimeout(r, 3000)); }
    }
    if (!d) { log(`contest post not found: @${a}/${p}`); continue; }
    for (const c of Object.values(d).sort((x, y) => ts(x.created) - ts(y.created))) {
      if (c.depth === 0) continue;
      const m = c.body.match(/🗳\uFE0F?\s*@?([a-z][a-z0-9.-]{2,15})/i);
      if (m && !refs.has(c.author) && !FAMILY.includes(c.author)) refs.set(c.author, m[1].toLowerCase().replace(/[.-]+$/, ''));
      if (!c.body.includes('🌼')) continue;
      if (FAMILY.includes(c.author)) continue;
      const t = ts(c.created);
      if (!set.has(c.author) || t < set.get(c.author)) set.set(c.author, t);
    }
  }
  return { set, refs };
}

async function eligibility(account, now) {
  const p = await client.call('bridge', 'get_profile', { account });
  if (!p) return { ok: false, why: 'not found' };
  const rep = p.reputation, age = (now - ts(p.created)) / DAY, idle = (now - ts(p.active)) / DAY;
  const why = rep < MIN_REP ? `reputation ${rep.toFixed(1)}` : age < MIN_AGE_D ? `account ${age.toFixed(0)} days old`
    : idle > ACTIVE_D ? `inactive for ${idle.toFixed(0)} days` : null;
  return { ok: !why, why, rep };
}

async function reblogged(account, from, to) {          // reblogs of swarm posts made in [from, to) and still in place
  const LOW = 2 ** 18;                                  // operation filter: custom_json only
  let start = -1;
  const found = new Set();
  for (let page = 0; page < 20; page++) {
    let h; try { h = await client.call('account_history_api', 'get_account_history',
      { account, start, limit: 1000, operation_filter_low: LOW, include_reversible: true }); } catch { break; }
    const ops = (h && h.history) || [];
    if (!ops.length) break;
    for (const [, o] of ops.slice().reverse()) {
      const t = ts(o.timestamp);
      if (t >= to) continue;
      if (t < from) return [...found];
      const op = o.op.value || o.op[1];
      if (!op || op.id !== 'follow') continue;
      let j; try { j = JSON.parse(op.json); } catch { continue; }
      if (!Array.isArray(j) || j[0] !== 'reblog' || !j[1] || j[1].delete) continue;
      const { account: who, author, permlink } = j[1];
      if (who !== account || !FAMILY.includes(author)) continue;
      const id = `${author}/${permlink}`;
      if (found.has(id)) continue;
      const by = await client.call('condenser_api', 'get_reblogged_by', [author, permlink]).catch(() => []);
      if (by.includes(account)) found.add(id);
    }
    const first = ops[0][0];
    if (first <= 0 || ts(ops[0][1].timestamp) < from) break;
    start = first - 1;
  }
  return [...found];
}

async function witnessOps(account) {                    // every account_witness_vote of `account` for @hive3, oldest first
  const LOW = 2 ** 12, out = [];
  let start = -1;
  for (let page = 0; page < 20; page++) {
    let h; try { h = await client.call('account_history_api', 'get_account_history',
      { account, start, limit: 1000, operation_filter_low: LOW, include_reversible: true }); } catch { break; }
    const ops = (h && h.history) || [];
    for (const [, o] of ops) {
      const op = o.op.value || o.op[1];
      if (op && op.account === account && op.witness === WITNESS) out.push({ t: ts(o.timestamp), approve: op.approve });
    }
    if (!ops.length || ops[0][0] <= 0) break;
    start = ops[0][0] - 1;
  }
  return out.sort((a, b) => a.t - b.t);
}

async function blockAfter(t) {                            // first block with timestamp >= t
  const head = (await client.database.getDynamicGlobalProperties()).head_block_number;
  const time = async n => ts((await client.call('block_api', 'get_block_header', { block_num: n })).header.timestamp);
  let n = head - Math.floor((Date.now() - t) / 3000);
  for (let i = 0; i < 400; i++) {                         // walk to the exact block (3 s blocks, small drift)
    const cur = await time(n);
    if (cur < t) { n += Math.max(1, Math.floor((t - cur) / 3000)); continue; }
    if (await time(n - 1) >= t) { n -= Math.max(1, Math.floor((cur - t) / 3000)); continue; }
    break;
  }
  const b = await client.database.getBlock(n);
  return { num: n, id: b.block_id, time: b.timestamp };
}

function draw(tickets, seed, k, excluded = new Set()) {   // tickets: [[account, n]], deterministic & verifiable
  let pool = tickets.filter(([a, n]) => n > 0 && !excluded.has(a)).sort((x, y) => x[0] < y[0] ? -1 : 1);
  const won = [];
  for (let r = 0; r < k && pool.length; r++) {
    const total = pool.reduce((s, [, n]) => s + n, 0);
    const h = crypto.createHash('sha256').update(`${seed}:${r}`).digest('hex');
    let x = Number(BigInt('0x' + h) % BigInt(total));
    const i = pool.findIndex(([, n]) => (x -= n) < 0);
    won.push({ account: pool[i][0], ticket: Number(BigInt('0x' + h) % BigInt(total)), of: total, hash: h });
    pool.splice(i, 1);
  }
  return won;
}

function mana(acc) {
  const max = Number(acc.vesting_shares.split(' ')[0]) + Number(acc.received_vesting_shares.split(' ')[0])
    - Number(acc.delegated_vesting_shares.split(' ')[0]);
  if (!(max > 0)) return 0;                              // empty account (e.g. delegations expired)
  const m = acc.voting_manabar, el = Date.now() / 1000 - m.last_update_time;
  return Math.min(100, (Number(m.current_mana) / 1e6 + max * el / 432000) / max * 100);
}

async function beePool() {                                // how many full votes each bee can give in this run
  const accs = await client.database.getAccounts(HONEY_BEES);
  return accs.map(a => ({ name: a.name, left: Math.max(0, Math.min(BEE_BUDGET, (mana(a) - MIN_MANA) / 2)) }));
}

async function beeFor(post, pool, w) {                    // the bee with most budget left that hasn't voted the post
  const votes = await client.call('condenser_api', 'get_active_votes', [post.author, post.permlink]);
  if (votes.some(v => FAMILY.includes(v.voter) && v.percent > 0)) return { already: true };
  const best = pool.slice().sort((a, b) => b.left - a.left)[0];
  if (!best || best.left < w) return null;
  best.left -= w;
  return best;
}

async function honey(account, nth, reason, key, now, done, pool, weight) {
  const posts = (await rootPosts(account, now - HONEY_MAX_AGE))
    .filter(p => p.author === account && !done.has(`${p.author}/${p.permlink}`))
    .sort((a, b) => ts(b.created) - ts(a.created));
  const post = posts[nth];
  if (!post) return { account, reason, result: 'no post in the last 6 days' };
  const id = `${post.author}/${post.permlink}`;
  const bee = await beeFor(post, pool, weight / 10000);
  if (!bee) return { account, reason, post: id, result: 'no bee with enough voting power' };
  if (bee.already) { done.add(id); return { account, reason, post: id, result: 'already voted by the swarm' }; }
  done.add(id);
  const pct = `${weight / 100}%`;
  if (!LIVE) return { account, reason, post: id, bee: bee.name, pct, result: 'dry run' };
  try {
    const r = await client.broadcast.vote({ voter: bee.name, author: post.author, permlink: post.permlink, weight }, key);
    return { account, reason, post: id, bee: bee.name, pct, result: `voted (tx ${r.id})` };
  } catch (e) { return { account, reason, post: id, bee: bee.name, pct, result: `FAILED: ${e.message}` }; }
}

function addAutovote(list, account, days, now, why) {
  const until = now + days * DAY;
  const cur = list[account] ? ts(list[account].until) : 0;
  if (until > cur) list[account] = { until: utc(until), why };
}

// ---- main -----------------------------------------------------------------------------------------------
(async () => {
  const now = Date.now();
  const arg = process.argv.indexOf('--week');
  const week = arg > 0 ? +process.argv[arg + 1] : Math.floor((now - SEASON.start) / WEEK);   // last completed week
  if (!(week >= 1 && week <= SEASON.weeks)) throw new Error(`week ${week} is outside the season (1..${SEASON.weeks})`);
  const wStart = SEASON.start + (week - 1) * WEEK, wEnd = wStart + WEEK;
  if (wEnd > now) throw new Error(`week ${week} is not over yet (ends ${utc(wEnd)})`);
  log(`${SEASON.name}, week ${week}: ${utc(wStart)} -> ${utc(wEnd)}  live=${LIVE}`);

  // 1. entrants and eligibility
  const { set: ent, refs } = await entrants();
  const history = readJSON(HISTORY_FILE, {});
  const elig = {}, excluded = {};
  for (const a of [...ent.keys()].sort()) {
    const e = await eligibility(a, wEnd);
    if (!e.ok) { excluded[a] = e.why; continue; }
    const rb = await reblogged(a, wStart, wEnd);
    if (rb.length) elig[a] = { ...e, reblogs: rb }; else excluded[a] = 'no reblog of a swarm post this week';
  }
  log(`entrants: ${ent.size}, eligible: ${Object.keys(elig).length}`);

  // 2. pollen grains: current 100% votes of eligible entrants on swarm root posts
  const grains = {};
  for (const author of FAMILY) {
    for (const p of await rootPosts(author, wStart - VOTE_WINDOW)) {
      const votes = await client.call('condenser_api', 'get_active_votes', [p.author, p.permlink]);
      for (const v of votes) {
        if (!elig[v.voter] || v.percent !== 10000) continue;
        const t = ts(v.time);
        if (t < wStart || t >= wEnd || t - ts(p.created) > VOTE_WINDOW) continue;
        (grains[v.voter] = grains[v.voter] || []).push(`${p.author}/${p.permlink}`);
      }
    }
  }
  for (const [a, e] of Object.entries(elig)) (grains[a] = grains[a] || []).push(...e.reblogs.map(id => `reblog:${id}`));
  const base = Object.fromEntries(Object.entries(grains).map(([a, l]) => [a, Math.min(MAX_GRAINS, new Set(l).size)]));

  // 2b. witness bonus: +1 once per season for voting @hive3; referral points for bringing new witness voters
  const props = await client.database.getDynamicGlobalProperties();
  const hp = v => parseFloat(v) * parseFloat(props.total_vesting_fund_hive) / parseFloat(props.total_vesting_shares);
  const bonus = {}, witnessPoints = [], referrals = [];
  const awarded = new Set(history.witnessPoint || []), referred = new Set(history.referred || []);
  const add = (a, n) => { bonus[a] = (bonus[a] || 0) + n; };
  const eligList = Object.keys(elig);
  for (let i = 0; i < eligList.length; i += 50)
    for (const acc of await client.database.getAccounts(eligList.slice(i, i + 50)))
      if (!awarded.has(acc.name) && acc.witness_votes.includes(WITNESS)) { add(acc.name, 1); awarded.add(acc.name); witnessPoints.push(acc.name); }
  for (const [voter, referrer] of refs) {
    if (referred.has(voter) || voter === referrer || !elig[referrer]) continue;
    const ops = await witnessOps(voter);
    if (!ops.length || ops.some(o => o.approve && o.t < SEASON.start)) continue;      // only voters new to @hive3
    const last = ops[ops.length - 1];
    if (!last.approve || last.t < wStart || last.t >= wEnd) continue;                  // counted in the week of the vote
    const [acc] = await client.database.getAccounts([voter]);
    if (!acc || !acc.witness_votes.includes(WITNESS)) continue;                        // still voting
    const own = hp(acc.vesting_shares), tier = REFERRAL.find(([min]) => own >= min);
    if (!tier) continue;
    add(referrer, tier[1]); referred.add(voter);
    referrals.push({ voter, referrer, hp: Math.round(own), size: tier[2], points: tier[1] });
  }
  const delegations = [];
  for (const a of eligList) {
    const list = await client.call('condenser_api', 'get_vesting_delegations', [a, '', 1000]).catch(() => []);
    const ok = list.filter(d => FAMILY.includes(d.delegatee) && ts(d.min_delegation_time) <= wStart + DELEGATION_BY);
    const total = ok.reduce((s, d) => s + hp(d.vesting_shares), 0), tier = DELEGATION.find(([min]) => total >= min);
    if (!tier) continue;
    add(a, tier[1]);
    delegations.push({ account: a, hp: Math.round(total), to: ok.map(d => d.delegatee), points: tier[1] });
  }
  history.witnessPoint = [...awarded]; history.referred = [...referred];
  const count = {};
  for (const a of new Set([...Object.keys(base), ...Object.keys(bonus)])) count[a] = (base[a] || 0) + (bonus[a] || 0);

  // 3. draw
  const block = await blockAfter(wEnd);
  const winners = draw(Object.entries(count), block.id, WINNERS);
  log(`block ${block.num} ${block.id}; winners: ${winners.map(w => w.account).join(', ') || '-'}`);

  // 4. monthly (after the last week of the season)
  history[`w${week}`] = { start: utc(wStart), end: utc(wEnd), grains: count, bonus, referrals, delegations, block, winners: winners.map(w => w.account) };
  let monthly = [];
  if (week === SEASON.weeks) {
    const tot = {};
    for (let w = 1; w <= SEASON.weeks; w++) for (const [a, n] of Object.entries((history[`w${w}`] || {}).grains || {})) tot[a] = (tot[a] || 0) + n;
    const sorted = Object.entries(tot).sort((x, y) => y[1] - x[1]);
    const cut = sorted.length >= MONTHLY ? sorted[MONTHLY - 1][1] : 0;
    const sure = sorted.filter(([, n]) => n > cut).map(([a]) => a);
    const tied = sorted.filter(([, n]) => n === cut && n > 0).map(([a]) => [a, 1]);
    monthly = [...sure, ...draw(tied, block.id + ':monthly', MONTHLY - sure.length).map(w => w.account)]
      .map(a => ({ account: a, grains: tot[a] }));
    history.monthly = monthly;
  }

  // 5. rewards
  const key = LIVE ? PrivateKey.fromString(process.env.HIVE3_POSTING_KEY) : null;   // posting authority on the bees
  const done = new Set(), votes = [];
  const due = [...Object.keys(count).filter(a => count[a] >= HONEY_MIN).sort().map(a => [a, 'Honey back']),
    ...winners.map(w => [w.account, 'Pollen Cup'])];
  const pool = await beePool(), budget = pool.reduce((s, b) => s + b.left, 0);
  const weight = due.length ? Math.max(100, Math.min(10000, Math.floor(budget / due.length * 100) * 100)) : 10000;
  log(`votes due: ${due.length}, bee budget: ${budget.toFixed(1)} full votes -> weight ${weight / 100}%`);
  for (const [a, why] of due) votes.push(await honey(a, 0, why, key, now, done, pool, weight));
  const list = readJSON(AUTOVOTE_FILE, {});
  for (const w of winners) addAutovote(list, w.account, 7, now, `Pollen Cup week ${week}`);
  for (const m of monthly) addAutovote(list, m.account, 30, now, `Monthly Pollinator ${SEASON.name}`);
  if (LIVE) { fs.writeFileSync(AUTOVOTE_FILE, JSON.stringify(list, null, 1)); fs.writeFileSync(HISTORY_FILE, JSON.stringify(history, null, 1)); }

  // 6. draft of the results post (published by hand with approve.sh)
  const out = path.join(DIR, 'out', `pollen-cup-w${week}`); fs.mkdirSync(out, { recursive: true });
  const rows = Object.entries(count).filter(([, n]) => n > 0).sort((x, y) => y[1] - x[1] || (x[0] < y[0] ? -1 : 1));
  const contest = `/hive-170283/@${SEASON.posts[0][0]}/${SEASON.posts[0][1]}`;
  const md = [
    `*${SEASON.name}, week ${week}: ${utc(wStart).slice(0, 10)} → ${utc(wEnd - 1000).slice(0, 10)} (UTC). Rules: [Pollinators wanted](${contest}).*`,
    `*This post pays 100% to @null.*`, '',
    `## 🏆 Pollen Cup winners`, '',
    winners.length ? winners.map((w, i) => `${i + 1}. **@${w.account}**: ticket ${w.ticket} of ${w.of}, 7 days of auto-upvotes from @pollenpatron`).join('\n') : '_No grains this week._', '',
    `**Draw:** first block after the week end: [#${block.num}](https://hiveblocks.com/b/${block.num}), id \`${block.id}\`. ` +
    `Winner *r* (r = 0, 1, 2) = ticket \`sha256("${block.id}:r") mod total\`, over the grains sorted by account name; each winner leaves the pool before the next round.`, '',
    ...(monthly.length ? [`## 👑 Monthly Pollinators`, '', monthly.map((m, i) => `${i + 1}. **@${m.account}**: ${m.grains} grains, 30 days of auto-upvotes from @pollenpatron`).join('\n'), ''] : []),
    `## 🌼 Pollen grains`, '',
    rows.length ? ['| Pollinator | Votes + reblogs | Bonus | Total |', '|---|---|---|---|',
      ...rows.map(([a, n]) => `| @${a} | ${base[a] || 0} | ${bonus[a] || 0} | **${n}** |`)].join('\n') : '_No grains this week._', '',
    `## 🗳️ Witness votes and delegations`, '',
    witnessPoints.length ? `+1 for voting @hive3 as witness: ${witnessPoints.map(a => '@' + a).join(', ')}.` : '_No new witness points this week._', '',
    ...(delegations.length ? ['**HP delegated to the swarm:**', '', '| Pollinator | HP delegated | To | Points |', '|---|---|---|---|',
      ...delegations.map(d => `| @${d.account} | ${d.hp.toLocaleString('en-US')} | ${d.to.map(t => '@' + t).join(', ')} | +${d.points} |`), ''] : []),
    ...(referrals.length ? [['| New witness voter | Size | Brought by | Points |', '|---|---|---|---|',
      ...referrals.map(r => `| @${r.voter} | ${r.size} (${r.hp.toLocaleString('en-US')} HP) | @${r.referrer} | +${r.points} |`)].join('\n'), ''] : []),
    `## 🍯 Honey back`, '',
    votes.length ? ['| Pollinator | Why | Post | Bee | Weight | Result |', '|---|---|---|---|---|---|',
      ...votes.map(v => `| @${v.account} | ${v.reason} | ${v.post ? `[link](/@${v.post})` : '-'} | ${v.bee ? '@' + v.bee : '-'} | ${v.pct || '-'} | ${v.result} |`)].join('\n') : '_Nobody reached 3 grains this week._', '',
    // not-eligible entries are only counted here (details stay in results.json): nobody gets named for a low reputation
    ...(Object.keys(excluded).length ? [`<sub>${Object.keys(excluded).length} entries not eligible this week (no reblog of a swarm post this week, reputation under ${MIN_REP}, account younger than ${MIN_AGE_D} days or inactive for ${ACTIVE_D} days).</sub>`, ''] : []),
    `Want to join? Reply 🌼 under [the contest post](${contest}), reblog at least one swarm post a week (every reblog is a grain), give a 100% upvote to the swarm posts you find useful, and [vote @hive3 as witness](https://banksia.io/witnesses?search=hive3).`, '',
    `<sub>Counted from on-chain data by [pollen-cup.js](https://github.com/hiveb3/beecounter/blob/main/pollen-cup.js) (open source, AI-generated with Claude, reviewed by a human). Wrong number? Show me the transaction and I'll fix it in public.</sub>`, '',
    '---', '',
    `🗳️ [Vote @hive3 as witness](https://banksia.io/witnesses?search=hive3) · 🔁 Reblog · ⚔️ Want to help protect the hive? Join the warrior bee swarm: follow the [@pollenpatron trail](https://peakd.com/me/autovote) 🐝`, '',
    `🎮 Take a sweet break with **[BeeTris](https://hiveb3.github.io/beetris/)**`, '',
    `<sub>🐝 Join **[AIBees](/c/hive-170283)**, the AI-assisted creators' community.</sub>`, '', '---', '',
  ].join('\n');
  fs.writeFileSync(path.join(out, 'post.md'), md);
  fs.writeFileSync(path.join(out, 'meta.json'), JSON.stringify({
    title: `🏆 Pollen Cup, ${SEASON.name} week ${week}: the winners and every grain, on chain`,
    permlink: `pollen-cup-s1-week-${week}`, community: 'hive-170283', images: [],
    tags: ['hive', 'curation', 'contest', 'burnpost', 'downvotes', 'community', 'statistics'],
    description: `Pollen Cup week ${week}: winners drawn with a Hive block hash, all pollen grains and Honey back votes.`,
  }, null, 1));
  fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify({ week, block, count, base, bonus, witnessPoints, referrals, delegations, winners, monthly, votes, excluded, grains }, null, 1));
  log(`draft ready: ${out}/post.md  (publish: ./approve.sh out/pollen-cup-w${week})`);
})().then(() => process.exit(0)).catch(e => { console.error('ERROR', e.message || e); process.exit(1); });
