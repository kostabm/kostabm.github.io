// ===================== Nevada-wide data =====================
const todayStr = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const evCache = new Map();
function nvEvents(season) {
  const c = evCache.get(season);
  if (c && Date.now() - c.at < 600000) return c.p;
  const p = get(`/events/search/${season}?region=USNV`).then(a => (a || []).sort((x, y) => (x.start || '').localeCompare(y.start || '')));
  p.catch(() => evCache.delete(season));
  evCache.set(season, {p, at: Date.now()});
  return p;
}
async function pool(items, n, fn) {
  const out = new Array(items.length); let i = 0;
  await Promise.all(Array.from({length: Math.min(n, items.length)}, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k]); } }));
  return out;
}
const NV = {season: null, at: 0, p: null, data: null};
function nvData(season, force) {
  if (!force && NV.season === season && NV.p && Date.now() - NV.at < 180000) return NV.p;
  NV.season = season; NV.at = Date.now();
  const p = (async () => {
    const evs = await nvEvents(season);
    const today = todayStr();
    const played = evs.filter(e => (e.start || '9') <= today && !/Kickoff|DemoExhibition|Workshop|VolunteerSignup/i.test(e.type || ''));
    const per = await pool(played, 6, async e => {
      const [teams, matches] = await Promise.all([
        get(`/events/${season}/${e.code}/teams`).catch(() => []),
        get(`/events/${season}/${e.code}/matches`).catch(() => [])]);
      return {e, teams: teams || [], matches: matches || []};
    });
    const data = {season, evs, per, agg: aggregate(per)};
    if (NV.p === p) NV.data = data;
    return data;
  })();
  NV.p = p;
  p.catch(() => { if (NV.p === p) NV.p = null; });
  return p;
}
function aggregate(per) {
  const T = new Map();
  const rec = n => { if (!T.has(n)) T.set(n, {n, w: 0, l: 0, t: 0, evs: [], best: null, scores: [], bestRank: null}); return T.get(n); };
  for (const {e, teams, matches} of per) {
    const ranked = teams.filter(x => x.stats && x.stats.qualMatchesPlayed).length;
    for (const t of teams) {
      const s = t.stats;
      if (!s || !s.qualMatchesPlayed) continue;
      const r = rec(t.teamNumber);
      r.w += s.wins || 0; r.l += s.losses || 0; r.t += s.ties || 0;
      const ph = s.opr ? phaseSplit(s.opr) : null;
      r.evs.push({code: e.code, name: e.name, start: e.start || '', rank: s.rank, of: ranked, ph});
      if (s.rank && (r.bestRank == null || s.rank < r.bestRank)) r.bestRank = s.rank;
    }
    for (const m of matches) {
      if (!m.hasBeenPlayed || !m.scores) continue;
      for (const t of m.teams || []) {
        const v = pts(m.scores, (t.alliance || '').toLowerCase());
        if (v == null) continue;
        const r = rec(t.teamNumber);
        r.scores.push(v);
        if (r.best == null || v > r.best) r.best = v;
      }
    }
  }
  for (const r of T.values()) {
    r.evs.sort((a, b) => a.start.localeCompare(b.start));
    const ok = r.evs.filter(x => x.ph);
    r.ph = ok.length ? ok[ok.length - 1].ph : null;          // strength at the latest event
    r.opr = r.ph ? r.ph.total : null;
    r.avg = r.scores.length ? r.scores.reduce((a, b) => a + b, 0) / r.scores.length : null;
    r.games = r.w + r.l + r.t;
  }
  return T;
}
const isNorth = e => e.leagueCode === 'NN' || /^northern/i.test(e.name || '');
const isSouth = e => e.leagueCode === 'SN' || /^southern/i.test(e.name || '');
const regionMatch = (f, r) => f === 'all' || (f === 'north' ? r === 'Northern Nevada' : r === 'Southern Nevada');

