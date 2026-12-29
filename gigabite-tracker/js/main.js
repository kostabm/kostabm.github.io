const HOME = 20681;
const TEAM = (() => {
  const q = +new URLSearchParams(location.search).get('team');
  const saved = +localStorage.getItem('gb-team');
  const n = q || saved || HOME;
  return Number.isInteger(n) && n > 0 && n < 100000 ? n : HOME;
})();
const IS_HOME = TEAM === HOME;
let TNAME = IS_HOME ? 'Gigabite' : 'Team ' + TEAM;
(() => {
  const a = ['bojsenmollerkosta7', 'gmail.com'].join('@');
  const el = document.getElementById('mail');
  el.textContent = a;
  el.href = 'mailto:' + a + '?subject=' + encodeURIComponent('FTC Match Tracker suggestion');
})();
const API = 'https://api.ftcscout.org/rest/v1';
const LEVEL = {Quals:0, Semis:1, DoubleElim:1, Finals:2};
const names = new Map();
let local = null;  // official FIRST data saved by the site's GitHub Action (gigabite-tracker/data.json)

async function loadLocal() {
  if (!IS_HOME) { local = null; return; }
  try {
    const r = await fetch('data.json?t=' + Date.now(), {cache: 'no-store'});
    local = r.ok ? await r.json() : null;
  } catch { local = null; }
}

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

async function get(path) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 20000);
  try {
    const r = await fetch(API + path, {signal: ctl.signal});
    if (!r.ok) throw new Error(`FTCScout answered ${r.status}`);
    return await r.json();
  } catch (e) {
    if (e.name === 'AbortError') throw new Error('FTCScout took too long to answer');
    throw e;
  } finally {
    clearTimeout(t);
  }
}

// FTC seasons start in September and are named by their starting year.
function currentSeason() {
  const d = new Date();
  return d.getMonth() >= 8 ? d.getFullYear() : d.getFullYear() - 1;
}

async function teamName(n) {
  if (local && local.names && local.names[n]) return local.names[n];
  if (names.has(n)) return names.get(n);
  const p = get(`/teams/${n}`).then(t => t.name || '').catch(() => '');
  names.set(n, p);
  return p;
}

// FTCScout calls the match number `id` (playoff ids are series*1000+match); FIRST calls it matchNum.
function num(m) {
  const n = m.matchNum ?? m.matchNumber ?? m.id;
  if (n == null) return 0;
  return m.tournamentLevel !== 'Quals' && n >= 1000 ? n % 1000 : n;
}
function series(m) {
  if (m.series) return m.series;
  const n = m.matchNum ?? m.matchNumber ?? m.id;
  return n >= 1000 ? Math.floor(n / 1000) : 0;
}

function matchLabel(m) {
  const lvl = m.tournamentLevel;
  if (lvl === 'Quals') return 'Q' + num(m);
  if (lvl === 'Finals') return 'F' + num(m);
  if (lvl === 'Semis') return `SF${series(m)}-${num(m)}`;
  if (lvl === 'DoubleElim') return 'M' + (series(m) || num(m));
  return 'M' + num(m);
}

function sortKey(m) {
  return [LEVEL[m.tournamentLevel] ?? 1, series(m), num(m)];
}
function cmp(a, b) {
  const x = sortKey(a), y = sortKey(b);
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return x[i] - y[i];
  return 0;
}

function pts(scores, side) {
  if (!scores) return null;
  const s = scores[side];
  if (s && typeof s.totalPoints === 'number') return s.totalPoints;
  return null;
}

function fmtTime(t) {
  if (!t) return '';
  const d = new Date(t);
  if (isNaN(d)) return '';
  return d.toLocaleString([], {weekday:'short', month:'short', day:'numeric', hour:'numeric', minute:'2-digit'});
}

function fmtDate(t) {
  if (!t) return '';
  const d = new Date(t + (t.length === 10 ? 'T12:00:00' : ''));
  return isNaN(d) ? '' : d.toLocaleDateString([], {month:'short', day:'numeric'});
}

let events = [];   // [{code, name, start}]
let source = 'ftcscout';
let timer;

