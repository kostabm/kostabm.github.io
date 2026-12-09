// ===================== Match alerts =====================
let audioCtx = null;
const alertsOn = () => localStorage.getItem('gb-alerts') === 'on';
function paintAlertBtn() { $('alerts').innerHTML = alertsOn() ? '<i>🔔</i><small>Alerts on</small>' : '<i>🔕</i><small>Alerts off</small>'; $('alerts').classList.toggle('on', alertsOn()); }
paintAlertBtn();
if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
$('alerts').onclick = async () => {
  if (alertsOn()) { localStorage.setItem('gb-alerts', 'off'); paintAlertBtn(); toast('Alerts off'); return; }
  try { audioCtx = audioCtx || new (window.AudioContext || window.webkitAudioContext)(); } catch {}
  let perm = 'unsupported';
  if ('Notification' in window) { try { perm = await Notification.requestPermission(); } catch { perm = Notification.permission; } }
  localStorage.setItem('gb-alerts', 'on'); paintAlertBtn();
  const ios = /iPhone|iPad/.test(navigator.userAgent) && !navigator.standalone;
  toast(perm === 'granted' ? `Alerts on! You'll get a notification at 2 matches away and when ${esc(TNAME)} is up.`
    : ios ? 'Alerts on in this page. For phone notifications on iPhone: Share → Add to Home Screen, then open it from there.'
    : 'Alerts on in this page (beep + vibrate). Allow notifications in your browser to get them outside the page too.');
};
function beep() {
  if (!audioCtx) return;
  try {
    const t = audioCtx.currentTime;
    [0, 0.18].forEach(d => {
      const o = audioCtx.createOscillator(), g = audioCtx.createGain();
      o.frequency.value = 880; g.gain.setValueAtTime(0.0001, t + d); g.gain.exponentialRampToValueAtTime(0.3, t + d + 0.02); g.gain.exponentialRampToValueAtTime(0.0001, t + d + 0.15);
      o.connect(g).connect(audioCtx.destination); o.start(t + d); o.stop(t + d + 0.16);
    });
  } catch {}
}
function notify(title, body) {
  toast(`<b>${esc(title)}</b><br>${esc(body)}`, true);
  try { navigator.vibrate && navigator.vibrate([250, 120, 250]); } catch {}
  beep();
  if ('Notification' in window && Notification.permission === 'granted') {
    const opts = {body, icon: 'apple-touch-icon.png', badge: 'favicon.png', tag: 'gigabite-' + title};
    (navigator.serviceWorker ? navigator.serviceWorker.getRegistration() : Promise.resolve(null))
      .then(r => r ? r.showNotification(title, opts) : new Notification(title, opts))
      .catch(() => { try { new Notification(title, opts); } catch {} });
  }
}
function matchesAway(all, next) {
  const order = all.filter(m => (m.teams || []).length).slice().sort(cmp);
  const cur = order.findIndex(m => !m.hasBeenPlayed), mine = order.indexOf(next);
  return cur < 0 || mine < 0 ? null : mine - cur;
}
function checkAlerts(all, next, code) {
  if (!alertsOn() || !next || !sameDay(next.scheduledStartTime)) return;
  const away = matchesAway(all, next);
  if (away == null) return;
  const stage = away <= 0 ? 'now' : away <= 2 ? 'soon' : null;
  if (!stage) return;
  const key = `${TEAM}:${$('season').value}:${code}:${matchLabel(next)}`;
  let done = [];
  try { done = JSON.parse(localStorage.getItem('gb-alerted') || '[]'); } catch {}
  if (done.includes(key + ':' + stage) || (stage === 'soon' && done.includes(key + ':now'))) return;
  done.push(key + ':' + stage);
  localStorage.setItem('gb-alerted', JSON.stringify(done.slice(-60)));
  const side = sideOf(next) === 'red' ? 'Red' : 'Blue';
  if (stage === 'now') notify(`${TNAME} is up now! ${matchLabel(next)}`, `${side} alliance. Good luck! 🤖`);
  else notify(`${TNAME} is ${away === 1 ? 'next' : away + ' matches away'}`, `${matchLabel(next)} on the ${side} alliance. Get to the queue!`);
}
let toastTimer;
function toast(html, big) {
  const t = $('toast');
  t.innerHTML = html; t.className = 'show' + (big ? ' big' : '');
  clearTimeout(toastTimer); toastTimer = setTimeout(() => t.className = '', big ? 9000 : 5000);
}
$('toast').onclick = () => $('toast').className = '';