// ===================== Favorites =====================
const favs = () => { try { return JSON.parse(localStorage.getItem('gb-favs') || '[]').filter(n => Number.isInteger(n)); } catch { return []; } };
function toggleFav(n) {
  const f = favs(), i = f.indexOf(n);
  i >= 0 ? f.splice(i, 1) : f.push(n);
  localStorage.setItem('gb-favs', JSON.stringify(f));
  paintFavBtn(); drawFavs(true);
  if (hubTab === 'lb' && NV.data) drawHub();
  toast(i >= 0 ? `Removed ${esc(tName(n))} from favorites` : `★ Added ${esc(tName(n))} to favorites`);
}
function paintFavBtn() {
  const on = favs().includes(TEAM);
  $('fav').innerHTML = on ? '<i>★</i><small>Favorite</small>' : '<i>☆</i><small>Favorite</small>';
  const nf = favs().length; $('favcnt').textContent = nf || '';
  $('fav').classList.toggle('on', on);
}
$('fav').onclick = () => toggleFav(TEAM);
paintFavBtn();

const liveCache = new Map(), regCache = new Map();
function liveMatches(season, code) {
  const k = season + ':' + code, c = liveCache.get(k);
  if (c && Date.now() - c.at < 20000) return c.p;
  const p = get(`/events/${season}/${code}/matches`).catch(() => c ? c.p : []);
  liveCache.set(k, {p, at: Date.now()});
  return p;
}
function teamEventCodes(season, n) {
  const k = season + ':' + n, c = regCache.get(k);
  if (c && Date.now() - c.at < 600000) return c.p;
  const p = get(`/teams/${n}/events/${season}`).then(a => (a || []).map(x => x.eventCode)).catch(() => []);
  regCache.set(k, {p, at: Date.now()});
  return p;
}
function sideTeams(m, n) {
  const me = m.teams.find(t => t.teamNumber === n);
  const side = (me && me.alliance || '').toLowerCase();
  const other = side === 'red' ? 'blue' : 'red';
  const on = s => m.teams.filter(t => (t.alliance || '').toLowerCase() === s).map(t => t.teamNumber);
  return {side, other, with: on(side).filter(x => x !== n), vs: on(other)};
}
async function favStatus(n, season) {
  const evs = await nvEvents(season).catch(() => []);
  const today = todayStr();
  for (const e of evs.filter(e => e.start <= today && today <= (e.end || e.start))) {
    const ms = await liveMatches(season, e.code);
    const mine = (ms || []).filter(m => (m.teams || []).some(t => t.teamNumber === n)).sort(cmp);
    if (!mine.length) continue;
    return {e, next: mine.find(m => !m.hasBeenPlayed), last: [...mine].reverse().find(m => m.hasBeenPlayed && m.scores)};
  }
  const codes = await teamEventCodes(season, n);
  return {up: evs.find(e => codes.includes(e.code) && e.start > today)};
}
function favLine(n, s) {
  const parts = [];
  if (s.next) {
    const st = sideTeams(s.next, n), t = s.next.scheduledStartTime ? new Date(s.next.scheduledStartTime) : null;
    parts.push(`Next: <b>${matchLabel(s.next)}</b>${t && !isNaN(t) ? ' · ' + clockTime(t) : ''} · <span class="c-${st.side[0]}">${st.side === 'red' ? 'Red' : 'Blue'}</span>`
      + `<small>with ${st.with.join(', ') || '–'} · vs ${st.vs.join(', ')}</small>`);
  }
  if (s.last) {
    const st = sideTeams(s.last, n), us = pts(s.last.scores, st.side), them = pts(s.last.scores, st.other);
    const r = us > them ? ['Won', 'w'] : us < them ? ['Lost', 'l'] : ['Tied', 't'];
    parts.push(`<small>Last: ${matchLabel(s.last)} <span class="c-${r[1]}">${r[0]} ${us}–${them}</span></small>`);
  }
  if (s.e && !s.next) parts.unshift(`Done for today at ${esc(shortName(s.e.name))}`);
  if (!s.e) {
    parts.push(s.up ? `Next event: <b>${esc(shortName(s.up.name))}</b> · ${fmtDate(s.up.start)}` : 'No upcoming event signed up yet');
    const a = NV.data && NV.data.agg.get(n), le = a && a.evs[a.evs.length - 1];
    if (le) parts.push(`<small>Last: ${esc(shortName(le.name))} · ranked #${le.rank} of ${le.of}</small>`);
  }
  return parts.join('');
}
let favBusy = false, favAt = 0;
async function drawFavs(force) {
  const list = favs(), box = $('favs');
  if (!list.length) { box.innerHTML = `<h2>★ Favorites</h2><div class="msg">No favorite teams yet.<br>Tap <b>☆ Favorite</b> at the top while looking at a team, or the ☆ next to any team in the Nevada leaderboard. Their next matches and results will show up here.</div>`; return; }
  if (favBusy || (!force && Date.now() - favAt < 20000)) return;
  favBusy = true; favAt = Date.now();
  try {
    const season = $('season').value || String(currentSeason());
    await nvTeamsP;
    if (!box.innerHTML) box.innerHTML = `<h2>★ Favorites</h2><div class="favgrid">${list.map(n => `<div class="favc glass"><div class="fn"><b>${n}</b><span>${esc(tName(n))}</span></div><div class="fs"><small>Loading…</small></div></div>`).join('')}</div>`;
    const [st] = await Promise.all([Promise.all(list.map(n => favStatus(n, season).catch(() => ({})))), nvData(season).catch(() => null)]);
    const agg = NV.data && NV.data.season === season ? NV.data.agg : null;
    box.innerHTML = `<h2>★ Favorites</h2><div class="favgrid">${list.map((n, i) => {
      const a = agg && agg.get(n);
      const rec = a && a.games ? ` · <span class="c-w">${a.w}W</span> <span class="c-l">${a.l}L</span>${a.t ? ` <span class="c-t">${a.t}T</span>` : ''}` : '';
      return `<div class="favc glass${n === TEAM ? ' cur' : ''}" data-team="${n}" title="Show ${esc(tName(n))}">
        <button class="unfav" data-unfav="${n}" aria-label="Remove from favorites">★</button>
        <div class="fn"><b>${n}</b><span>${esc(tName(n))}</span></div>
        <div class="fs">${rec ? `<small>Season${rec}</small>` : ''}${favLine(n, st[i])}</div></div>`;
    }).join('')}</div>`;
  } finally { favBusy = false; }
}
$('favs').addEventListener('click', e => {
  const u = e.target.closest('[data-unfav]');
  if (u) { e.stopPropagation(); toggleFav(+u.dataset.unfav); return; }
  const c = e.target.closest('[data-team]');
  if (c && +c.dataset.team !== TEAM) goTeam(+c.dataset.team);
});