async function loadTeam() {
  try {
    const t = await get(`/teams/${TEAM}`);
    $('teamLoc').textContent = [t.schoolName, [t.city, t.state || t.stateProv, t.country].filter(Boolean).join(', ')].filter(Boolean).join(' · ');
    if (!IS_HOME && t.name) { TNAME = t.name; document.querySelectorAll('.tname').forEach(e => e.textContent = TNAME); paintHeader(); }
    names.set(TEAM, Promise.resolve(TNAME));
  } catch {}
}
function paintHeader() {
  $('teamName').textContent = TNAME;
  $('badgeNum').textContent = 'FTC ' + TEAM;
  $('logo').hidden = !IS_HOME;
  $('hdr').classList.toggle('nologo', !IS_HOME);
  $('site').hidden = !IS_HOME;
  $('srcA').href = 'https://ftcscout.org/teams/' + TEAM;
  document.title = `${TNAME} ${TEAM} · FTC Match Tracker`;
}
paintHeader();

const SOUTH = /^(las vegas|north las vegas|henderson|boulder city|pahrump|laughlin|mesquite|panaca|alamo|caliente|overton|logandale|moapa|indian springs|tonopah|beatty|saint george|st\.? george|hurricane|cedar city)$/i;
const NORTH = /^(reno|sparks|carson city|minden|gardnerville|fallon|fernley|dayton|yerington|elko|spring creek|carlin|winnemucca|lovelock|ely|west wendover|wells|battle mountain|incline village|virginia city.*|stateline|zephyr cove|south lake tahoe|truckee|soda springs|mammoth lakes|silver springs|hawthorne|eureka|austin)$/i;
const region = c => SOUTH.test((c || '').trim()) ? 'Southern Nevada' : NORTH.test((c || '').trim()) ? 'Northern Nevada' : 'Other';

// Team menu: Nevada teams only (plus Gigabite, which competes in Nevada).
let NV_TEAMS = new Map();   // number -> {number, name, city, region}
// Teams still around: signed up for a Nevada event this season or last, or brand-new rookies.
// Checked against FTCScout and remembered for 12 hours.
async function activeTeams() {
  const season = currentSeason();
  try {
    const c = JSON.parse(localStorage.getItem('gb-active') || 'null');
    if (c && c.season === season && Date.now() - c.at < 432e5 && c.list.length) return new Set(c.list);
  } catch {}
  const set = new Set();
  for (const s of [season, season - 1]) {
    const evs = await get(`/events/search/${s}?region=USNV`);
    const lists = await Promise.all(evs.map(e => get(`/events/${s}/${e.code}/teams`).catch(() => [])));
    lists.flat().forEach(t => set.add(t.teamNumber));
  }
  if (set.size) localStorage.setItem('gb-active', JSON.stringify({season, at: Date.now(), list: [...set]}));
  return set;
}
// Build the menu from a saved copy straight away, then from FTCScout as answers arrive.
function buildTeams(all, active) {
  const list = active && active.size ? all.filter(t => active.has(t.number) || (t.rookieYear || 0) >= currentSeason()) : all;
  const map = new Map(list.map(t => [t.number, {...t, region: region(t.city)}]));
  map.set(HOME, {...(map.get(HOME) || {}), number: HOME, name: 'Gigabite', city: 'South Lake Tahoe', region: 'Northern Nevada'});
  if (!map.has(TEAM)) map.set(TEAM, {number: TEAM, name: TNAME, region: 'Other'});
  NV_TEAMS = map;
  for (const [n, t] of map) if (n !== HOME && n !== TEAM && t.name) names.set(n, Promise.resolve(t.name));
  Promise.resolve().then(paintTeamMenu);
  return map;
}
function cachedActive() {
  try { const c = JSON.parse(localStorage.getItem('gb-active') || 'null'); return c && c.list ? new Set(c.list) : null; } catch { return null; }
}
try {
  const c = JSON.parse(localStorage.getItem('gb-nvteams') || 'null');
  if (c && c.list && c.list.length) buildTeams(c.list, cachedActive());
} catch {}
const allTeamsP = get('/teams/search?region=USNV&limit=500').then(all => {
  try { localStorage.setItem('gb-nvteams', JSON.stringify({at: Date.now(), list: all.map(({number, name, city, rookieYear}) => ({number, name, city, rookieYear}))})); } catch {}
  buildTeams(all, cachedActive());
  return all;
});
const nvTeamsP = Promise.all([allTeamsP, activeTeams().catch(() => null)])
  .then(([all, active]) => buildTeams(all, active))
  .catch(() => NV_TEAMS.size ? NV_TEAMS : allTeamsP.then(all => buildTeams(all, null)).catch(() => NV_TEAMS));