// ===================== Team phase stats (scouting + picks) =====================
const ENDGAME = /^dc.*(Park|Base|Ascent|Hang|Endgame|Climb)/i;
function phaseSplit(obj) {
  if (!obj) return null;
  const n = k => typeof obj[k] === 'number' ? obj[k] : 0;
  let eg = 0;
  for (const k of Object.keys(obj)) if (ENDGAME.test(k) && /Points$/.test(k)) eg += n(k);
  const total = typeof obj.totalPointsNp === 'number' ? obj.totalPointsNp : n('totalPoints');
  return {auto: n('autoPoints'), driver: n('dcPoints') - eg, endgame: eg, total};
}
async function teamPhases(evTeams, nums) {
  const season = $('season').value, out = {};
  await Promise.all(nums.map(async n => {
    const t = evTeams.find(x => x.teamNumber === n);
    if (t && t.stats && t.stats.opr && t.stats.qualMatchesPlayed) {
      out[n] = {...phaseSplit(t.stats.opr), src: 'event', played: t.stats.qualMatchesPlayed};
    } else {
      const q = await seasonQuick(season, n);
      if (q && q.tot) {
        const eg = (q.eg && q.eg.value) || 0;
        out[n] = {auto: (q.auto && q.auto.value) || 0, driver: ((q.dc && q.dc.value) || 0) - eg, endgame: eg, total: q.tot.value, src: 'season'};
      }
    }
  }));
  return out;
}
const r0 = x => x == null || isNaN(x) ? '–' : Math.round(Math.max(0, x));

// ===================== Scouting card =====================
let scoutCache = {key: '', html: ''};
function lastScores(all, n, k = 3) {
  return all.filter(m => m.hasBeenPlayed && m.scores && (m.teams || []).some(t => t.teamNumber === n))
    .sort((a, b) => cmp(b, a)).slice(0, k)
    .map(m => { const s = (m.teams.find(t => t.teamNumber === n).alliance || '').toLowerCase(); return pts(m.scores, s); })
    .filter(x => x != null);
}
function scoutHTML(next, evTeams, all, nm) {
  // Phase stats load async; render from cache and fill it for the next refresh.
  const nums = next.teams.map(t => t.teamNumber);
  const key = $('season').value + ':' + $('event').value + ':' + matchLabel(next) + ':' + all.filter(m => m.hasBeenPlayed).length;
  if (scoutCache.key !== key) {
    scoutCache.key = key;
    teamPhases(evTeams, nums).then(ph => {
      if (scoutCache.key !== key) return;
      scoutCache.ph = ph;
      const box = document.querySelector('.scout');
      if (box) box.outerHTML = buildScout(next, ph, all, nm);
    });
    return scoutCache.ph && scoutCache.forKey === matchLabel(next) ? buildScout(next, scoutCache.ph, all, nm) : '<div class="scout"><h3>🔎 Scouting</h3><small class="snote">Loading team stats…</small></div>';
  }
  return buildScout(next, scoutCache.ph || {}, all, nm);
}
function buildScout(next, ph, all, nm) {
  scoutCache.forKey = matchLabel(next);
  const side = sideOf(next), other = side === 'red' ? 'blue' : 'red';
  const rowFor = (n, s) => {
    const p = ph[n] || {};
    const last = lastScores(all, n);
    return `<tr class="${s}${n === TEAM ? ' us' : ''}"><td><b>${n}</b><small>${esc(nm(n) || '')}</small><small class="last">Last: ${last.length ? last.join(' · ') : '–'}</small></td><td>${r0(p.auto)}</td><td>${r0(p.driver)}</td><td>${r0(p.endgame)}</td><td class="tot">${r0(p.total)}</td></tr>`;
  };
  const anySeason = Object.values(ph).some(p => p.src === 'season');
  return `<div class="scout">
    <h3>🔎 Scouting</h3>
    <div class="tblwrap"><table>
      <thead><tr><th>Team</th><th>Auto</th><th>Driver</th><th>End</th><th>Total</th></tr></thead>
      <tbody>${teamsOn(next, side).map(n => rowFor(n, side)).join('')}<tr class="gap"><td colspan="5"></td></tr>${teamsOn(next, other).map(n => rowFor(n, other)).join('')}</tbody>
    </table></div>
    <small class="snote">Points each team usually adds (OPR) in autonomous, driver-controlled and endgame${anySeason ? ', from this event, or from the season for teams that haven\'t played here yet' : ' at this event'}. "Last" = their alliance's last 3 scores here, newest first.</small>
  </div>`;
}