// ===================== Awards & advancement =====================
const AWARD = {
  Inspire: ['🏆', 'Inspire Award'], Think: ['💭', 'Think Award'], Connect: ['🤝', 'Connect Award'], Innovate: ['💡', 'Innovate Award'],
  Design: ['✏️', 'Design Award'], Motivate: ['🎉', 'Motivate Award'], Control: ['🎛️', 'Control Award'], Reach: ['📣', 'Reach Award'],
  Sustain: ['🌱', 'Sustain Award'], Promote: ['📢', 'Promote Award'], Compass: ['🧭', 'Compass Award'], JudgesChoice: ['⚖️', "Judges' Choice"],
  Winner: ['🥇', 'Winning alliance'], Finalist: ['🥈', 'Finalist alliance'],
  DeansListFinalist: ['🎓', "Dean's List Finalist"], DeansListSemiFinalist: ['🎓', "Dean's List Semi-Finalist"], DeansListWinner: ['🎓', "Dean's List Winner"],
};
function awardInfo(a) {
  const [icon, label] = AWARD[a.type] || ['🏅', a.type.replace(/([a-z])([A-Z])/g, '$1 $2') + ' Award'];
  const place = !/Winner|Finalist|DeansList/.test(a.type) && a.placement > 1 ? ` · ${a.placement === 2 ? '2nd' : a.placement === 3 ? '3rd' : a.placement + 'th'} place` : '';
  return {icon, label: label + place, person: a.personName};
}
let awardsKey = '';
async function drawAwards(force) {
  const season = +$('season').value, key = TEAM + ':' + season;
  if (!force && awardsKey === key && $('awards').innerHTML) return;
  awardsKey = key;
  const [all, evs, ours] = await Promise.all([
    get(`/teams/${TEAM}/awards`).catch(() => null), nvEvents(season).catch(() => []), teamEventCodes(season, TEAM)]);
  if (awardsKey !== key) return;
  const today = todayStr();
  const cmpE = evs.find(e => e.type === 'Championship');
  const cmpTeams = cmpE ? await get(`/events/${season}/${cmpE.code}/teams`).catch(() => null) : null;
  if (awardsKey !== key) return;
  const lg = (evs.find(e => ours.includes(e.code) && e.leagueCode) || {}).leagueCode
    || ((NV_TEAMS.get(TEAM) || {}).region === 'Southern Nevada' ? 'SN' : 'NN');
  const lt = evs.find(e => e.type === 'LeagueTournament' && e.leagueCode === lg);
  const when = e => fmtDate(e.start) + (e.end && e.end !== e.start ? '–' + fmtDate(e.end) : '');
  let adv;
  if (cmpE && cmpTeams && cmpTeams.some(t => t.teamNumber === TEAM)) {
    adv = `<div class="adv glass ok"><b class="big">🎟️ ${(cmpE.end || cmpE.start) < today ? 'Competed at' : 'Qualified for'} the Nevada Championship</b>${esc(cmpE.name)} · ${when(cmpE)} · ${esc(cmpE.venue || cmpE.city || '')}</div>`;
  } else if (lt && (lt.end || lt.start) >= today) {
    const reg = ours.includes(lt.code);
    adv = `<div class="adv glass"><b class="big">🎯 Next step: ${esc(lt.name)}</b>${when(lt)}${lt.venue ? ' at ' + esc(lt.venue) : ''}${reg ? ` · <span class="c-w">✓ ${esc(TNAME)} is registered</span>` : ''}
      <small>Teams advance from the league tournament to the Nevada Championship${cmpE ? ` (${when(cmpE)})` : ''}. Spots usually go to top-ranked teams, the winning alliance and award winners like Inspire.</small></div>`;
  } else if (cmpE && (cmpE.start || '') >= today) {
    adv = `<div class="adv glass"><b class="big">⏳ Not on the Nevada Championship list yet</b>${esc(cmpE.name)} · ${when(cmpE)}<small>FTCScout lists teams once they're registered, so this can lag a few days after the league tournament.</small></div>`;
  } else adv = '';
  const mine = (all || []).filter(a => a.season === season);
  const past = (all || []).filter(a => a.season < season).sort((a, b) => b.season - a.season);
  const evName = new Map(evs.map(e => [e.code, e.name]));
  const seasons = [...new Set(past.map(a => a.season))];
  const pastEvs = await Promise.all(seasons.map(s => nvEvents(s).catch(() => [])));
  pastEvs.flat().forEach(e => evName.set(e.season + ':' + e.code, e.name));
  const nameOf = a => evName.get(a.season === season ? a.eventCode : a.season + ':' + a.eventCode) || a.eventCode;
  const card = a => { const x = awardInfo(a); return `<div class="award glass"><i>${x.icon}</i><div><b>${esc(x.label)}</b><small>${esc(nameOf(a))}${x.person ? ' · ' + esc(x.person) : ''}</small></div></div>`; };
  if (awardsKey !== key) return;
  $('awards').innerHTML = `<h2>Awards &amp; advancement</h2>${adv}
    ${mine.length ? `<div class="awards">${mine.map(card).join('')}</div>` : `<div class="msg">No awards for ${esc(TNAME)} yet this season.${all == null ? ' (Couldn\'t reach FTCScout.)' : ''}</div>`}
    ${past.length ? `<details class="past glass"><summary>Past seasons · ${past.length} award${past.length > 1 ? 's' : ''}</summary>${seasons.map(s => `<div class="yr"><b>${s}–${String(s + 1).slice(2)}</b>${
      past.filter(a => a.season === s).map(a => { const x = awardInfo(a); return `<div>${x.icon} ${esc(x.label)} <small>· ${esc(nameOf(a))}${x.person ? ' · ' + esc(x.person) : ''}</small></div>`; }).join('')}</div>`).join('')}</details>` : ''}`;
}