const tName = n => n === HOME ? 'Gigabite' : n === TEAM ? TNAME : (NV_TEAMS.get(n) || {}).name || 'Team ' + n;
function teamOptions(selected) {
  const groups = {'Northern Nevada': [], 'Southern Nevada': [], 'Other': []};
  for (const [n, t] of NV_TEAMS) groups[t.region || 'Other'].push(n);
  return Object.entries(groups).filter(([, r]) => r.length).map(([label, r]) =>
    `<optgroup label="${label}">${r.sort((a, b) => a - b).map(n =>
      `<option value="${n}"${n === selected ? ' selected' : ''}>${n} · ${esc(tName(n))}${n === HOME ? ' ⭐' : ''}</option>`).join('')}</optgroup>`).join('');
}
let teamsReady = false;
function paintTeamMenu() {
  const sel = $('team');
  if (!sel || !NV_TEAMS.size) return;
  sel.innerHTML = teamOptions(TEAM) + (teamsReady ? '' : '<option disabled>Loading more teams…</option>')
    + '<option value="other">🔎 Any other team (type a number)…</option>';
  sel.value = String(TEAM);
}
async function fillTeams() {
  const sel = $('team');
  if (!NV_TEAMS.size) sel.innerHTML = `<option value="${TEAM}">${TEAM} · ${esc(TNAME)}</option><option disabled>Loading Nevada teams…</option><option value="other">🔎 Any other team (type a number)…</option>`;
  sel.value = String(TEAM);
  paintTeamMenu();
  await nvTeamsP;
  teamsReady = true;
  paintTeamMenu();
}
function goTeam(n) {
  localStorage.setItem('gb-team', n);
  const u = new URL(location.href);
  n === HOME ? u.searchParams.delete('team') : u.searchParams.set('team', n);
  u.hash = '';
  location.href = u.href;
}
$('team').onchange = () => {
  const v = $('team').value;
  if (v !== 'other') return goTeam(+v);
  $('team').value = String(TEAM);
  const n = parseInt((prompt('Team number (any FTC team in the world):') || '').replace(/\D/g, ''), 10);
  if (n > 0 && n < 100000) goTeam(n);
};

function fillSeasons() {
  const now = currentSeason();
  const sel = $('season');
  sel.innerHTML = '';
  for (let s = now; s >= 2021; s--) {
    const o = document.createElement('option');
    o.value = s; o.textContent = `${s}–${String(s + 1).slice(2)} season`;
    sel.appendChild(o);
  }
}

// FTCScout's per-team event list sometimes lags behind, so try a few sources.
async function findEventCodes(season) {
  const uniq = a => [...new Set(a.filter(Boolean))];
  try {
    const parts = await get(`/teams/${TEAM}/events/${season}`);
    const c = uniq((parts || []).map(p => p.eventCode));
    if (c.length) return c;
  } catch (e) { if (/too long/.test(e.message)) throw e; }
  try {
    const ms = await get(`/teams/${TEAM}/matches?season=${season}`);
    const c = uniq((ms || []).map(m => m.eventCode));
    if (c.length) return c;
  } catch (e) { if (/too long/.test(e.message)) throw e; }
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 20000);
    const r = await fetch('https://api.ftcscout.org/graphql', {
      method: 'POST', signal: ctl.signal,
      headers: {'content-type': 'application/json'},
      body: JSON.stringify({query: `{ teamByNumber(number: ${TEAM}) { events(season: ${+season}) { eventCode } matches(season: ${+season}) { eventCode } } }`})
    });
    clearTimeout(t);
    const j = await r.json();
    const team = j && j.data && j.data.teamByNumber;
    if (team) return uniq([...(team.events || []), ...(team.matches || [])].map(x => x.eventCode));
  } catch {}
  return [];
}