// ===================== Score breakdown =====================
const CORE = ['autoPoints', 'dcPoints', 'penaltyPointsByOpp', 'penaltyPointsCommitted', 'totalPoints', 'totalPointsNp'];
function nice(k) {
  return k.replace(/Points$/, '').replace(/^(auto|dc)/, '').replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, c => c.toUpperCase()).trim();
}
function breakdownHTML(m) {
  const R = m.scores && m.scores.red, B = m.scores && m.scores.blue;
  if (!R || !B || typeof R.autoPoints !== 'number') return '';
  const v = (o, k) => typeof o[k] === 'number' ? o[k] : 0;
  const details = pre => Object.keys(R).filter(k => k.startsWith(pre) && /Points$/.test(k) && !CORE.includes(k) && !/Individual/.test(k) && typeof R[k] === 'number' && (v(R, k) || v(B, k)));
  const side = sideOf(m);
  const line = (label, k, cls = '') => `<tr class="${cls}"><td>${label}</td><td class="r">${v(R, k)}</td><td class="b">${v(B, k)}</td></tr>`;
  return `<div class="bd"><table>
    <thead><tr><th></th><th class="r">Red${side === 'red' ? ' (us)' : ''}</th><th class="b">Blue${side === 'blue' ? ' (us)' : ''}</th></tr></thead>
    <tbody>
      ${line('Autonomous', 'autoPoints', 'main')}${details('auto').map(k => line(nice(k), k, 'sub')).join('')}
      ${line('Driver-controlled', 'dcPoints', 'main')}${details('dc').map(k => line(nice(k), k, 'sub')).join('')}
      ${line('Penalty points received', 'penaltyPointsByOpp', 'main')}
      ${line('Total', 'totalPoints', 'total')}
    </tbody></table></div>`;
}
$('content').addEventListener('toggle', e => {
  const d = e.target;
  if (d.tagName !== 'DETAILS' || !d.dataset.k) return;
  d.open ? openRows.add(d.dataset.k) : openRows.delete(d.dataset.k);
}, true);

// ===================== Playoff bracket =====================
const ROUNDS = {
  4: s => s <= 2 ? 'Upper bracket · Round 1' : s === 3 ? 'Lower bracket · Round 1' : s === 4 ? 'Upper bracket · Final' : s === 5 ? 'Lower bracket · Final' : 'Finals',
  8: s => s <= 4 ? 'Upper bracket · Round 1' : s <= 6 ? 'Lower bracket · Round 1' : s <= 8 ? 'Upper bracket · Round 2' : s <= 10 ? 'Lower bracket · Round 2' : s === 11 ? 'Upper bracket · Final' : s === 12 ? 'Lower bracket · Round 3' : s === 13 ? 'Lower bracket · Final' : 'Finals',
};
function playoffHTML(all, rankOf, nm) {
  const po = all.filter(m => m.tournamentLevel !== 'Quals' && (m.teams || []).length).sort(cmp);
  if (!po.length) return '';
  // Alliances: each captain plus their partners; seeded by the captain's qualification rank.
  const allyOf = new Map(), members = new Map();
  for (const m of po) for (const side of ['Red', 'Blue']) {
    const ts = m.teams.filter(t => t.alliance === side);
    const cap = (ts.find(t => t.allianceRole === 'Captain') || ts[0] || {}).teamNumber;
    if (!cap) continue;
    if (!members.has(cap)) members.set(cap, new Set());
    for (const t of ts) { members.get(cap).add(t.teamNumber); allyOf.set(t.teamNumber, cap); }
  }
  const caps = [...members.keys()].sort((a, b) => (rankOf.get(a) || 99) - (rankOf.get(b) || 99));
  const seed = new Map(caps.map((c, i) => [c, i + 1]));
  const ourCap = allyOf.get(TEAM);
  const roundOf = ROUNDS[caps.length <= 4 ? 4 : 8];
  const groups = [];
  let finals = 0;
  for (const m of po) {
    const s = series(m) || num(m);
    let label = m.tournamentLevel === 'DoubleElim' && roundOf ? roundOf(s) : m.tournamentLevel === 'Finals' ? 'Finals' : m.tournamentLevel === 'Semis' ? 'Semifinals' : 'Playoffs';
    if (label === 'Finals') finals++;
    let g = groups.find(g => g.label === label);
    if (!g) groups.push(g = {label, ms: []});
    g.ms.push({m, fin: label === 'Finals' ? finals : 0});
  }
  const sideBox = (m, side) => {
    const ts = m.teams.filter(t => t.alliance === side).map(t => t.teamNumber);
    const cap = allyOf.get(ts[0]);
    const sc = pts(m.scores, side.toLowerCase()), op = pts(m.scores, side === 'Red' ? 'blue' : 'red');
    const won = m.hasBeenPlayed && sc != null && op != null && sc > op;
    return `<div class="pside ${side.toLowerCase()}${cap === ourCap ? ' us' : ''}${won ? ' won' : ''}">
      <span class="seed">A${seed.get(cap) || '?'}</span><span class="pteams">${ts.map(n => `<span${n === TEAM ? ' class="me"' : ''}>${n}</span>`).join(' ')}</span>
      <b>${m.hasBeenPlayed && sc != null ? sc : ''}</b></div>`;
  };
  const ourNext = po.find(m => !m.hasBeenPlayed && m.teams.some(t => t.teamNumber === TEAM));
  const head = ourCap
    ? `<div class="pnote">${esc(TNAME)} is on <b>Alliance ${seed.get(ourCap)}</b> (${[...members.get(ourCap)].join(', ')}).${ourNext ? ` Next: <b>${matchLabel(ourNext)}</b> vs Alliance ${seed.get(allyOf.get(ourNext.teams.find(t => t.teamNumber !== TEAM && allyOf.get(t.teamNumber) !== ourCap).teamNumber))}.` : ''}</div>`
    : `<div class="pnote">${esc(TNAME)} isn't in the playoffs at this event.</div>`;
  return `<h2>Playoffs</h2>${head}<div class="bracket">${groups.map(g => `
    <div class="pround"><h4>${g.label}</h4>${g.ms.map(({m, fin}) => `
      <div class="pmatch glass${m.teams.some(t => allyOf.get(t.teamNumber) === ourCap) ? ' ours' : ''}">
        <div class="plbl">${fin ? 'Finals ' + fin : matchLabel(m)}${m.hasBeenPlayed ? '' : ` <small>${esc(m.scheduledStartTime ? clockTime(new Date(m.scheduledStartTime)) : 'upcoming')}</small>`}</div>
        ${sideBox(m, 'Red')}${sideBox(m, 'Blue')}
      </div>`).join('')}</div>`).join('')}</div>`;
}