// ===================== Nevada hub: leaderboard, compare, events =====================
let hubTab = localStorage.getItem('gb-hub') || 'lb';
let lbAll = false;
let lbRegion = localStorage.getItem('gb-lbregion') || 'all', lbSort = 'opr';
let calRegion = localStorage.getItem('gb-calregion') || 'all';
let cmpA = TEAM, cmpB = +localStorage.getItem('gb-cmpB') || 0;
const segHTML = (name, cur) => `<div class="seg" data-seg="${name}">${[['all', 'All Nevada'], ['north', 'North'], ['south', 'South']].map(([v, l]) => `<button data-v="${v}" class="${cur === v ? 'on' : ''}">${l}</button>`).join('')}</div>`;

async function drawHub(force) {
  const box = $('nvhub'), season = $('season').value;
  const tabs = [['lb', '🏆 Leaderboard'], ['cmp', '⚔️ Compare'], ['cal', '📅 Events']];
  const head = `<h2>Nevada</h2><div class="tabs">${tabs.map(([k, l]) => `<button data-tab="${k}" class="${hubTab === k ? 'on' : ''}">${l}</button>`).join('')}</div>`;
  const body = box.querySelector('.hub');
  if (!body) box.innerHTML = head + '<div class="hub glass"><div class="msg">Loading Nevada teams…</div></div>';
  else box.querySelector('.tabs').outerHTML = head.replace('<h2>Nevada</h2>', '');
  try {
    await nvTeamsP;
    let html;
    if (hubTab === 'cal') html = calHTML(await nvEvents(season), await teamEventCodes(season, TEAM));
    else {
      const d = await nvData(season, force);
      html = hubTab === 'lb' ? lbHTML(d) : await cmpHTML(d);
    }
    if ($('season').value !== season) return;
    const h = box.querySelector('.hub');
    // keep the scroll spot of the leaderboard if the user is reading it
    if (h.dataset.html !== html) { h.innerHTML = html; h.dataset.html = html; }
  } catch (e) {
    box.querySelector('.hub').innerHTML = `<div class="msg">Couldn't load Nevada data: ${esc(e.message)}. Will retry.</div>`;
  }
}
function lbHTML(d) {
  const rows = [...d.agg.values()].filter(r => r.games && NV_TEAMS.has(r.n) && regionMatch(lbRegion, NV_TEAMS.get(r.n).region));
  const val = {opr: r => r.opr, avg: r => r.avg, best: r => r.best, rec: r => r.games ? (r.w + r.t / 2) / r.games : null};
  rows.sort((a, b) => (val[lbSort](b) ?? -1e9) - (val[lbSort](a) ?? -1e9) || a.n - b.n);
  const f = favs();
  const th = (k, l, cls = '') => `<th data-k="${k}" class="${cls}${lbSort === k ? ' on' : ''}">${l}${lbSort === k ? ' ↓' : ''}</th>`;
  const notYet = [...NV_TEAMS.values()].filter(t => regionMatch(lbRegion, t.region) && !(d.agg.get(t.number) || {}).games).length;
  return `${segHTML('lb', lbRegion)}
    <div class="tblwrap"><table class="lb"><thead><tr><th>#</th><th>Team</th>${th('rec', 'Record')}${th('opr', 'OPR')}${th('avg', 'Avg', 'hide-s')}${th('best', 'Best')}<th></th></tr></thead><tbody>
    ${rows.filter((r, i) => lbAll || i < 25 || r.n === TEAM).map((r) => [r, rows.indexOf(r)]).map(([r, i]) => `<tr class="row${r.n === TEAM ? ' me' : ''}" data-team="${r.n}"><td class="pos">${i + 1}</td>
      <td><b>${r.n}</b><small>${esc(tName(r.n))}</small></td>
      <td><span class="c-w">${r.w}</span>-<span class="c-l">${r.l}</span>${r.t ? `-<span class="c-t">${r.t}</span>` : ''}</td>
      <td class="opr">${r0(r.opr)}</td><td class="hide-s">${r0(r.avg)}</td><td>${r0(r.best)}</td>
      <td><button class="star${f.includes(r.n) ? ' on' : ''}" data-star="${r.n}" aria-label="Favorite">${f.includes(r.n) ? '★' : '☆'}</button></td></tr>`).join('')
      || `<tr><td colspan="7"><div class="msg">No ${d.season} matches played in Nevada yet.</div></td></tr>`}
    </tbody></table></div>
    ${rows.length > 25 ? `<button class="lbmore" data-more>${lbAll ? 'Show top 25' : `Show all ${rows.length} teams`}</button>` : ''}
    <div class="note">Only matches at Nevada events this season. OPR = points a team adds to its alliance, from its most recent event. Record is qualification matches. Tap a column to sort, tap a team to open it, ☆ to favorite.${notYet ? ` ${notYet} teams haven't played yet.` : ''}</div>`;
}