async function loadEvents(season) {
  $('content').innerHTML = '<div class="msg">Loading events…</div>';
  await loadLocal();
  let list;
  if (local && String(local.season) === String(season) && (local.events || []).length) {
    list = local.events.map(e => ({code: e.code, name: e.name, start: e.start, official: true}));
  } else list = await Promise.all((await findEventCodes(season)).map(async code => {
    const p = {eventCode: code};
    try {
      const e = await get(`/events/${season}/${p.eventCode}`);
      return {code: p.eventCode, name: e.name || p.eventCode, start: e.start || '', type: e.type || ''};
    } catch {
      return {code: p.eventCode, name: p.eventCode, start: ''};
    }
  }));
  list.sort((a, b) => (a.start || '').localeCompare(b.start || ''));
  events = list;

  const sel = $('event');
  sel.innerHTML = '';
  if (!list.length) {
    sel.innerHTML = '<option>No events</option>';
    return null;
  }
  for (const e of list) {
    const o = document.createElement('option');
    o.value = e.code;
    o.textContent = `${e.name}${e.start ? ' · ' + fmtDate(e.start) : ''}`;
    sel.appendChild(o);
  }
  // Pick the event happening now, or the next upcoming one, or else the most recent.
  const n = new Date();
  const today = `${n.getFullYear()}-${String(n.getMonth() + 1).padStart(2, '0')}-${String(n.getDate()).padStart(2, '0')}`;
  const recent = list.filter(e => e.start && e.start <= today).pop();
  const upcoming = list.find(e => e.start && e.start > today);
  const daysAgo = recent ? (Date.parse(today) - Date.parse(recent.start)) / 864e5 : Infinity;
  const pick = (daysAgo <= 3 && recent) || upcoming || recent || list[list.length - 1];
  sel.value = pick.code;
  return pick.code;
}

async function loadMatches() {
  const season = $('season').value;
  const code = $('event').value;
  if (!code || !events.length) {
    $('content').innerHTML = `<div class="msg">FTCScout doesn't have any ${season}–${String(+season + 1).slice(2)} events for ${esc(TNAME)} yet.<br>It can lag behind during competitions. This page will keep checking.<br><br><a style="color:#8b7bff" href="https://ftc-events.firstinspires.org/${season}/team/${TEAM}" target="_blank" rel="noopener">See ${esc(TNAME)} on the official FTC Events site →</a></div>`;
    return;
  }
  let all;
  const ev = events.find(e => e.code === code);
  if (ev && ev.official) {
    await loadLocal();
    const le = local && (local.events || []).find(e => e.code === code);
    all = le ? le.matches : [];
    source = 'official';
  } else {
    all = await get(`/events/${season}/${code}/matches`);
    source = 'ftcscout';
  }
  const ours = (all || [])
    .filter(m => (m.teams || []).some(t => t.teamNumber === TEAM))
    .sort(cmp);
  await render(ours, code, all || []);
  const when = source === 'official' && local && local.updated ? new Date(local.updated) : new Date();
  $('updated').textContent = 'updated ' + when.toLocaleTimeString([], {hour:'numeric', minute:'2-digit'});
  $('src').innerHTML = source === 'official'
    ? '<a href="https://ftc-events.firstinspires.org/' + season + '/team/' + TEAM + '" target="_blank" rel="noopener">FTC Events</a> (official)'
    : '<a href="https://ftcscout.org/teams/' + TEAM + '" target="_blank" rel="noopener">FTCScout</a>';
}

function sideOf(m) {
  const t = m.teams.find(t => t.teamNumber === TEAM);
  return (t && t.alliance || '').toLowerCase();  // 'red' | 'blue'
}

function teamsOn(m, side) {
  return m.teams.filter(t => (t.alliance || '').toLowerCase() === side).map(t => t.teamNumber);
}

function result(m) {
  const side = sideOf(m);
  const us = pts(m.scores, side), them = pts(m.scores, side === 'red' ? 'blue' : 'red');
  if (!m.hasBeenPlayed || us == null || them == null) return null;
  return {us, them, r: us > them ? 'W' : us < them ? 'L' : 'T'};
}

// ---- Next match timing ----
function clockTime(d) {
  const today = new Date().toDateString() === d.toDateString();
  return d.toLocaleString([], today ? {hour:'numeric', minute:'2-digit'} : {weekday:'short', hour:'numeric', minute:'2-digit'});
}

function countdown(at) {
  const min = Math.round((at - Date.now()) / 60000);
  if (min > 90) { const h = Math.floor(min / 60), m = min % 60; return `in ${h} hr${m ? ' ' + m + ' min' : ''}`; }
  if (min > 1) return `in ${min} min`;
  if (min >= -1) return 'any minute now';
  return 'should be on the field now';
}