// ===================== Alliance pick helper =====================
const NO_PLAYOFFS = ['LeagueMeet', 'Scrimmage'];
let pickCache = {key: '', html: ''};
function pickHTML(ev, all, evTeams, nm, rankOf) {
  if (!ev || !ev.type || NO_PLAYOFFS.includes(ev.type)) return '';
  if (all.some(m => m.tournamentLevel !== 'Quals' && (m.teams || []).length)) return '';   // playoffs already set
  const quals = all.filter(m => m.tournamentLevel === 'Quals');
  if (!quals.some(m => m.hasBeenPlayed)) return '';
  const key = ev.code + ':' + quals.filter(m => m.hasBeenPlayed).length;
  if (pickCache.key !== key) {
    pickCache.key = key;
    const nums = evTeams.map(t => t.teamNumber);
    teamPhases(evTeams, nums).then(ph => {
      if (pickCache.key !== key) return;
      pickCache.html = buildPicks(ph, nm, rankOf, quals);
      const box = document.querySelector('.picks');
      if (box) box.outerHTML = pickCache.html;
    });
  }
  return pickCache.html || '<div class="picks"><h2>Alliance selection helper</h2><div class="msg">Crunching team stats…</div></div>';
}
function buildPicks(ph, nm, rankOf, quals) {
  const teams = Object.keys(ph).map(Number).filter(n => ph[n].total != null);
  if (teams.length < 3) return '';
  const avg = k => teams.reduce((a, n) => a + (ph[n][k] || 0), 0) / teams.length;
  const A = {auto: avg('auto'), driver: avg('driver'), endgame: avg('endgame')};
  const me = ph[TEAM];
  const names = {auto: 'autonomous', driver: 'driver-controlled', endgame: 'endgame'};
  let weak = null;
  if (me) weak = Object.keys(A).filter(k => A[k] > 0.5).sort((a, b) => (me[a] / A[a]) - (me[b] / A[b]))[0] || null;
  const score = n => (lastStr ? lastStr(n) : ph[n].total) * 0.6 + ph[n].total * 0.4 + (weak ? 0.5 * ((ph[n][weak] || 0) - A[weak]) : 0);
  const list = teams.filter(n => n !== TEAM).sort((a, b) => score(b) - score(a)).slice(0, 8);
  const done = quals.every(m => m.hasBeenPlayed);
  return `<div class="picks"><h2>Alliance selection helper</h2>
    <div class="pnote">${done ? 'Qualifications are done.' : 'Based on matches so far. This updates as qualifications finish.'}
    ${weak ? ` ${esc(TNAME)}'s weakest area compared to this event is <b>${names[weak]}</b>, so teams strong there get a boost.` : ''}
    Top-ranked teams usually become alliance captains: if ${esc(TNAME)} is a captain, pick from the top of this list; if not, these are the alliances you'd most want to join.</div>
    <div class="plist">${list.map((n, i) => {
      const p = ph[n], strong = weak && p[weak] > A[weak] * 1.25;
      return `<div class="pick glass"><span class="pi">${i + 1}</span>
        <div class="pw"><b>${n}</b> <small>${esc(nm(n) || '')}</small>${rankOf.has(n) ? `<em class="rk${rankOf.get(n) <= 4 ? ' top' : ''}">#${rankOf.get(n)}</em>` : ''}
          <div class="pstat">Total ${r0(p.total)} · Auto ${r0(p.auto)} · Driver ${r0(p.driver)} · End ${r0(p.endgame)}</div>
          ${strong ? `<div class="pfit">⭐ Strong at ${names[weak]}, where ${esc(TNAME)} is weakest</div>` : ''}</div></div>`;
    }).join('')}</div></div>`;
}

// ===================== Season progress =====================
let seasonData = {season: null, at: 0, busy: false};
async function loadSeason(force) {
  const season = $('season').value;
  if (seasonData.busy) return;
  if (!force && seasonData.season === season && Date.now() - seasonData.at < 300000) return;
  if (!events.length || events.some(e => e.official)) { $('seasonbox').innerHTML = ''; return; }
  seasonData.busy = true;
  try {
    const parts = await get(`/teams/${TEAM}/events/${season}`).catch(() => []);
    const evs = events.slice().sort((a, b) => (a.start || '').localeCompare(b.start || ''));
    const rows = await Promise.all(evs.map(async e => {
      const ms = await get(`/events/${season}/${e.code}/matches`).catch(() => []);
      const ours = (ms || []).filter(m => m.hasBeenPlayed && m.scores && (m.teams || []).some(t => t.teamNumber === TEAM)).sort(cmp);
      const pts_ = ours.map(m => { const r = result(m); return r ? {score: r.us, r: r.r, label: matchLabel(m)} : null; }).filter(Boolean);
      const st = ((parts || []).find(p => p.eventCode === e.code) || {}).stats || {};
      return {e, pts: pts_, rank: st.rank, opr: st.opr && st.opr.totalPointsNp};
    }));
    if (season !== $('season').value) return;
    seasonData = {season, at: Date.now(), busy: false, rows};
    drawSeason(rows);
  } finally { seasonData.busy = false; }
}
let resizeT;
addEventListener('resize', () => { clearTimeout(resizeT); resizeT = setTimeout(() => seasonData.rows && drawSeason(seasonData.rows), 200); });
function shortName(n) {
  if (/scrimmage/i.test(n)) return 'Scrimmage';
  const meet = n.match(/Meet\s*#?\s*(\w+)/i);
  if (meet) return 'Meet ' + meet[1];
  if (/championship/i.test(n)) return 'Championship';
  if (/qualifier/i.test(n)) return 'Qualifier';
  if (/tournament/i.test(n)) return 'League Tournament';
  return n.replace(/\s+/g, ' ').trim();
}
const fit = (t, px) => { const k = Math.max(3, Math.floor(px / 6.3)); return t.length > k ? t.slice(0, k - 1) + '…' : t; };
function drawSeason(rows) {
  const withPts = rows.filter(r => r.pts.length);
  if (!withPts.length) { $('seasonbox').innerHTML = ''; return; }
  const all = withPts.flatMap(r => r.pts);
  const max = Math.max(50, Math.ceil(Math.max(...all.map(p => p.score)) / 50) * 50);
  const W = Math.round(Math.max(300, Math.min(760, ($('seasonbox').clientWidth || 640) - 34))), H = 230, L = 32, R = 10, T = 26, B = 14;
  const n = all.length, step = (W - L - R) / Math.max(1, n - 1 + (withPts.length - 1) * 0.8);
  let x = L, svg = '', dots = '', seps = '', labels = '', hits = '';
  const y = v => T + (H - T - B) * (1 - v / max);
  for (let g = 0; g <= max; g += max > 150 ? 50 : 25)
    svg += `<line class="grid" x1="${L}" x2="${W - R}" y1="${y(g)}" y2="${y(g)}"/><text class="ytick" x="${L - 6}" y="${y(g) + 4}">${g}</text>`;
  withPts.forEach((r, gi) => {
    if (gi) { x += step * 0.8; seps += `<line class="sep" x1="${x - step * 0.9}" x2="${x - step * 0.9}" y1="${T - 18}" y2="${H - B}"/>`; }
    const x0 = x;
    let d = '';
    r.pts.forEach((p, i) => {
      d += (i ? 'L' : 'M') + x.toFixed(1) + ',' + y(p.score).toFixed(1);
      dots += `<circle class="pt" cx="${x.toFixed(1)}" cy="${y(p.score).toFixed(1)}" r="4.5"/>`;
      hits += `<rect class="hit" x="${(x - step / 2).toFixed(1)}" y="${T}" width="${Math.max(step, 14).toFixed(1)}" height="${H - T - B}" data-tip="${esc(shortName(r.e.name))} · ${esc(p.label)}|${p.score} points · ${({W: 'Win', L: 'Loss', T: 'Tie'})[p.r]}" data-x="${x.toFixed(1)}" data-y="${y(p.score).toFixed(1)}"/>`;
      if (i < r.pts.length - 1) x += step;
    });
    svg += `<path class="ln" d="${d}"/>`;
    labels += `<text class="evl" x="${x0}" y="${T - 10}">${esc(fit(shortName(r.e.name), x - x0 + step * 0.7))}</text>`;
    x += step;
  });
  const best = all.reduce((a, p) => p.score > a.score ? p : a, all[0]);
  const table = rows.map(r => {
    const w = r.pts.filter(p => p.r === 'W').length, l = r.pts.filter(p => p.r === 'L').length, t = r.pts.filter(p => p.r === 'T').length;
    const avg = r.pts.length ? Math.round(r.pts.reduce((a, p) => a + p.score, 0) / r.pts.length) : null;
    return `<tr><td>${esc(r.e.name)}<small>${esc(fmtDate(r.e.start))}</small></td><td>${r.rank ? '#' + r.rank : '–'}</td>
      <td>${r.pts.length ? `<span class="w">${w}W</span> <span class="l">${l}L</span>${t ? ` <span class="t">${t}T</span>` : ''}` : '–'}</td>
      <td>${avg ?? '–'}</td><td>${r.pts.length ? Math.max(...r.pts.map(p => p.score)) : '–'}</td><td>${r.opr != null ? Math.round(r.opr) : '–'}</td></tr>`;
  }).join('');
  $('seasonbox').innerHTML = `<h2>Season progress</h2>
    <div class="season glass">
      <div class="chead"><b>${esc(TNAME)}'s alliance score, every match this season</b><small>Season best ${best.score} · hover or tap a dot for details</small></div>
      <div class="chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Line chart of ${esc(TNAME)}'s alliance score in each match this season">${svg}${seps}${labels}${dots}<circle class="hov" r="7" cx="-20" cy="-20"/>${hits}</svg><div class="tip"></div></div>
      <div class="tblwrap"><table class="stbl"><thead><tr><th>Event</th><th>Rank</th><th>Record</th><th>Avg</th><th>Best</th><th>OPR</th></tr></thead><tbody>${table}</tbody></table></div>
    </div>`;
  const chart = $('seasonbox').querySelector('.chart'), tip = chart.querySelector('.tip'), hov = chart.querySelector('.hov');
  const show = el => {
    const [a, b] = el.dataset.tip.split('|');
    tip.innerHTML = `<small>${a}</small><b>${b}</b>`;
    const box = chart.getBoundingClientRect(), sx = box.width / W;
    tip.style.left = Math.min(box.width - 150, Math.max(0, el.dataset.x * sx - 75)) + 'px';
    tip.style.top = Math.max(0, el.dataset.y * sx - 58) + 'px';
    tip.classList.add('on'); hov.classList.add('on'); hov.setAttribute('cx', el.dataset.x); hov.setAttribute('cy', el.dataset.y);
  };
  chart.querySelectorAll('.hit').forEach(h => { h.addEventListener('pointerenter', () => show(h)); h.addEventListener('click', () => show(h)); });
  chart.addEventListener('pointerleave', () => { tip.classList.remove('on'); hov.classList.remove('on'); });
}