async function cmpHTML(d) {
  const ranked = [...d.agg.values()].filter(r => r.games && NV_TEAMS.has(r.n)).sort((a, b) => (b.opr ?? -1) - (a.opr ?? -1));
  if (!cmpA) cmpA = TEAM;
  if (!cmpB || cmpB === cmpA) cmpB = favs().find(n => n !== cmpA) || (ranked.find(r => r.n !== cmpA) || {}).n || 0;
  const season = d.season;
  const [qa, qb] = await Promise.all([seasonQuick(season, cmpA), cmpB ? seasonQuick(season, cmpB) : null]);
  const A = d.agg.get(cmpA) || {}, B = d.agg.get(cmpB) || {};
  const q = (x, k) => x && x[k] ? x[k].value : null;
  const phase = (x, k) => k === 'driver' ? (q(x, 'dc') != null ? q(x, 'dc') - (q(x, 'eg') || 0) : null) : q(x, k);
  const recTxt = r => r.games ? `${r.w}-${r.l}${r.t ? '-' + r.t : ''}` : '–';
  const winPct = r => r.games ? (r.w + r.t / 2) / r.games : null;
  const rows = [
    ['Record', recTxt(A), recTxt(B), winPct(A), winPct(B), true],
    ['Season OPR', r0(q(qa, 'tot')), r0(q(qb, 'tot')), q(qa, 'tot'), q(qb, 'tot'), true],
    ['Auto', r0(q(qa, 'auto')), r0(q(qb, 'auto')), q(qa, 'auto'), q(qb, 'auto'), true],
    ['Driver', r0(phase(qa, 'driver')), r0(phase(qb, 'driver')), phase(qa, 'driver'), phase(qb, 'driver'), true],
    ['Endgame', r0(q(qa, 'eg')), r0(q(qb, 'eg')), q(qa, 'eg'), q(qb, 'eg'), true],
    ['Avg score', r0(A.avg), r0(B.avg), A.avg, B.avg, true],
    ['Best score', r0(A.best), r0(B.best), A.best, B.best, true],
    ['Best rank', A.bestRank ? '#' + A.bestRank : '–', B.bestRank ? '#' + B.bestRank : '–', A.bestRank, B.bestRank, false],
    ['Events', A.evs ? A.evs.length : 0, B.evs ? B.evs.length : 0, null, null, true],
  ];
  const rowHTML = ([lab, ta, tb, va, vb, hi]) => {
    const has = va != null && vb != null;
    const max = has ? Math.max(Math.abs(va), Math.abs(vb)) || 1 : 1;
    const wa = has && (hi ? va > vb : va < vb), wb = has && (hi ? vb > va : vb < va);
    const w = v => v == null ? 0 : hi ? Math.max(4, v / max * 100) : Math.max(4, (1 / v) / (1 / Math.min(va, vb)) * 100);
    return `<div class="crow"><div class="va"><b class="${wa ? 'win' : ''}">${ta}</b>${has ? `<span class="bar2"><i style="width:${w(va)}%"></i></span>` : '<span class="bar2" style="visibility:hidden"></span>'}</div>
      <div class="lab">${lab}</div>
      <div class="vb"><b class="${wb ? 'win' : ''}">${tb}</b>${has ? `<span class="bar2"><i style="width:${w(vb)}%"></i></span>` : '<span class="bar2" style="visibility:hidden"></span>'}</div></div>`;
  };
  // head-to-head across all Nevada matches this season
  const both = [];
  for (const {e, matches} of d.per) for (const m of matches) {
    const ta = (m.teams || []).find(t => t.teamNumber === cmpA), tb = (m.teams || []).find(t => t.teamNumber === cmpB);
    if (ta && tb && m.hasBeenPlayed && m.scores) both.push({e, m, same: ta.alliance === tb.alliance, sa: ta.alliance.toLowerCase()});
  }
  let h2h = '';
  if (cmpB) {
    const vs = both.filter(x => !x.same), tog = both.filter(x => x.same);
    const res = x => { const a = pts(x.m.scores, x.sa), b = pts(x.m.scores, x.sa === 'red' ? 'blue' : 'red'); return {a, b, r: a > b ? 'W' : a < b ? 'L' : 'T'}; };
    const aw = vs.filter(x => res(x).r === 'W').length, bw = vs.filter(x => res(x).r === 'L').length;
    const tw = tog.filter(x => res(x).r === 'W').length;
    h2h = `<div class="h2h"><h3>Head to head</h3><small style="color:var(--dim);display:block;margin-bottom:4px">Scores are ${esc(tName(cmpA))}'s alliance first.</small>${both.length ? `
      ${vs.length ? `<div>Against each other: <b>${esc(tName(cmpA))}</b> won <b class="c-w">${aw}</b>, <b>${esc(tName(cmpB))}</b> won <b class="c-w">${bw}</b>${vs.length - aw - bw ? `, ${vs.length - aw - bw} tied` : ''}.</div>` : ''}
      ${tog.length ? `<div>As partners: <b class="c-w">${tw}W</b> <b class="c-l">${tog.filter(x => res(x).r === 'L').length}L</b> together.</div>` : ''}
      ${both.slice(-6).reverse().map(x => { const r = res(x); return `<div class="hm"><span>${esc(shortName(x.e.name))} · ${matchLabel(x.m)} <small>${x.same ? 'partners' : 'opponents'}</small></span><span style="white-space:nowrap"><span class="c-${r.r.toLowerCase()}">${esc(tName(cmpA))} ${{W: 'won', L: 'lost', T: 'tied'}[r.r]}</span> ${r.a}–${r.b}</span></div>`; }).join('')}`
      : `<div style="color:var(--dim)">They haven't played in the same Nevada match this season.</div>`}</div>`;
  }
  return `<div class="cmpsel"><select class="ca" data-cmp="a" aria-label="First team">${teamOptions(cmpA)}</select><span>VS</span><select class="cb" data-cmp="b" aria-label="Second team">${teamOptions(cmpB)}</select></div>
    ${rows.map(rowHTML).join('')}${h2h}
    <div class="note">OPR, Auto, Driver and Endgame are season-wide (all events, from FTCScout). Scores, record and ranks are from Nevada events.</div>`;
}

