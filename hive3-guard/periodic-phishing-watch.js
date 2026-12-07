#!/usr/bin/env node
// Open source (MIT) · AI-generated with Claude (Anthropic), reviewed by a human
/**
 * Hourly sentinel: queries HiveSQL for CONFIRMED scam domains (fixed list,
 * no heuristic guessing), flags any post not already in
 * flag-phishing-state.json, then sleeps an hour.
 *
 * Auto-flags without per-run human review because the domain list itself
 * is the human-reviewed gate. Adding a NEW domain is a manual, deliberate
 * edit — this script never invents new domains on its own.
 *
 * False-positive guards (v2):
 *   1. Family accounts are never flagged (FAMILY + optional exclude-accounts.json).
 *   2. Warning posts are not scam posts. When every mention of the domain sits
 *      next to warning words (fake, scam, phishing, watch out...):
 *      - named only in the text      -> ignored
 *      - with a live clickable link  -> review-queue.json, a human decides
 *      Only posts that mention the domain WITHOUT warning words are flagged.
 *   3. Single posts can be whitelisted in exclude-posts.json ("author/permlink").
 *   4. unflag.json: list of "author/permlink" flagged by mistake. On each tick
 *      the warning comment is deleted (or blanked if it can't be deleted)
 *      and the downvote is removed.
 *
 * v3: dynamic downvote weight. The downvote pool of VOTER is split across the
 *     whole queue of the tick: few posts -> up to 100%, a big spam wave -> a
 *     smaller % so every post gets its downvote, never touching upvote mana.
 *
 * v3.1: every warning comment is published with 100% beneficiary @null
 *     (the swarm burns its own author rewards while the downvote storm lasts).
 *
 * Keys and credentials are read only from environment variables (see .env.example).
 */

// Polyfill for Node < 22 (keeps Node 18 working) — a dependency of mssql uses it.
if (!Promise.withResolvers) {
  Promise.withResolvers = function () {
    let resolve, reject;
    const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
  };
}

const sql = require('mssql');
const { Client, PrivateKey } = require('@hiveio/dhive');
const fs = require('fs');
const path = require('path');

const CONFIRMED_SCAM_DOMAINS = [
  'claim-hive.blog',
  't.co/8eD7gFzqKd',
  't.co/575UTM6QHz',   // -> claim-hive.blog, "Recognition of Excellence / Claim Rewards" spam by @dianypds (166 replies, 18 Nov 2026)
];

// The hive3 swarm: never flagged, whatever they write.
const FAMILY = [
  'hive3', 'hive3.guard', 'ant-thebeekeeper', 'blurtbee', 'beecounter',
  'scoutbee', 'pollenpatron', 'hive-170283',
];

const CHECK_INTERVAL_MS = 60 * 60 * 1000; // 1 hour
const LOOKBACK_DAYS = 2; // overlap window, wider than the interval, so nothing slips through a missed run
const FLAGGER = process.env.FLAGGER || 'hive3.guard';
const SIGNATURE = '\n\n---\n<sub>🤖 Automated security notice by @hive3.guard · downvote by @pollenpatron · both operated by @hive3 · 🔥 author rewards burned (100% to @null)</sub>\n\n<sub>🐝🛡️ Want to help protect the hive? Bzzz, join the warrior bee swarm: follow the @pollenpatron downvote trail on [PeakD](https://peakd.com/me/autovote)</sub>\n\n<sub>🐝🛡️ ¿Quieres ayudar a proteger la colmena? Bzzz, únete al enjambre de abejas guerreras: sigue el downvote trail de @pollenpatron en [PeakD](https://peakd.com/me/autovote)</sub>\n\n<sub>🐝🛡️ 想一起守护蜂巢吗？嗡嗡，加入战士蜜蜂群：在 [PeakD](https://peakd.com/me/autovote) 跟随 @pollenpatron 的点踩队列</sub>';
const VOTER = process.env.VOTER || FLAGGER;
const VOTER_KEY = process.env.VOTER_POSTING_KEY ? PrivateKey.fromString(process.env.VOTER_POSTING_KEY) : null;
const BURN = [{ account: 'null', weight: 10000 }];   // 100% of the author reward burned
const warningBody = d => d.startsWith('t.co/')
  ? `⚠️ Heads up: the link in this post (**${d}**) is a short link that leads to a confirmed phishing/scam site. There is no reward to claim: please don't click it and never enter your keys there. Flagging for moderators to review. 🐝`
  : `⚠️ Heads up: this post links to **${d}**, a confirmed phishing/scam site. Please don't click it and never enter your keys there. Flagging for moderators to review. 🐝`;
