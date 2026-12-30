// ===================== Light mode =====================
function paintTheme() {
  const light = document.documentElement.classList.contains('light');
  $('theme').innerHTML = light ? '<i>🌙</i><small>Dark</small>' : '<i>☀️</i><small>Light</small>';
  document.querySelector('meta[name=theme-color]').content = light ? '#eef1fb' : '#070914';
}
$('theme').onclick = () => {
  const light = document.documentElement.classList.toggle('light');
  localStorage.setItem('gb-theme', light ? 'light' : 'dark');
  paintTheme();
};
paintTheme();

// ===================== Live result reveal =====================
const seen = {key: '', set: null};
function revealCheck(ours, code) {
  const k = TEAM + ':' + $('season').value + ':' + code;
  const done = ours.filter(m => m.hasBeenPlayed && m.scores && result(m));
  if (seen.key !== k) { seen.key = k; seen.set = new Set(done.map(matchLabel)); return; }   // first look: no pop-up for old results
  const fresh = done.filter(m => !seen.set.has(matchLabel(m)));
  fresh.forEach(m => seen.set.add(matchLabel(m)));
  if (fresh.length) showReveal(fresh[fresh.length - 1]);
}
function showReveal(m) {
  const r = result(m), side = sideOf(m), other = side === 'red' ? 'blue' : 'red';
  const word = {W: 'WIN', L: 'LOSS', T: 'TIE'}[r.r], col = {W: 'var(--win)', L: 'var(--loss)', T: 'var(--tie)'}[r.r];
  const wth = teamsOn(m, side).filter(n => n !== TEAM), vs = teamsOn(m, other);
  document.querySelector('.reveal')?.remove();
  const el = document.createElement('div');
  el.className = 'reveal';
  el.innerHTML = `<div class="rcard" style="--rc:${col}"><small>${esc(TNAME)} · ${matchLabel(m)} result</small>
    <div class="big">${word}</div>
    <div class="sc"><span style="color:var(--${side})">${r.us}</span><span class="x">–</span><span style="color:var(--${other})">${r.them}</span></div>
    <div class="who">${side === 'red' ? 'Red' : 'Blue'} with ${wth.join(', ') || '–'}<br>vs ${vs.join(', ')}</div>
    <div class="tap">tap anywhere to close</div></div>`;
  if (r.r === 'W') {
    const cols = ['#7cf5c4', '#8b7bff', '#ff7ab6', '#ffd23d', '#3d9bff'];
    for (let i = 0; i < 70; i++) {
      const c = document.createElement('i');
      c.className = 'conf';
      c.style.cssText = `left:${Math.random() * 100}%;background:${cols[i % 5]};animation-duration:${2 + Math.random() * 2.5}s;animation-delay:${Math.random() * .8}s;transform:rotate(${Math.random() * 360}deg)`;
      el.appendChild(c);
    }
  }
  const close = () => { el.remove(); clearTimeout(t); };
  el.onclick = close;
  const t = setTimeout(close, 12000);
  document.body.appendChild(el);
  try { navigator.vibrate && navigator.vibrate(r.r === 'W' ? [120, 60, 120, 60, 300] : [300]); } catch {}
  if (alertsOn() && 'Notification' in window && Notification.permission === 'granted') {
    const opts = {body: `${r.us}–${r.them} · ${side === 'red' ? 'Red' : 'Blue'} alliance`, icon: 'apple-touch-icon.png', tag: 'gigabite-result-' + matchLabel(m)};
    navigator.serviceWorker?.getRegistration().then(reg => reg ? reg.showNotification(`${TNAME} ${matchLabel(m)}: ${word}!`, opts) : new Notification(`${TNAME} ${matchLabel(m)}: ${word}!`, opts)).catch(() => {});
  }
}

// ===================== Next event countdown =====================
let cdTarget = null, cdBusy = false, cdAt = 0;
async function drawCountdown(force) {
  if (cdBusy || (!force && Date.now() - cdAt < 60000)) return;
  cdBusy = true; cdAt = Date.now();
  try {
    const box = $('countdown'), season = $('season').value, today = todayStr();
    if (season !== String(currentSeason())) { box.innerHTML = ''; cdTarget = null; return; }
    const evs = await nvEvents(season).catch(() => []);
    const ours = await teamEventCodes(season, TEAM);
    const byCode = new Map(evs.map(e => [e.code, e]));
    const mine = events.map(e => ({...e, ...(byCode.get(e.code) || {})})).concat(evs.filter(e => ours.includes(e.code) && !events.some(x => x.code === e.code)));
    if (mine.some(e => e.start && e.start <= today && today <= (e.end || e.start))) { box.innerHTML = ''; cdTarget = null; return; }  // event day: the tracker takes over
    let next = mine.filter(e => (e.start || '') > today).sort((a, b) => a.start.localeCompare(b.start))[0], reg = true;
    if (!next) {
      const lg = (evs.find(e => ours.includes(e.code) && e.leagueCode) || {}).leagueCode || ((NV_TEAMS.get(TEAM) || {}).region === 'Southern Nevada' ? 'SN' : 'NN');
      next = evs.find(e => e.start > today && (e.leagueCode === lg || e.type === 'Championship') && !/Kickoff|DemoExhibition/.test(e.type));
      reg = false;
    }
    if (!next) { box.innerHTML = ''; cdTarget = null; return; }
    cdTarget = new Date(next.start + 'T08:00:00');
    const d = new Date(next.start + 'T12:00:00');
    const multi = next.end && next.end !== next.start;
    box.innerHTML = `<div class="cd glass"><div class="lab">Next event</div>
      <h3>${esc(next.name || next.code)}</h3>
      <div class="where">${d.toLocaleDateString([], {weekday: 'long', month: 'long', day: 'numeric'})}${multi ? ' – ' + new Date(next.end + 'T12:00:00').toLocaleDateString([], {weekday: 'long', day: 'numeric'}) : ''}${next.venue ? ' · ' + esc(next.venue) : ''}${next.city ? ', ' + esc(next.city) : ''}</div>
      <div class="boxes"><div><b data-cd="d">–</b><small>Days</small></div><div><b data-cd="h">–</b><small>Hours</small></div><div><b data-cd="m">–</b><small>Min</small></div><div><b data-cd="s">–</b><small>Sec</small></div></div>
      ${reg ? '' : `<div class="warn">${esc(TNAME)} isn't signed up yet. This is the next ${next.type === 'Championship' ? '' : (next.leagueCode === 'SN' ? 'Southern' : 'Northern') + ' '}event.</div>`}
      <div class="sub">Counting down to 8:00 AM on the first day. On event day this switches to live match tracking.</div></div>`;
    tickCountdown();
  } finally { cdBusy = false; }
}
function tickCountdown() {
  if (!cdTarget) return;
  let ms = Math.max(0, cdTarget - Date.now());
  const d = Math.floor(ms / 864e5); ms -= d * 864e5;
  const h = Math.floor(ms / 36e5); ms -= h * 36e5;
  const m = Math.floor(ms / 6e4), s = Math.floor((ms - m * 6e4) / 1000);
  const set = (k, v) => { const el = document.querySelector(`[data-cd="${k}"]`); if (el && el.textContent !== String(v)) el.textContent = v; };
  set('d', d); set('h', String(h).padStart(2, '0')); set('m', String(m).padStart(2, '0')); set('s', String(s).padStart(2, '0'));
}
setInterval(tickCountdown, 1000);
