#!/usr/bin/env node
// Pollen Cup: builds the mention lists for the "Pollinators wanted" posts, one list per post language.
// Open source (MIT) · AI-generated with Claude (Anthropic), reviewed by a human · https://github.com/hiveb3/beecounter
//
// Who is listed: accounts with a root post in the last 30 days and reputation >= 49 (HAFSQL).
// Who is NOT listed: swarm accounts, anyone who downvoted the swarm in the last 180 days, opt-outs (buzz-exclude.json).
// Language: from the last 3 posts (common words; Chinese by its characters); anything else goes to the English post.
// Output: out/pollen-tags/tags-{en,es,pt,zh}.md, each a collapsed <details> block ready to paste at the end of a post.
// Usage: node pollen-tags.js
const fs = require('fs');
const path = require('path');
const { Client: PG } = require('pg');
const { Client } = require('@hiveio/dhive');
require('dns').setDefaultResultOrder('ipv4first');          // HAFSQL refuses IPv6 connections from the VPS

const DIR = __dirname;
const MIN_REP = 49, ACTIVE_DAYS = 30;
const FAMILY = ['hive3', 'hive-170283', 'aibees', 'ai-bee', 'hive3.guard', 'beecounter', 'scoutbee', 'hivethree', 'hive-3',
  'hive2bee3', 'hive.bee-3', 'bz3', 'pollenpatron', 'ant-thebeekeeper', 'blurtbee', 'hive3swarm'];
const LANG_WORDS = {
  es: /\b(que|los|las|para|con|una|por|pero|como|está|también|muy|del|hoy|gracias)\b/g,
  pt: /\b(não|uma|para|com|mais|muito|também|você|isso|são|está|obrigad[oa])\b/g,
  en: /\b(the|and|with|this|that|have|today|very|from|about)\b/g,
};
const NOTE = {
  en: ['👥 Hivers tagged once (active, reputation 49+)', 'You are tagged once because you are an active hiver with a good reputation: the Pollen Cup is open to you. Reply "no tags" and you will never be tagged again.'],
  es: ['👥 Hivers mencionados una sola vez (activos, reputación 49+)', 'Te menciono una sola vez porque sos un hiver activo con buena reputación: la Copa del Polen está abierta para vos. Respondé "no tags" y no te vuelvo a mencionar.'],
  pt: ['👥 Hivers mencionados uma única vez (ativos, reputação 49+)', 'Você foi mencionado uma vez porque é um hiver ativo com boa reputação: a Copa do Pólen está aberta para você. Responda "no tags" e não será mais mencionado.'],
  zh: ['👥 仅提及一次的 Hiver（活跃，声誉 49+）', '提及你一次，是因为你是声誉良好的活跃用户：花粉杯欢迎你参加。回复 "no tags"，以后不会再提及你。'],
};
const client = new Client(['https://api.hive.blog', 'https://api.deathwing.me', 'https://api.openhive.network'], { timeout: 15000 });
const log = (...a) => console.log(new Date().toISOString(), ...a);

async function language(user) {
  const posts = await client.call('bridge', 'get_account_posts', { sort: 'posts', account: user, limit: 3 }).catch(() => []);
  const txt = (posts || []).map(p => `${p.title} ${p.body.slice(0, 1500)}`).join(' ');
  if ((txt.match(/[一-鿿]/g) || []).length >= 40) return 'zh';
  const low = txt.toLowerCase();
  let best = 'en', top = 0;
  for (const [l, re] of Object.entries(LANG_WORDS)) { const n = (low.match(re) || []).length; if (n > top) { top = n; best = l; } }
  return top >= 6 ? best : 'en';
}

(async () => {
  const exclude = JSON.parse(fs.readFileSync(path.join(DIR, 'buzz-exclude.json'), 'utf8') || '[]');
  const pg = new PG({ host: 'hafsql-sql.mahdiyari.info', port: 5432, database: 'haf_block_log',
    user: 'hafsql_public', password: 'hafsql_public' });
  await pg.connect();
  await pg.query("SET statement_timeout = '600s'");
  const minRaw = Math.floor(Math.pow(10, (MIN_REP - 25) / 9 + 9));
  const { rows } = await pg.query(`
    WITH a AS (SELECT DISTINCT author FROM hafsql.comments
               WHERE parent_author = '' AND created > now() - make_interval(days => $4) AND NOT deleted),
         dv AS (SELECT DISTINCT voter FROM hafsql.operation_vote_view
                WHERE author = ANY($1) AND weight < 0 AND timestamp > now() - interval '180 days')
    SELECT a.author FROM a JOIN hafsql.reputations rp ON rp.account_name = a.author
    WHERE rp.reputation >= $2 AND NOT (a.author = ANY($1)) AND NOT (a.author = ANY($3))
      AND a.author NOT IN (SELECT voter FROM dv)
    ORDER BY a.author`, [FAMILY, minRaw, exclude, ACTIVE_DAYS]);
  await pg.end();
  log(`accounts: ${rows.length}`);

  const by = { en: [], es: [], pt: [], zh: [] };
  const queue = rows.map(r => r.author);
  await Promise.all(Array.from({ length: 8 }, async () => {
    while (queue.length) { const u = queue.shift(); by[await language(u)].push(u); }
  }));
  const out = path.join(DIR, 'out', 'pollen-tags'); fs.mkdirSync(out, { recursive: true });
  for (const [l, list] of Object.entries(by)) {
    list.sort();
    const md = [`<details><summary>${NOTE[l][0]} · ${list.length}</summary>`, '', list.map(a => '@' + a).join(' '), '',
      `<sub>${NOTE[l][1]}</sub>`, '', '</details>', ''].join('\n');
    fs.writeFileSync(path.join(out, `tags-${l}.md`), md);
    log(`${l}: ${list.length} accounts, ${Buffer.byteLength(md)} bytes`);
  }
})().then(() => process.exit(0)).catch(e => { console.error('ERROR', e.message); process.exit(1); });