// Dynamic downvote weight (v3): the downvote pool of VOTER is shared across the whole queue.
// A 100% downvote uses 2% of full mana = 8% of the downvote pool (pool = 25% of full mana).
// Few posts -> up to 100%; a big spam wave -> the pool (down to DV_FLOOR) is split evenly,
// so every post in the queue gets its downvote within this tick, without touching upvote mana.
const DV_MAX = 100;     // % max per post
const DV_MIN = 1;       // % min per post (even with an empty pool, the downvote still marks the scam)
const DV_FLOOR = 10;    // % of downvote pool always kept in reserve
const DV_POOL_COST = 8; // % of pool used by one 100% downvote
const COMMENT_SPACING_MS = 3500;
const RC_FLOOR = 25; // % of RC kept for the flagger: below it only the downvote is cast, the warning waits for the next tick
const STATE_FILE = path.join(__dirname, 'flag-phishing-state.json');
const EXCLUDE_ACCOUNTS_FILE = path.join(__dirname, 'exclude-accounts.json');
const EXCLUDE_POSTS_FILE = path.join(__dirname, 'exclude-posts.json');
const UNFLAG_FILE = path.join(__dirname, 'unflag.json');
const REVIEW_FILE = path.join(__dirname, 'review-queue.json');
// anyx.io dropped: HTTP 502s destabilized dhive's failover.
const NODES = ['https://api.hive.blog', 'https://api.deathwing.me', 'https://api.syncad.com', 'https://api.openhive.network'];

const sqlConfig = {
  server: process.env.HIVESQL_SERVER,
  database: process.env.HIVESQL_DB,
  user: process.env.HIVESQL_USER,
  password: process.env.HIVESQL_PASSWORD,
  options: { encrypt: true, trustServerCertificate: true },
  requestTimeout: 280000,
  connectionTimeout: 30000,
};

const POSTING_KEY = process.env.HIVE3_POSTING_KEY;
if (!POSTING_KEY && require.main === module) {
  console.error('Set HIVE3_POSTING_KEY (see .env.example).');
  process.exit(1);
}
const key = POSTING_KEY ? PrivateKey.fromString(POSTING_KEY) : null;
const client = new Client(NODES);

const readJson = (f, dflt) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return dflt; } };
function loadState() { const s = readJson(STATE_FILE, { handled: {} }); s.handled ||= {}; s.unflagged ||= {}; return s; }
function saveState(state) { fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2)); }
function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }
async function downvotePercent(acc) {
  try {
    const [a] = await client.database.getAccounts([acc]);
    const v = parseFloat(a.vesting_shares) - parseFloat(a.delegated_vesting_shares) + parseFloat(a.received_vesting_shares);
    const max = v * 1e6 / 4, m = a.downvote_manabar;
    const cur = Math.min(max, +m.current_mana + max * (Date.now() / 1000 - m.last_update_time) / 432000);
    return max ? cur / max * 100 : 0;
  } catch { return 50; }
}
async function dynamicWeight(queueLen) {
  const pool = await downvotePercent(VOTER);
  const pct = Math.max(DV_MIN, Math.min(DV_MAX, Math.floor((pool - DV_FLOOR) / (queueLen * DV_POOL_COST / 100))));
  console.log(`[${new Date().toISOString()}] downvote pool ${pool.toFixed(1)}%, queue ${queueLen} -> ${pct}% per post`);
  return -pct * 100;
}
async function rcPercent(acc) {
  try {
    const r = await client.call('rc_api', 'find_rc_accounts', { accounts: [acc] });
    const x = r.rc_accounts[0], max = +x.max_rc, m = x.rc_manabar;
    const cur = Math.min(max, +m.current_mana + max * (Date.now() / 1000 - m.last_update_time) / 432000);
    return max ? cur / max * 100 : 0;
  } catch { return 100; }   // RC unknown: don't block the warning
}
const esc = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// ---------- detection ----------
// strong words only: "don't miss" / "never again" are typical scam bait, so they don't count
const WARNING_WORDS = /\b(fake|scam|scams|scammers?|phishing|phish|fraud|fraudulent|beware|warning|watch out|malicious|steals?|stolen|avoid)\b/i;

