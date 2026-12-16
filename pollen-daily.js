#!/usr/bin/env node
// Pollen Cup: one daily message to every pollinator with points, under their latest post or comment,
// with their place in the season leaderboard and the link to the live leaderboard.
// Open source (MIT) · AI-generated with Claude (Anthropic), reviewed by a human · https://github.com/hiveb3/beecounter
//
// Sent by @pollenpatron (signed with @hive3's posting authority), 100% to @null, at most once a day per person,
// only under a post or comment of the last 3 days. Reply "stop" (or "no tags") to any message to stop them for good.
// Usage (VPS): /opt/hive-block-producer/run-with-key.sh /root/beecounter/pollen-daily.js [--live]
//   without --live: prints the messages it would send, sends nothing
// Kill switch: create /root/beecounter/POLLEN_STOP
const fs = require('fs');
const path = require('path');
const { PrivateKey } = require('@hiveio/dhive');
const { SEASON, FAMILY, BOARD_URL, client, standings, log, ts } = require('./pollen-cup.js');

const DIR = __dirname;
const BOT = 'pollenpatron';
const LIVE = process.argv.includes('--live') && !fs.existsSync(path.join(DIR, 'POLLEN_STOP'));
const STATE = path.join(DIR, 'pollen-daily-state.json');
const OPTOUT = path.join(DIR, 'pollen-optout.json');
const MAX_AGE = 3 * 86400e3, MAX_PER_DAY = 150, GAP_MS = 5000;
const CONTEST = '/hive-170283/@hive3/pollinators-wanted-';
const readJSON = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
const sleep = ms => new Promise(r => setTimeout(r, ms));

const LANG_WORDS = {
  es: /\b(que|los|las|para|con|una|por|pero|como|está|también|muy|del|hoy|gracias)\b/g,
  pt: /\b(não|uma|para|com|mais|muito|também|você|isso|são|está|obrigad[oa])\b/g,
  en: /\b(the|and|with|this|that|have|today|very|from|about)\b/g,
};
function language(txt) {
  if ((txt.match(/[一-鿿]/g) || []).length >= 20) return 'zh';
  const low = txt.toLowerCase(); let best = 'en', top = 0;
  for (const [l, re] of Object.entries(LANG_WORDS)) { const n = (low.match(re) || []).length; if (n > top) { top = n; best = l; } }
  return top >= 4 ? best : 'en';
}

function message(l, r) {
  const { rank, of, total, week, canWin } = r;
  const T = {
    en: [`🌼 **Pollen Cup**: you are **#${rank}** of ${of} pollinators, with **${total} ${total === 1 ? 'point' : 'points'}** this season (${week} this week). Thank you for helping the swarm!`,
      canWin ? `You're in this week's draw. 🏆` : `Reblog a swarm post this week to enter the draw. 🔁`,
      `📊 [Live leaderboard](${BOARD_URL}?lang=en) · 📜 [Rules](${CONTEST}en)`,
      `<sub>Daily automated update from the hive3 swarm, 100% to @null. Reply "stop" and you won't get it again.</sub>`],
    es: [`🌼 **Copa del Polen**: estás **#${rank}** de ${of} polinizadores, con **${total} ${total === 1 ? 'punto' : 'puntos'}** en la temporada (${week} esta semana). ¡Gracias por ayudar al enjambre!`,
      canWin ? `Estás en el sorteo de esta semana. 🏆` : `Rebloggeá un post del enjambre esta semana para entrar en el sorteo. 🔁`,
      `📊 [Clasificación en vivo](${BOARD_URL}?lang=es) · 📜 [Reglas](${CONTEST}es)`,
      `<sub>Aviso diario automático del enjambre hive3, 100% a @null. Respondé "stop" y no lo vas a recibir más.</sub>`],
    pt: [`🌼 **Copa do Pólen**: você está em **#${rank}** de ${of} polinizadores, com **${total} ${total === 1 ? 'ponto' : 'pontos'}** na temporada (${week} nesta semana). Obrigado por ajudar o enxame!`,
      canWin ? `Você está no sorteio desta semana. 🏆` : `Dê reblog em um post do enxame nesta semana para entrar no sorteio. 🔁`,
      `📊 [Classificação ao vivo](${BOARD_URL}?lang=pt) · 📜 [Regras](${CONTEST}pt)`,
      `<sub>Aviso diário automático do enxame hive3, 100% para @null. Responda "stop" e não receberá mais.</sub>`],
    zh: [`🌼 **花粉杯**：你在 ${of} 位授粉者中排名 **第 ${rank}**，本季 **${total} 分**（本周 ${week} 分）。感谢你帮助蜂群！`,
      canWin ? `你已进入本周抽奖。🏆` : `本周转发一篇蜂群文章即可参加抽奖。🔁`,
      `📊 [实时排行榜](${BOARD_URL}?lang=zh) · 📜 [规则](${CONTEST}zh)`,
      `<sub>hive3 蜂群每日自动通知，收益 100% 归 @null。回复 "stop" 即不再收到。</sub>`],
  };
  return T[l].join('\n\n');
}