function calHTML(evs, ours) {
  const today = todayStr();
  const list = evs.filter(e => calRegion === 'all' || e.type === 'Championship' || (calRegion === 'north' ? isNorth(e) : isSouth(e)));
  const TYPE = {LeagueMeet: 'League meet', LeagueTournament: 'League tournament', Championship: 'State championship', NonAdvancement: 'Scrimmage', Kickoff: 'Kickoff', DemoExhibition: 'Workshop', Qualifier: 'Qualifier', Scrimmage: 'Scrimmage'};
  const days = e => Math.round((new Date(e.start + 'T12:00:00') - new Date(today + 'T12:00:00')) / 864e5);
  const row = e => {
    const d = new Date(e.start + 'T12:00:00'), reg = ours.includes(e.code), n = days(e);
    const live = e.start <= today && today <= (e.end || e.start);
    const whenTxt = live ? '<b class="c-w">Today</b>' : n === 1 ? '<b>Tomorrow</b>' : n > 1 ? `<b>in ${n} days</b>` : `${-n} days ago`;
    const href = reg ? `#ev=${e.code}` : `https://ftcscout.org/events/${e.season}/${e.code}`;
    return `<a class="ev${reg ? ' reg' : ''}${/Kickoff|DemoExhibition/.test(e.type) ? ' dim' : ''}" href="${href}"${reg ? '' : ' target="_blank" rel="noopener"'} data-ev="${reg ? e.code : ''}">
      <div class="dt"><small>${d.toLocaleDateString([], {month: 'short'})}</small><b>${d.getDate()}</b></div>
      <div class="en"><b>${esc(e.name)}</b><small>${esc([e.venue, e.city].filter(Boolean).join(' · '))}</small>
        <span class="tag">${TYPE[e.type] || esc(e.type)}</span>${reg ? `<span class="tag me">✓ ${esc(TNAME)}</span>` : ''}</div>
      <div class="when">${whenTxt}${e.end && e.end !== e.start ? `<br>${d.toLocaleDateString([], {weekday: 'short'})}–${new Date(e.end + 'T12:00:00').toLocaleDateString([], {weekday: 'short'})}` : `<br>${d.toLocaleDateString([], {weekday: 'short'})}`}</div></a>`;
  };
  const up = list.filter(e => (e.end || e.start) >= today), past = list.filter(e => (e.end || e.start) < today).reverse();
  return `${segHTML('cal', calRegion)}
    <div class="cal">${up.map(row).join('') || '<div class="msg">No more Nevada events this season.</div>'}</div>
    ${past.length ? `<details class="calpast"><summary>Past events (${past.length})</summary><div class="cal">${past.map(row).join('')}</div></details>` : ''}
    <div class="note">Events with ✓ are ones ${esc(TNAME)} is registered for: tap to open them here. Others open on FTCScout.</div>`;
}