// destinations a reader can actually click
function linkTargets(body) {
  const out = [];
  for (const m of body.matchAll(/\]\(\s*<?([^)\s>]+)/g)) out.push(m[1]);                       // [text](url)
  for (const m of body.matchAll(/href\s*=\s*["']?([^"'\s>]+)/gi)) out.push(m[1]);              // <a href=url>
  for (const m of body.matchAll(/^\s*\[[^\]]+\]:\s*(\S+)/gm)) out.push(m[1]);                  // [ref]: url
  for (const m of body.matchAll(/\b(?:https?:\/\/|www\.)[^\s)<>"'\]]+/gi)) out.push(m[0]);     // bare URL
  return out.map(u => u.toLowerCase());
}

// returns { domain, verdict } where verdict is 'flag' (promotes the scam) or
// 'review' (only warns about it: never auto-flagged, a human decides), or null when safe
function scamHit(body) {
  const text = String(body || '');
  const low = text.toLowerCase();
  const targets = linkTargets(text);
  let review = null;
  for (const d of CONFIRMED_SCAM_DOMAINS) {
    const dl = d.toLowerCase();
    const mentions = [...low.matchAll(new RegExp(`(?<![a-z0-9-])${esc(dl)}(?![a-z0-9-])`, 'g'))];
    if (!mentions.length) continue;
    const hostRe = new RegExp(`(^|[/.@\\s"'(<])${esc(dl)}($|[/?#\\s"')>:])`);
    const clickable = targets.some(t => hostRe.test(' ' + t));
    // a mention is "warned" when the text around it carries warning words (fake, scam, watch out...)
    const allWarned = mentions.every(m => WARNING_WORDS.test(low.slice(Math.max(0, m.index - 200), m.index + dl.length + 200)));
    if (!allWarned) return { domain: d, verdict: 'flag' };
    if (clickable) review = review || { domain: d, verdict: 'review' };   // warns but with a live link: human check
  }
  return review;
}

function excluded(r) {
  const accounts = new Set([...FAMILY, FLAGGER, VOTER, ...readJson(EXCLUDE_ACCOUNTS_FILE, [])].map(a => String(a).toLowerCase()));
  const posts = new Set(readJson(EXCLUDE_POSTS_FILE, []));
  return accounts.has(String(r.author).toLowerCase()) || posts.has(`${r.author}/${r.permlink}`);
}

async function queryCandidates() {
  await sql.connect(sqlConfig);
  const request = new sql.Request();
  CONFIRMED_SCAM_DOMAINS.forEach((d, i) => request.input(`d${i}`, sql.NVarChar, `%${d}%`));
  const clauses = CONFIRMED_SCAM_DOMAINS.map((_, i) => `body LIKE @d${i}`).join(' OR ');
  const result = await request.query(`
    SELECT author, permlink, created, body
    FROM Comments
    WHERE created > DATEADD(day, -${LOOKBACK_DAYS}, GETDATE())
      AND (${clauses})
    ORDER BY created DESC
  `);
  await sql.close();
  const out = [], review = [];
  for (const r of result.recordset) {
    if (excluded(r)) continue;
    const hit = scamHit(r.body);
    if (!hit) continue;
    (hit.verdict === 'flag' ? out : review).push({ ...r, domain: hit.domain });
  }
  return { out, review };
}

// ---------- flag ----------
async function flagOne(item, state, weight) {
  const key_id = `${item.author}/${item.permlink}`;
  const record = state.handled[key_id] || { commented: false, downvoted: false };
  console.log(`[${new Date().toISOString()}] Flagging ${key_id} (${item.domain})`);

  const rc = record.commented ? 100 : await rcPercent(FLAGGER);
  if (!record.commented && rc < RC_FLOOR) console.log(`  -> RC at ${rc.toFixed(0)}%: warning postponed, downvote only`);
  if (!record.commented && rc >= RC_FLOOR) {
    const replyPermlink = `re-${item.permlink}-flag`.slice(0, 255);
    try {
      // 100% beneficiary @null, set in the same transaction as the comment
      await client.broadcast.sendOperations([
        ['comment', {
          parent_author: item.author, parent_permlink: item.permlink,
          author: FLAGGER, permlink: replyPermlink, title: '', body: warningBody(item.domain) + SIGNATURE,
          json_metadata: JSON.stringify({ app: 'hive3-phishing-watch/3.1', tags: ['hive'] }),
        }],
        ['comment_options', { author: FLAGGER, permlink: replyPermlink, max_accepted_payout: '1000000.000 HBD', percent_hbd: 10000,
          allow_votes: true, allow_curation_rewards: true, extensions: [[0, { beneficiaries: BURN }]] }],
      ], key);
      console.log('  -> comment posted (100% @null)');
      record.commented = true;
    } catch (err) { console.error(`  -> comment FAILED: ${err.message}`); }
  }

  if (!record.downvoted) {
    try {
      await client.broadcast.vote({ voter: VOTER, author: item.author, permlink: item.permlink, weight }, VOTER_KEY || key);
      console.log(`  -> downvote cast (${-weight / 100}%)`);
      record.downvoted = true;
    } catch (err) { console.error(`  -> downvote FAILED: ${err.message}`); }
  }

  state.handled[key_id] = record;
  saveState(state);
  await sleep(COMMENT_SPACING_MS);
}

// ---------- undo a mistaken flag ----------
async function unflagOne(key_id, state) {
  const [author, permlink] = key_id.split('/');
  const replyPermlink = `re-${permlink}-flag`.slice(0, 255);
  const rec = state.unflagged[key_id] || { comment: false, vote: false };
  console.log(`[${new Date().toISOString()}] Unflagging ${key_id}`);
  if (!rec.comment) {
    try {
      await client.broadcast.sendOperations([['delete_comment', { author: FLAGGER, permlink: replyPermlink }]], key);
      console.log('  -> warning comment deleted'); rec.comment = true;
    } catch (err) {
      try {  // a comment with votes or replies can't be deleted: blank it instead
        await client.broadcast.comment({ parent_author: author, parent_permlink: permlink, author: FLAGGER, permlink: replyPermlink, title: '',
          body: '✅ False alarm, sorry! This post only *warns* about a scam site, it is safe. Notice withdrawn. 🐝',
          json_metadata: JSON.stringify({ app: 'hive3-phishing-watch/2.0', tags: ['hive'] }) }, key);
        console.log('  -> warning comment replaced with a retraction'); rec.comment = true;
      } catch (err2) { console.error(`  -> comment undo FAILED: ${err2.message}`); }
    }
  }
  if (!rec.vote) {
    try {
      await client.broadcast.vote({ voter: VOTER, author, permlink, weight: 0 }, VOTER_KEY || key);
      console.log('  -> downvote removed'); rec.vote = true;
    } catch (err) {
      if (/no vote|vote.*not.*exist|same as existing/i.test(err.message)) { rec.vote = true; console.log('  -> no downvote to remove'); }
      else console.error(`  -> downvote undo FAILED: ${err.message}`);
    }
  }
  state.unflagged[key_id] = rec;
  delete state.handled[key_id];
  saveState(state);
  await sleep(COMMENT_SPACING_MS);
}

let running = false;

async function tick() {
  if (running) { console.log(`[${new Date().toISOString()}] previous tick still running, skipping`); return; }
  running = true;
  try {
    const state = loadState();
    for (const k of readJson(UNFLAG_FILE, [])) {
      const u = state.unflagged[k];
      if (!u || !u.comment || !u.vote) await unflagOne(k, state);
    }
    const { out: candidates, review } = await queryCandidates();
    // posts that only WARN about a scam site: logged for a human, never flagged automatically
    const queue = readJson(REVIEW_FILE, {});
    for (const r of review) {
      const k = `${r.author}/${r.permlink}`;
      if (queue[k] || state.handled[k]) continue;
      queue[k] = { domain: r.domain, created: r.created, seen: new Date().toISOString() };
      console.log(`[${new Date().toISOString()}] REVIEW (warning post, not flagged): ${k} (${r.domain})`);
    }
    fs.writeFileSync(REVIEW_FILE, JSON.stringify(queue, null, 2));
    const fresh = candidates.filter(r => {
      const k = `${r.author}/${r.permlink}`, rec = state.handled[k];
      return !state.unflagged[k] && (!rec || !rec.commented || !rec.downvoted);
    });
    if (!fresh.length) {
      console.log(`[${new Date().toISOString()}] no new confirmed-domain posts`);
    } else {
      console.log(`[${new Date().toISOString()}] ${fresh.length} new confirmed-domain post(s), flagging...`);
      const toVote = fresh.filter(r => !(state.handled[`${r.author}/${r.permlink}`] || {}).downvoted).length;
      const weight = toVote ? await dynamicWeight(toVote) : -DV_MIN * 100;
      for (const item of fresh) await flagOne(item, state, weight);
    }
  } catch (err) {
    console.error(`[${new Date().toISOString()}] tick failed: ${err.message}`);
  } finally {
    running = false;
  }
}

module.exports = { scamHit, linkTargets, excluded };

if (require.main === module) {
  console.log(`Starting hourly phishing watch v3.1 (${CONFIRMED_SCAM_DOMAINS.length} confirmed domain(s), ${FAMILY.length} family accounts excluded, dynamic downvote weight, 100% @null). Ctrl+C to stop.`);
  tick();
  setInterval(tick, CHECK_INTERVAL_MS);
}