async function target(account, optout) {                 // newest post or comment of the last 3 days (and opt-out check)
  const [posts, comments] = await Promise.all([
    client.call('bridge', 'get_account_posts', { sort: 'posts', account, limit: 3 }).catch(() => []),
    client.call('bridge', 'get_account_posts', { sort: 'comments', account, limit: 20 }).catch(() => []),
  ]);
  if ((comments || []).some(c => c.parent_author === BOT && /\b(stop|no tags)\b/i.test(c.body))) { optout.add(account); return null; }
  const all = [...(posts || []), ...(comments || [])]
    .filter(p => p.author === account && Date.now() - ts(p.created) < MAX_AGE && p.parent_author !== BOT && !FAMILY.includes(p.parent_author || ''))
    .sort((a, b) => ts(b.created) - ts(a.created));
  return all[0] || null;
}

(async () => {
  const today = new Date().toISOString().slice(0, 10);
  if (Date.now() < SEASON.start || Date.now() > SEASON.start + SEASON.weeks * 7 * 86400e3 + 86400e3) { log('outside the season: nothing to send'); return; }
  const state = readJSON(STATE, {}), optout = new Set(readJSON(OPTOUT, []));
  const st = await standings();
  const of = st.ranked.length;
  log(`pollinators with points: ${of}, live=${LIVE}`);
  const key = LIVE ? PrivateKey.fromString(process.env.HIVE3_POSTING_KEY) : null;
  let sent = 0;
  for (let i = 0; i < st.ranked.length && sent < MAX_PER_DAY; i++) {
    const [a, total] = st.ranked[i];
    if (optout.has(a) || state[a] === today) continue;
    const t = await target(a, optout);
    if (!t) continue;
    const body = message(language(`${t.title || ''} ${t.body.slice(0, 1500)}`), {
      rank: i + 1, of, total, week: st.current.count[a] || 0, canWin: st.current.canWin.has(a) });
    const permlink = `re-${a.replace(/\./g, '-')}-pollen-cup-${today.replace(/-/g, '')}`;
    if (!LIVE) { log(`DRY @${a} #${i + 1} under @${t.author}/${t.permlink}\n${body}\n`); sent++; continue; }
    try {
      await client.broadcast.sendOperations([
        ['comment', { parent_author: t.author, parent_permlink: t.permlink, author: BOT, permlink, title: '', body,
          json_metadata: JSON.stringify({ app: 'pollen-cup/1.0', tags: ['pollencup'] }) }],
        ['comment_options', { author: BOT, permlink, max_accepted_payout: '1000000.000 HBD', percent_hbd: 10000,
          allow_votes: true, allow_curation_rewards: true, extensions: [[0, { beneficiaries: [{ account: 'null', weight: 10000 }] }]] }],
      ], key);
      state[a] = today; sent++;
      fs.writeFileSync(STATE, JSON.stringify(state, null, 1));
      log(`sent to @${a} (#${i + 1}) under @${t.author}/${t.permlink}`);
    } catch (e) { log(`FAILED @${a}: ${e.message}`); }
    await sleep(GAP_MS);
  }
  fs.writeFileSync(OPTOUT, JSON.stringify([...optout].sort(), null, 1));
  log(`done: ${sent} messages${LIVE ? '' : ' (dry run)'}, opt-outs: ${optout.size}`);
})().then(() => process.exit(0)).catch(e => { console.error('ERROR', e.message || e); process.exit(1); });