// Estimate when a match will really start. Averages two methods (tested on 34 events):
//  1) its scheduled time + how late the last 3 matches started;
//  2) walk forward from the last match that started, one recent cycle per match,
//     but never more than a minute before a match's scheduled time (so breaks are kept).
function estimateStart(all, target) {
  const T = s => s ? new Date(s).getTime() : NaN;
  const order = all.filter(m => !isNaN(T(m.scheduledStartTime))).slice().sort(cmp);
  const ti = order.indexOf(target);
  const sched = T(target.scheduledStartTime);
  if (ti < 0 || isNaN(sched)) return isNaN(sched) ? null : sched;
  let k = -1;
  for (let i = 0; i < ti; i++) if (!isNaN(T(order[i].actualStartTime))) k = i;
  if (k < 0) return sched;

  const started = order.slice(0, k + 1).filter(m => !isNaN(T(m.actualStartTime)));
  const late = started.slice(-3).map(m => T(m.actualStartTime) - T(m.scheduledStartTime));
  const byDelay = sched + late.reduce((a, b) => a + b, 0) / late.length;

  const gaps = [];
  for (let i = Math.max(1, started.length - 8); i < started.length; i++) {
    const g = T(started[i].actualStartTime) - T(started[i - 1].actualStartTime);
    if (g > 0 && g < 20 * 60000) gaps.push(g);
  }
  gaps.sort((a, b) => a - b);
  const cycle = gaps.length ? gaps[Math.floor(gaps.length / 2)] : null;
  let t = T(order[k].actualStartTime);
  for (let j = k + 1; j <= ti; j++) {
    const step = cycle ?? (T(order[j].scheduledStartTime) - T(order[j - 1].scheduledStartTime));
    t = Math.max(t + step, T(order[j].scheduledStartTime) - 60000);
  }
  return (byDelay + t) / 2;
}

setInterval(() => {
  for (const el of document.querySelectorAll('[data-at]')) el.textContent = countdown(+el.dataset.at);
}, 15000);

// Which match is on the field now (the first one without a result), and how far away ours is.
function fieldStatus(all, next) {
  const order = all.filter(m => (m.teams || []).length).slice().sort(cmp);
  const cur = order.findIndex(m => !m.hasBeenPlayed);
  const mine = order.indexOf(next);
  if (cur < 0 || mine < 0) return '';
  const away = mine - cur;
  const txt = away <= 0 ? `<b>${esc(TNAME)} is up now!</b> 🤖 The score pops up here the moment it's posted.`
    : `Field is on <b>${matchLabel(order[cur])}</b> · ${esc(TNAME)} is ${away === 1 ? '<b>next</b>' : `<b>${away} matches</b> away`}`;
  return `<div class="field${away <= 0 ? ' now' : ''}">${txt}</div>`;
}

// ---- Win chances ----
// Each team's strength is its OPR (points it adds to an alliance): a blend of its
// season OPR and its OPR at this event, leaning on the event number as it plays more.
const seasonOprCache = new Map();
function seasonQuick(season, n) {
  const k = season + ':' + n;
  const c = seasonOprCache.get(k);
  if (c && Date.now() - c.at < 120000) return c.p;  // season stats change slowly: reload every 2 min
  const p = get(`/teams/${n}/quick-stats?season=${season}`).catch(() => c ? c.p : null);
  seasonOprCache.set(k, {p, at: Date.now()});
  return p;
}
function seasonOpr(season, n) {
  return seasonQuick(season, n).then(q => (q && q.tot && typeof q.tot.value === 'number') ? q.tot.value : null);
}

async function strengths(season, code, nums, evTeams) {
  const ev = {};
  try {
    for (const t of evTeams || []) {
      const st = t.stats;
      if (st && st.opr && typeof st.opr.totalPoints === 'number')
        ev[t.teamNumber] = {opr: st.opr.totalPoints, n: st.qualMatchesPlayed || 0,
                            avg: st.avg && typeof st.avg.totalPoints === 'number' ? st.avg.totalPoints : null};
    }
  } catch {}
  const out = {};
  await Promise.all(nums.map(async n => {
    const so = await seasonOpr(season, n), e = ev[n];
    let opr = null;
    if (e && e.n && so != null) opr = (4 * so + e.n * e.opr) / (4 + e.n);
    else if (e && e.n) opr = e.opr;
    else if (so != null) opr = so;
    if (opr != null) opr = Math.max(0, opr);
    // OPR is jumpy early on, so mix in half of the team's average alliance score here.
    if (e && e.n && e.avg != null) out[n] = opr == null ? e.avg / 2 : (opr + e.avg / 2) / 2;
    else if (opr != null) out[n] = opr;
  }));
  const vals = Object.values(out);
  const mean = vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null;
  return n => out[n] ?? mean;
}