$('nvhub').addEventListener('click', e => {
  const tab = e.target.closest('[data-tab]');
  if (tab) { hubTab = tab.dataset.tab; localStorage.setItem('gb-hub', hubTab); drawHub(); return; }
  const seg = e.target.closest('.seg button');
  if (seg) {
    const which = seg.parentElement.dataset.seg, v = seg.dataset.v;
    if (which === 'lb') { lbRegion = v; localStorage.setItem('gb-lbregion', v); } else { calRegion = v; localStorage.setItem('gb-calregion', v); }
    drawHub(); return;
  }
  const star = e.target.closest('[data-star]');
  if (star) { e.stopPropagation(); toggleFav(+star.dataset.star); return; }
  if (e.target.closest('[data-more]')) { lbAll = !lbAll; drawHub(); return; }
  const th = e.target.closest('th[data-k]');
  if (th) { lbSort = th.dataset.k; drawHub(); return; }
  const ev = e.target.closest('[data-ev]');
  if (ev && ev.dataset.ev) {
    e.preventDefault();
    $('event').value = ev.dataset.ev; showPage('live'); refresh(); return;
  }
  const row = e.target.closest('tr[data-team]');
  if (row && +row.dataset.team !== TEAM) goTeam(+row.dataset.team);
});
$('nvhub').addEventListener('change', e => {
  const s = e.target.closest('[data-cmp]');
  if (!s) return;
  if (s.dataset.cmp === 'a') cmpA = +s.value; else { cmpB = +s.value; localStorage.setItem('gb-cmpB', cmpB); }
  drawHub();
});

function afterSeason() {
  awardsKey = '';
  drawAwards(true).catch(() => {});
  drawHub().catch(() => {});
  drawFavs(true).catch(() => {});
  if (typeof drawCountdown === 'function') drawCountdown(true).catch(() => {});
}
setInterval(() => {
  if (document.hidden) return;
  drawFavs().catch(() => {});
  if (Date.now() - NV.at > 180000) drawHub(true).catch(() => {});
}, 10000);
setInterval(() => { if (!document.hidden) drawAwards(true).catch(() => {}); }, 300000);