function phi(x) {  // standard normal CDF
  const t = 1 / (1 + 0.2316419 * Math.abs(x));
  const d = 0.3989423 * Math.exp(-x * x / 2);
  const p = d * t * (0.3193815 + t * (-0.3565638 + t * (1.781478 + t * (-1.821256 + t * 1.330274))));
  return x > 0 ? 1 - p : p;
}

function expected(m, str, side) {
  const v = teamsOn(m, side).map(str);
  return v.length && v.every(x => x != null) ? v.reduce((a, b) => a + b, 0) : null;
}

// How much alliance scores swing at this event; a match margin swings about that much too.
function spread(all) {
  const sc = [];
  for (const m of all) {
    const r = pts(m.scores, 'red'), b = pts(m.scores, 'blue');
    if (m.hasBeenPlayed && r != null && b != null) sc.push(r, b);
  }
  if (sc.length < 12) return null;
  const mean = sc.reduce((a, b) => a + b, 0) / sc.length;
  const sd = Math.sqrt(sc.reduce((a, x) => a + (x - mean) ** 2, 0) / sc.length);
  return sd;
}

function predict(m, str, sigma) {
  const side = sideOf(m), other = side === 'red' ? 'blue' : 'red';
  const us = expected(m, str, side), them = expected(m, str, other);
  if (us == null || them == null) return null;
  const sd = Math.max(20, sigma || 0.35 * (us + them));
  const p = Math.min(0.95, Math.max(0.05, phi((us - them) / sd)));
  return {win: Math.round(p * 100), us: Math.round(us), them: Math.round(them)};
}

async function render(matches, code, all = matches) {
  const ev = events.find(e => e.code === code);
  if (!matches.length) {
    $('content').innerHTML = `<div class="msg">No match schedule posted for ${esc(ev ? ev.name : code)} yet. Check back closer to the event.</div>`;
    if (typeof drawParent === 'function') drawParent([], code, []);
    return;
  }

  const played = matches.filter(m => m.hasBeenPlayed);
  const upcoming = matches.filter(m => !m.hasBeenPlayed);
  let w = 0, l = 0, t = 0, high = 0;
  for (const m of played) {
    const r = result(m);
    if (!r) continue;
    if (r.r === 'W') w++; else if (r.r === 'L') l++; else t++;
    high = Math.max(high, r.us);
  }

  // Look up every team name we need (cached across refreshes).
  const nums = [...new Set(matches.flatMap(m => m.teams.map(t => t.teamNumber)))];
  const resolved = new Map(await Promise.all(nums.map(async n => [n, await teamName(n)])));
  const nm = n => resolved.get(n) || '';

  // Event standings (rank, ranking points) and per-team stats.
  let evTeams = [];
  try { evTeams = await get(`/events/${$('season').value}/${code}/teams`) || []; } catch {}
  const ranked = evTeams.filter(t => t.stats && t.stats.rank);
  const me = ranked.find(t => t.teamNumber === TEAM);
  const rank = me ? me.stats.rank : null;
  const rankOf = new Map(ranked.map(t => [t.teamNumber, t.stats.rank]));
  const rk = n => rankOf.has(n) ? `<em class="rk${rankOf.get(n) <= 4 ? ' top' : ''}">#${rankOf.get(n)}</em>` : '';

  let odds = () => null;
  const upcomingTeams = [...new Set(matches.filter(m => !m.hasBeenPlayed).flatMap(m => m.teams.map(t => t.teamNumber)))];
  if (upcomingTeams.length) {
    try {
      const allNums = [...new Set((all || []).flatMap(m => (m.teams || []).map(t => t.teamNumber)))];
      const str = await strengths($('season').value, code, allNums, evTeams);
      const sigma = spread(all || []);
      odds = m => predict(m, str, sigma);
      lastStr = str;
    } catch {}
  }

  let html = `
    <div class="stats">
      <div class="stat glass rank"><i>🏆</i><b>${rank ? '#' + rank : '–'}</b><span>${rank ? `Rank of ${ranked.length}` : 'Rank'}</span></div>
      <div class="stat glass"><i>📊</i><b class="rec"><span class="w">${w}W</span> <span class="l">${l}L</span>${t ? ` <span class="t">${t}T</span>` : ''}</b><span>Record</span></div>
      <div class="stat glass"><i>⏳</i><b>${upcoming.length}</b><span>To go</span></div>
      <div class="stat glass"><i>🔥</i><b>${played.length ? high : '–'}</b><span>High score</span></div>
    </div>`;

  const next = upcoming[0];
  html += '<h2>Next match</h2>';
  if (next) {
    const side = sideOf(next);
    const other = side === 'red' ? 'blue' : 'red';
    const partners = teamsOn(next, side).filter(n => n !== TEAM);
    const teamRow = n => `<div class="team${n === TEAM ? ' us' : ''}"><b>${n}</b><small>${esc(nm(n))}</small>${rk(n)}</div>`;
    const sched = next.scheduledStartTime ? new Date(next.scheduledStartTime) : null;
    const estMs = estimateStart(all || [], next);
    const est = estMs != null ? new Date(estMs) : null;
    const delay = est && sched ? Math.round((est - sched) / 60000) : 0;  // minutes behind (+) or ahead (-)
    const late = delay && Math.abs(delay) >= 3
      ? `<span class="late">⏱ About ${Math.abs(delay)} min ${delay > 0 ? 'later' : 'earlier'} than scheduled (${esc(clockTime(sched))}), based on how the field is running</span>` : '';
    html += `
      <div class="next ${side}">
        <div class="title"><span>${matchLabel(next)} · ${side === 'red' ? '🔴 Red' : '🔵 Blue'} alliance</span></div>
        ${fieldStatus(all || [], next)}
        ${est ? `<div class="clock"><span class="at">Up at ${esc(clockTime(est))}</span><span class="cd" data-at="${est.getTime()}">${countdown(est.getTime())}</span>${late}</div>` : ''}
        <div class="sides">
          <div class="side ${side}"><h3>With ${esc(TNAME)}</h3>${teamsOn(next, side).map(teamRow).join('')}</div>
          <div class="side ${other}"><h3>Against</h3>${teamsOn(next, other).map(teamRow).join('')}</div>
        </div>
        <div class="partner">${partners.length
          ? `Partnering with <strong>${partners.map(n => `${n}${nm(n) ? ' ' + esc(nm(n)) : ''}${rankOf.has(n) ? ` (rank #${rankOf.get(n)})` : ''}`).join(' & ')}</strong>`
          : 'Playing solo this match'}</div>
        ${scoutHTML(next, evTeams, all || [], nm)}
        ${(o => o ? `
        <div class="odds">
          <div class="gauge">
            <svg viewBox="0 0 100 100"><circle class="trk" cx="50" cy="50" r="42" fill="none" stroke-width="9"/><circle class="arc" cx="50" cy="50" r="42" fill="none" stroke-width="9" stroke-linecap="round" stroke-dasharray="${(o.win / 100 * 263.9).toFixed(1)} 263.9"/></svg>
            <div><b>${o.win}%</b><small>WIN</small></div>
          </div>
          <div class="info">
            <div class="row"><span class="w">Win ${o.win}%</span><span class="l">Loss ${100 - o.win}%</span></div>
            <div class="row"><span>Predicted</span><span class="pred">${o.us} – ${o.them}</span></div>
            <div class="oddsnote">From each team's OPR (points they usually add) and average scores, this season and at this event.</div>
          </div>
        </div>` : '')(odds(next))}
      </div>`;
  } else {
    html += `<div class="msg">All of ${esc(TNAME)}'s matches at this event are done${played.length ? ` · final record ${w}W ${l}L ${t}T` : ''}.</div>`;
  }

  const row = m => {
    const side = sideOf(m);
    const r = result(m);
    const fmtTeams = s => m.hasBeenPlayed
      ? teamsOn(m, s).map(n => `<span class="${n === TEAM ? 'us' : ''}">${n}</span>`).join(' · ')
      : teamsOn(m, s).map(n => `<span class="tm"><span class="${n === TEAM ? 'us' : ''}">${n}</span>${rk(n)}</span>`).join('');
    const red = pts(m.scores, 'red'), blue = pts(m.scores, 'blue');
    const bd = m.hasBeenPlayed ? breakdownHTML(m) : '';
    const key = code + ':' + matchLabel(m);
    return `
      <${bd ? `details data-k="${esc(key)}"${openRows.has(key) ? ' open' : ''}` : 'div'} class="match glass ${r ? r.r : 'U'}">
        <${bd ? 'summary' : 'div'} class="mrow">
        <div class="lbl">${matchLabel(m)}<small>${side === 'red' ? 'Red' : 'Blue'}</small></div>
        <div class="teams"><div class="r">${fmtTeams('red')}</div><div class="b">${fmtTeams('blue')}</div></div>
        <div class="score">${m.hasBeenPlayed && red != null
          ? `<div class="pts"><span class="r">${red}</span> – <span class="b">${blue}</span></div><span class="res ${r ? r.r : 'U'}">${r ? {W:'WIN',L:'LOSS',T:'TIE'}[r.r] : 'PLAYED'}</span>`
          : `<span class="res U">${esc(m.scheduledStartTime && !isNaN(new Date(m.scheduledStartTime)) ? clockTime(new Date(m.scheduledStartTime)) : 'Upcoming')}</span>${(o => o ? `<div class="pct"><b>${o.win}%</b> win chance</div>` : '')(odds(m))}`}</div>
        </${bd ? 'summary' : 'div'}>${bd}
      </${bd ? 'details' : 'div'}>`;
  };

  if (upcoming.length > 1) html += '<h2>Coming up</h2>' + upcoming.slice(1).map(row).join('');
  if (played.length) html += '<h2>Results</h2>' + played.slice().reverse().map(row).join('');
  html += playoffHTML(all || [], rankOf, nm);
  html += pickHTML(ev, all || [], evTeams, nm, rankOf);

  $('live').classList.toggle('on', !!next && sameDay(next.scheduledStartTime));
  $('nav').querySelector('[data-page=live]').classList.toggle('dot', !!next && sameDay(next.scheduledStartTime));
  if (html !== lastHtml || !$('content').querySelector('.stats')) { $('content').innerHTML = html; lastHtml = html; }
  checkAlerts(all || [], next, code);
  if (typeof revealCheck === 'function') revealCheck(matches, code);
  if (typeof drawCountdown === 'function') drawCountdown();
  if (typeof drawParent === 'function') drawParent(matches, code, all || matches);
  requestAnimationFrame(() => setTimeout(() => document.body.classList.add('ready'), 1200));
}

function showError(e) {
  $('content').innerHTML = `<div class="msg err">Couldn't load match data: ${esc(e.message)}.<br>FTCScout may be down for a bit. This page will keep trying.<br><br><a style="color:#8b7bff" href="https://ftc-events.firstinspires.org/${$('season').value}/team/${TEAM}" target="_blank" rel="noopener">See ${esc(TNAME)} on the official FTC Events site →</a></div>`;
}

let busy = false, shown = false, lastHtml = '', lastStr = null;
const openRows = new Set();
function sameDay(t) { const d = t ? new Date(t) : null; return !!d && d.toDateString() === new Date().toDateString(); }
async function refresh(auto) {
  if (busy) return;
  busy = true;
  if (auto !== true) $('refresh').classList.add('spin');
  try {
    await loadMatches();
    shown = true;
  } catch (e) {
    // During auto-refresh, keep what's on screen if one update fails.
    if (auto === true && shown) $('updated').textContent = "couldn't update, retrying…";
    else { showError(e); shown = false; }
  } finally { busy = false; setTimeout(() => $('refresh').classList.remove('spin'), 400); }
}

async function changeSeason() {
  try {
    await loadEvents($('season').value);
    loadSeason(true);
    await loadMatches();
    if (typeof afterSeason === 'function') afterSeason();
    return true;
  } catch (e) { showError(e); return false; }
}

$('season').onchange = changeSeason;
$('event').onchange = () => refresh();
$('refresh').onclick = () => refresh();

(async () => {
  fillSeasons();
  fillTeams();
  await loadTeam();
  await changeSeason();
  timer = setInterval(() => { if (!document.hidden) { events.length ? refresh(true) : changeSeason(); loadSeason(false); } }, 10000);
})();
