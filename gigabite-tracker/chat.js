// Team chat for the tracker: Firebase sign-in, admin-approved accounts, a room for all teams and one private room per team.
import * as F from './fb.js?v=2026-12-07.4';
import { firebaseConfig, ADMIN_EMAIL } from './firebase-config.js?v=2026-12-07.4';

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const box = $('chat');
// Local testing only: ?emu on localhost talks to the Firebase emulators instead of the real project.
const EMU = /^(localhost|127\.0\.0\.1)$/.test(location.hostname) && new URLSearchParams(location.search).has('emu');
const cfg = EMU ? {apiKey: 'demo-key', authDomain: 'localhost', projectId: 'demo-gb', appId: 'demo'} : firebaseConfig;

// ---------- no swearing ----------
// Messages with these words can't be sent (the database rules block the main ones too).
const BAD = ['fuck', 'fucks', 'fucker', 'fuckers', 'fucking', 'fucked', 'fuckin', 'fuckface', 'motherfucker', 'motherfuckers', 'motherfucking', 'shit', 'shits', 'shitty', 'shitting', 'bullshit', 'horseshit',
  'bitch', 'bitches', 'bitching', 'bitchy', 'ass', 'asses', 'asshole', 'assholes', 'dumbass', 'jackass', 'badass', 'smartass', 'bastard', 'bastards',
  'dick', 'dicks', 'dickhead', 'pussy', 'cunt', 'cunts', 'slut', 'sluts', 'whore', 'whores', 'fag', 'fags', 'faggot', 'retard', 'retards', 'retarded',
  'nigger', 'niggers', 'nigga', 'niggas', 'piss', 'pissed', 'damn', 'damned', 'dammit', 'goddamn', 'goddammit', 'crap', 'crappy', 'hell', 'wtf', 'stfu', 'omfg'];
const LEET = {'0': 'o', '1': 'i', '!': 'i', '|': 'i', '3': 'e', '4': 'a', '@': 'a', '$': 's', '5': 's', '7': 't', '8': 'b', '9': 'g', '+': 't'};
const wordRe = w => w[0] + [...w.slice(1)].map(c => `[${c}*#]`).join('');   // f*ck, sh#t
const BAD_RE = new RegExp(`\\b(${BAD.map(wordRe).join('|')})\\b`, 'i');
const BAD_SQUASH = new RegExp(`\\b(${[...new Set(BAD.map(w => w.replace(/(.)\1+/g, '$1')).filter(w => w.length >= 3 && w !== 'ases'))].map(wordRe).join('|')})\\b`, 'i');
function hasSwear(t) {
  let n = String(t).toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '');
  n = n.replace(/[0-9!|@$+]/g, c => LEET[c] || c);
  const joined = n.replace(/\b(?:[a-z*#][\s.\-_,]+){2,}[a-z*#]\b/g, m => m.replace(/[\s.\-_,]+/g, ''));   // "f u c k" -> "fuck"
  return [n, joined].some(x => BAD_RE.test(x) || BAD_SQUASH.test(x.replace(/([a-z])\1+/g, '$1')));   // "fuuuck" -> "fuck"
}
const clean = t => t.replace(new RegExp(BAD_RE.source, 'gi'), w => w[0] + '*'.repeat(w.length - 1));   // old messages, just in case
const NAME_RE = /^[\p{L}][\p{L}'.-]*( [\p{L}][\p{L}'.-]*)+$/u;

let auth, db, user = null, prof = null, profLoaded = false, view = '';
let room = localStorage.getItem('gb-room') || 'all', unsubProf = null;
const subs = new Map();   // room -> {msgs, first, unsub}: both rooms stay live so switching is instant
const drafts = {};
const msgsOf = r => (subs.get(r) || {}).msgs || [];
let adminScope = '', adminOpen = false, unsubAdmin = [], pending = [], members = [], reports = [], emails = new Map();
let menuFor = null;

const isAdmin = () => !!user && (user.email || '').toLowerCase() === ADMIN_EMAIL && user.emailVerified;
const teamRoom = t => 'team-' + t;
// Privileges the admin hands out: moderators (everyone), team captains (their own team), muted (read-only).
const isMod = () => isAdmin() || (!!prof && prof.status === 'approved' && prof.mod === true);
const isCaptain = () => !!prof && prof.status === 'approved' && prof.captain === true && prof.team > 0;
const canManage = () => isMod() || isCaptain();
const shielded = u => u.admin === true || u.mod === true;
const manageBtn = () => canManage() ? `<button data-a="admin" class="adm">🛡️ ${isAdmin() ? 'Admin' : isMod() ? 'Moderate' : 'My team'}${pending.length + reports.length ? ` <b>${pending.length + reports.length}</b>` : ''}</button>` : '';
const roomLabel = r => r === 'all' ? '🌎 All teams' : '🤖 Team ' + r.slice(5);
const toast = (h) => window.toast ? window.toast(h) : alert(h.replace(/<[^>]+>/g, ''));
const visible = () => !box.hidden && !document.hidden;
function navDot(on) { const b = document.querySelector('#nav [data-page=chat]'); if (b) b.classList.toggle('dot', on); }
const myRooms = () => !prof ? [] : inTeam(prof) || isAdmin() ? [teamRoom(prof.team), 'all'] : ['all'];
const seenKey = r => `gb-seen:${user.uid}:${r}`;
const msTime = m => m.at && m.at.toMillis ? m.at.toMillis() : Date.now();
function markSeen(r) { localStorage.setItem(seenKey(r), String(Date.now())); }
function unread(r) {
  if (r === room && visible()) return 0;
  const seen = +localStorage.getItem(seenKey(r)) || 0;
  return msgsOf(r).filter(m => m.uid !== user.uid && msTime(m) > seen).length;
}
function badges() {
  let total = 0;
  for (const r of subs.keys()) {
    const n = unread(r); total += n;
    const b = box.querySelector(`.cswitch [data-room="${r}"] .ub`);
    if (b) b.textContent = n ? (n > 99 ? '99+' : n) : '';
  }
  navDot(total > 0 || (canManage() && pending.length > 0));
}

export function start() {
  if (!cfg) {
    box.innerHTML = `<h2>💬 Team chat</h2><div class="msg">The team chat is almost ready. It switches on as soon as the site's Firebase project is connected.</div>`;
    return;
  }
  if (auth) return;
  const app = F.initializeApp(cfg);
  auth = F.getAuth(app);
  db = F.getFirestore(app);
  if (EMU) {
    F.connectAuthEmulator(auth, 'http://localhost:9099', {disableWarnings: true});
    F.connectFirestoreEmulator(db, 'localhost', 8080);
  }
  setView('loading', `<h2>💬 Team chat</h2><div class="msg">Loading…</div>`);
  F.onAuthStateChanged(auth, u => {
    user = u; prof = null; profLoaded = false;
    unsubProf && unsubProf(); unsubProf = null;
    stopMsgs(); stopAdmin();
    if (!u) { localStorage.removeItem('gb-chat'); draw(); return; }
    localStorage.setItem('gb-chat', '1');
    draw();
    unsubProf = F.onSnapshot(F.doc(db, 'users', u.uid), s => {
      const was = prof && prof.status;
      prof = s.exists() ? s.data() : null; profLoaded = true;
      if (prof && prof.status === 'pending' && isAdmin()) {
        F.updateDoc(F.doc(db, 'users', u.uid), {status: 'approved'}).catch(e => console.warn(e));
      }
      if (prof && prof.status === 'approved') {
        ensureRooms();
        if (isAdmin() && !prof.admin) F.updateDoc(F.doc(db, 'users', u.uid), {admin: true}).catch(e => console.warn(e));   // marks the admin so nobody else can act on them
        const scope = isMod() ? 'mod' : isCaptain() ? 'cap' : '';
        if (scope !== adminScope) { stopAdmin(); adminScope = scope; if (scope) startAdmin(); else adminOpen = false; }
      } else { stopMsgs(); stopAdmin(); adminScope = ''; }
      if (was === 'pending' && prof && prof.status === 'approved') toast('🎉 <b>You\'re approved!</b> Welcome to the chat.');
      draw();
    }, err => { profLoaded = true; prof = null; console.warn(err); draw(); });
  });
  document.addEventListener('visibilitychange', () => { if (visible() && subs.has(room)) markSeen(room); badges(); });
}
export function shown() {
  if (user && subs.has(room)) markSeen(room);
  if (user) badges();
  // on phones, line the chat up under the top of the screen so the message box and typing bar both fit
  if (innerWidth < 760) setTimeout(() => scrollTo({top: box.getBoundingClientRect().top + scrollY - 6, behavior: 'smooth'}), 60);
  scrollDown(true);
}

function setView(name, html) { view = name; box.innerHTML = html; }

// ---------- screens ----------
function draw() {
  if (!user) return drawSignIn();
  if (!profLoaded) return setView('loading', `<h2>💬 Team chat</h2><div class="msg">Loading…</div>`);
  if (!prof && needsVerify()) return drawVerify();
  if (!prof) return drawProfile();
  if (prof.status === 'pending' && needsVerify()) return drawVerify();
  if (prof.status === 'pending') return setView('pending', `<h2>💬 Team chat</h2><div class="cauth glass">
      <div class="big">⏳</div><h3>Waiting for approval</h3>
      <p>Thanks, <b>${esc(prof.name)}</b> (${prof.team ? 'Team ' + prof.team : 'Guest'})! The admin checks every new account before it can chat. This page updates by itself once you're approved.</p>
      <button data-a="out" class="link">Sign out</button></div>`);
  if (prof.status === 'banned') return setView('banned', `<h2>💬 Team chat</h2><div class="cauth glass">
      <div class="big">🚫</div><h3>This account can't use the chat</h3><p>If you think this is a mistake, email the address at the bottom of the page.</p>
      <button data-a="out" class="link">Sign out</button></div>`);
  drawChat();
}

// Email sign-ups confirm their address first (this is also what lets the admin use email + password).
const needsVerify = () => !!user && !user.emailVerified && user.providerData.some(p => p.providerId === 'password');
let verifySentFor = null;
// Who someone is: on the team (no tag), a parent, or a guest.
// Students, coaches and parents get the team's private chat + the everyone chat; guests (no team) get the everyone chat.
const ROLES = {team: '🤖 Student', coach: '🧢 Coach', parent: '👪 Parent', guest: '👋 Guest'};
const roleOf = u => ROLES[u.role] ? u.role : u.parent ? 'parent' : 'team';
const inTeam = u => ['team', 'coach', 'parent'].includes(roleOf(u));
const roleTag = (u, all) => { const r = roleOf(u); return r === 'team' && !all ? '' : `<span class="ptag ${r}">${ROLES[r]}</span>`; };
async function setRole(r) {
  if (inTeam(prof) && r === 'guest' && !confirm(`As a guest you'll only see the everyone chat, not your team's private chat, and only the admin can switch you back. Continue?`)) { view = ''; return drawChat(); }
  try { await F.updateDoc(F.doc(db, 'users', user.uid), {role: r}); toast(`You're now: ${ROLES[r]}`); }
  catch (x) { toast('Couldn\'t change that: ' + esc(x.message)); }
}
function drawVerify() {
  if (view === 'verify') return;
  if (verifySentFor !== user.uid && !sessionStorage.getItem('gb-vsent-' + user.uid)) {
    verifySentFor = user.uid; sessionStorage.setItem('gb-vsent-' + user.uid, '1');
    F.sendEmailVerification(user).catch(() => {});
  }
  setView('verify', `<h2>💬 Team chat</h2><div class="cauth glass">
    <div class="big">📧</div><h3>Check your email</h3>
    <p>We sent a link to <b>${esc(user.email)}</b>. Open it to confirm it's your address, then come back and tap the button below. (Check your spam folder too.)</p>
    <button data-a="verified" class="pri">I clicked the link</button>
    <div class="two"><button data-a="resend">Send the email again</button><button data-a="out">Sign out</button></div>
    <div class="cerr" role="alert"></div></div>`);
}

function drawSignIn() {
  if (view === 'signin') return;
  setView('signin', `<h2>💬 Team chat</h2><div class="cauth glass">
    <h3>Chat with FTC teams everywhere</h3>
    <p>Sign in, then add your real name and team. Every new account is checked by the admin before it can chat.</p>
    <button data-a="google" class="gbtn"><span>G</span> Continue with Google</button>
    <div class="or"><span>or use email</span></div>
    <form data-f="email">
      <input type="email" name="email" placeholder="Email" required autocomplete="email">
      <input type="password" name="pw" placeholder="Password (6+ characters)" minlength="6" required autocomplete="current-password">
      <div class="two"><button type="submit" value="in">Sign in</button><button type="submit" value="up" class="pri">Create account</button></div>
      <button type="button" data-a="reset" class="link">Forgot password?</button>
    </form>
    <div class="cerr" role="alert"></div></div>`);
}

function drawProfile() {
  if (view === 'profile') return;
  setView('profile', `<h2>💬 Team chat</h2><div class="cauth glass">
    <h3>Set up your chat profile</h3>
    <form data-f="profile">
      <label>Your real name<input name="name" placeholder="First and last name" maxlength="40" required autocomplete="name"></label>
      <fieldset class="roles"><legend>I am…</legend>
        <label class="chk"><input type="radio" name="role" value="team" required> 🤖 A student on a team</label>
        <label class="chk"><input type="radio" name="role" value="coach"> 🧢 A coach or mentor</label>
        <label class="chk"><input type="radio" name="role" value="parent"> 👪 A parent or guardian of someone on a team</label>
        <label class="chk"><input type="radio" name="role" value="guest"> 👋 A guest or fan</label>
        <small>Students, coaches and parents pick their team and get its private chat plus the everyone chat. Guests get the everyone chat.</small>
      </fieldset>
      <div class="teampick">
        <label>Your team<input name="tq" placeholder="Search your team number or name" autocomplete="off" inputmode="search"></label>
        <input type="hidden" name="team"><input type="hidden" name="teamName">
        <div class="tsel"></div><div class="tres"></div>
      </div>
      <label class="chk"><input type="checkbox" name="age" required> I'm 13 or older</label>
      <small>Your name and team are shown to other approved members. Your email is only seen by the admin.</small>
      <button type="submit" class="pri">Request access</button>
    </form>
    <div class="cerr" role="alert"></div>
    <button data-a="out" class="link">Sign out</button></div>`);
  // no team picked yet: everyone searches for and chooses their own team
  box.querySelector('.tsel').innerHTML = '<div class="tnote">No team chosen yet. Search above and tap your team.</div>';
}

// ---------- team search (every FTC team in the world, via FTCScout) ----------
const FTCSCOUT = 'https://api.ftcscout.org/rest/v1';
const place = t => [t.city, t.state, t.country].filter(Boolean).join(', ');
function pickTeam(t) {
  const f = box.querySelector('form[data-f=profile]');
  if (!f) return;
  f.team.value = t.number; f.teamName.value = (t.name || '').slice(0, 60);
  box.querySelector('.tsel').innerHTML = `<div class="tchip">✓ <b>${t.number}</b> ${esc(t.name || '')}<small>${esc(place(t))}</small></div>`;
  box.querySelector('.tres').innerHTML = '';
  f.tq.value = '';
}
let searchT, searchN = 0;
function teamSearch(q) {
  clearTimeout(searchT);
  const res = box.querySelector('.tres');
  q = q.trim();
  if (q.length < (/^\d+$/.test(q) ? 1 : 2)) { res.innerHTML = ''; return; }
  res.innerHTML = '<div class="tnote">Searching…</div>';
  searchT = setTimeout(async () => {
    const id = ++searchN;
    try {
      const r = await fetch(`${FTCSCOUT}/teams/search?searchText=${encodeURIComponent(q)}&limit=25`);
      const list = r.ok ? await r.json() : [];
      if (id !== searchN) return;
      const ql = q.toLowerCase(), num = /^\d+$/.test(q) ? +q : null;
      const score = t => num != null ? (t.number === num ? 0 : String(t.number).startsWith(q) ? 1 : 3) : ((t.name || '').toLowerCase() === ql ? 0 : (t.name || '').toLowerCase().startsWith(ql) ? 1 : 2);
      const top = list.filter(t => t.number < 100000).sort((a, b) => score(a) - score(b) || a.number - b.number).slice(0, 8);
      res.innerHTML = top.length ? top.map(t => `<button type="button" class="topt" data-pick='${esc(JSON.stringify({number: t.number, name: t.name, city: t.city, state: t.state, country: t.country}))}'><b>${t.number}</b> ${esc(t.name || '')}<small>${esc(place(t))}</small></button>`).join('')
        : '<div class="tnote">No teams found. Try the team number.</div>';
    } catch { if (id === searchN) res.innerHTML = '<div class="tnote">Couldn\'t search right now. Try again in a moment.</div>'; }
  }, 350);
}

function drawChat() {
  ensureRooms();
  const mine = teamRoom(prof.team);
  const extra = room !== mine && room !== 'all' ? room : null;   // the admin peeking at another team
  const both = myRooms().length > 1;
  const head = !both ? `<div class="cswitch one"><button data-room="all" class="on"><span>🌎 All teams</span><small>Everyone</small><b class="ub"></b></button></div>
    <div class="cpeek">Guests chat here with everyone. Team chats are for students, coaches and parents.</div>
    <div class="cme"><span>${esc(prof.name)} <span class="ptag guest">${ROLES.guest}</span></span>${manageBtn()}
      <button data-a="out" class="link">Sign out</button></div>` : `<div class="cswitch" role="tablist" aria-label="Chat rooms">
      <button role="tab" data-room="${mine}" class="${room === mine ? 'on' : ''}"><span>🤖 My team</span><small>${prof.team}${prof.teamName ? ' · ' + esc(prof.teamName) : ''}</small><b class="ub"></b></button>
      <button role="tab" data-room="all" class="${room === 'all' ? 'on' : ''}"><span>🌎 All teams</span><small>Everyone</small><b class="ub"></b></button>
      <i class="cslide" style="transform:translateX(${room === 'all' ? '100%' : '0'})${extra ? ';opacity:0' : ''}"></i>
    </div>
    ${extra ? `<div class="cpeek">👀 Viewing <b>Team ${extra.slice(5)}</b>'s private room <button data-room="${mine}" class="link">Back to my team</button></div>` : ''}
    <div class="cme"><span>${esc(prof.name)}</span><select data-role class="rolesel" aria-label="Show a tag next to your name">${Object.entries(ROLES).map(([k, v]) => `<option value="${k}"${roleOf(prof) === k ? ' selected' : ''}>${v}</option>`).join('')}</select>
      ${isAdmin() ? `<input data-a="anyroom" class="anyroom" placeholder="Team # room" inputmode="numeric" aria-label="Open any team's room">` : ''}${manageBtn()}
      <button data-a="out" class="link">Sign out</button></div>`;
  if (view !== 'chat:' + room) {
    const old = box.querySelector('form[data-f=send] input');
    if (old && view.startsWith('chat:')) drafts[view.slice(5)] = old.value;
    setView('chat:' + room, `<h2>💬 Team chat</h2><div class="chat glass">
      <div class="ctop">${head}</div>
      <div class="msgs" id="msgs"><div class="cempty">Loading messages…</div></div>
      <form data-f="send" class="composer"><input name="t" maxlength="500" placeholder="${room === 'all' ? 'Message all teams…' : room === mine ? 'Message your team…' : 'Message Team ' + room.slice(5) + '…'}" autocomplete="off" enterkeyhint="send"><button type="submit" aria-label="Send">➤</button></form>
      <div class="cwarn" hidden>🚫 No swearing, please. This message can't be sent.</div>
      <div class="cnote">${room === 'all' ? '🌎 Everyone approved, from every team, can read this room.' : '🔒 Only ' + (room === mine ? 'your team' : 'this team') + ' (and the admin) can read this room.'} Swipe sideways to switch rooms. Tap ⋯ to report a message.</div>
    </div><div id="adminp"></div>`);
    box.querySelector('form[data-f=send] input').value = drafts[room] || '';
    renderMsgs(true);
    if (visible()) shown();
  } else box.querySelector('.ctop').innerHTML = head;
  // muted: can read, can't post
  const inp = box.querySelector('form[data-f=send] input'), sb = box.querySelector('form[data-f=send] button');
  if (inp) {
    if (!inp.dataset.ph) inp.dataset.ph = inp.placeholder;
    inp.disabled = sb.disabled = !!prof.muted;
    inp.placeholder = prof.muted ? '🔇 A moderator has muted you. You can still read.' : inp.dataset.ph;
  }
  badges();
  drawAdmin();
}
function switchRoom(r) {
  if (!r || r === room) return;
  room = r; menuFor = null;
  if (myRooms().includes(r)) localStorage.setItem('gb-room', r);
  drawChat();
}

// ---------- messages ----------
function ensureRooms() {
  const want = myRooms();
  if (!want.includes(room)) { if (isAdmin() && room.startsWith('team-')) want.push(room); else room = 'all'; }
  for (const r of want) if (!subs.has(r)) listenRoom(r);
  for (const r of [...subs.keys()]) if (!want.includes(r)) { subs.get(r).unsub(); subs.delete(r); }
}
function listenRoom(r, tries = 0) {
  const st = {msgs: [], first: true, loaded: false, unsub: null};
  subs.set(r, st);
  if (!localStorage.getItem(seenKey(r))) markSeen(r);   // first visit: only count messages from now on as unread
  const q = F.query(F.collection(db, 'rooms', r, 'messages'), F.orderBy('at', 'desc'), F.limit(150));
  st.unsub = F.onSnapshot(q, snap => {
    const had = st.msgs.length;
    st.msgs = snap.docs.map(d => ({id: d.id, ...d.data({serverTimestamps: 'estimate'})})).reverse();
    st.first = false; st.loaded = true;
    if (r === room) { if (visible()) markSeen(r); renderMsgs(had === 0); }
    badges();
  }, err => {
    // A brand-new account can be a moment ahead of the database: try again a few times before showing an error.
    if (err.code === 'permission-denied' && tries < 4 && subs.get(r) === st) {
      subs.delete(r);
      return setTimeout(() => { if (prof && prof.status === 'approved' && !subs.has(r)) listenRoom(r, tries + 1); }, 1200 * (tries + 1));
    }
    console.warn(err); if (r === room) { const m = $('msgs'); if (m) m.innerHTML = `<div class="cempty">Couldn't load messages (${esc(err.code || err.message)}).</div>`; } });
}
function stopMsgs() { subs.forEach(st => st.unsub && st.unsub()); subs.clear(); }

function when(m) {
  const d = m.at && m.at.toDate ? m.at.toDate() : new Date();
  const today = d.toDateString() === new Date().toDateString();
  return d.toLocaleString([], today ? {hour: 'numeric', minute: '2-digit'} : {month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'});
}
function scrollDown(force) {
  const el = $('msgs');
  if (!el) return;
  if (force || el.scrollHeight - el.scrollTop - el.clientHeight < 140) el.scrollTop = el.scrollHeight;
}
function renderMsgs(force) {
  const el = $('msgs');
  if (!el) return;
  const st = subs.get(room), msgs = msgsOf(room);
  if (!st || !st.loaded) { el.innerHTML = `<div class="cempty">Loading messages…</div>`; return; }
  if (!msgs.length) { el.innerHTML = `<div class="cempty">${room === 'all' ? 'No messages yet. Say hi to everyone! 👋' : 'No messages yet. Say hi to your team! 👋'}</div>`; return; }
  let lastUid = null, lastDay = '';
  el.innerHTML = msgs.map(m => {
    const mine = m.uid === user.uid;
    const d = m.at && m.at.toDate ? m.at.toDate() : new Date();
    const day = d.toDateString();
    const sep = day !== lastDay ? `<div class="cday">${d.toDateString() === new Date().toDateString() ? 'Today' : d.toLocaleDateString([], {weekday: 'short', month: 'short', day: 'numeric'})}</div>` : '';
    const cont = m.uid === lastUid && !sep;
    lastUid = m.uid; lastDay = day;
    const menu = menuFor === m.id ? `<div class="mmenu">${!mine ? '<button data-act="report">🚩 Report</button>' : ''}${mine || isMod() || (isCaptain() && room === teamRoom(prof.team)) ? '<button data-act="del">🗑️ Delete</button>' : ''}<button data-act="close">Cancel</button></div>` : '';
    return `${sep}<div class="m${mine ? ' mine' : ''}${cont ? ' cont' : ''}" data-id="${esc(m.id)}">
      ${cont ? '' : `<div class="mh"><b>${esc(m.name)}</b>${roleTag(m)}${m.team ? `<span class="tb" title="${esc(m.teamName || '')}">${esc(m.team)}${m.teamName ? ' · ' + esc(m.teamName) : ''}</span>` : ''}${isAdmin() && emails.has(m.uid) ? `<small>${esc(emails.get(m.uid))}</small>` : ''}</div>`}
      <div class="mb"><span class="mt">${esc(clean(m.text || ''))}</span><time>${when(m)}</time><button class="mm" data-menu="${esc(m.id)}" aria-label="Message options">⋯</button></div>${menu}</div>`;
  }).join('');
  scrollDown(force);
}

async function send(input) {
  const text = input.value.trim().replace(/\s+/g, ' ');
  if (!text) return;
  if (hasSwear(text)) {
    input.classList.add('bad'); input.focus();
    toast('🚫 <b>Please keep it clean.</b> Swearing isn\'t allowed in the chat. Change the message and try again.');
    return;
  }
  input.value = '';
  try {
    const b = F.writeBatch(db);
    b.set(F.doc(F.collection(db, 'rooms', room, 'messages')), {uid: user.uid, name: prof.name, team: prof.team, teamName: prof.teamName || '', text: text.slice(0, 500), at: F.serverTimestamp(), ...(prof.role && prof.role !== 'team' ? {role: prof.role} : {})});
    b.update(F.doc(db, 'users', user.uid), {lastPost: F.serverTimestamp()});
    await b.commit();
    scrollDown(true);
  } catch (e) {
    input.value = text;
    toast(e.code === 'permission-denied' ? 'Slow down a little: one message every 2 seconds.' : 'Couldn\'t send: ' + esc(e.message));
  }
}

// ---------- admin ----------
function startAdmin() {
  stopAdmin();
  const mod = isMod();
  unsubAdmin.push(F.onSnapshot(F.collection(db, 'users'), snap => {
    let all = snap.docs.map(d => ({uid: d.id, ...d.data({serverTimestamps: 'estimate'})}));
    if (!mod) all = all.filter(u => u.team === prof.team);   // captains manage their own team
    pending = all.filter(u => u.status === 'pending').sort((a, b) => (a.createdAt?.seconds || 0) - (b.createdAt?.seconds || 0));
    members = all.filter(u => u.status !== 'pending').sort((a, b) => a.team - b.team || a.name.localeCompare(b.name));
    if (isAdmin()) all.forEach(u => { if (!emails.has(u.uid)) { emails.set(u.uid, ''); F.getDoc(F.doc(db, 'private', u.uid)).then(p => { emails.set(u.uid, p.exists() ? p.data().email : ''); drawAdmin(); }).catch(() => {}); } });
    if (view.startsWith('chat')) drawChat();
  }, e => console.warn(e)));
  const rq = mod ? F.query(F.collection(db, 'reports'), F.orderBy('at', 'desc'))
    : F.query(F.collection(db, 'reports'), F.where('room', '==', teamRoom(prof.team)));
  unsubAdmin.push(F.onSnapshot(rq, snap => {
    reports = snap.docs.map(d => ({id: d.id, ...d.data({serverTimestamps: 'estimate'})})).sort((a, b) => (b.at?.seconds || 0) - (a.at?.seconds || 0));
    if (view.startsWith('chat')) drawChat();
  }, e => console.warn(e)));
}
function stopAdmin() { unsubAdmin.forEach(f => f()); unsubAdmin = []; pending = []; members = []; reports = []; }

// What the person signed in may do to someone else
function powers(u) {
  const self = u.uid === user.uid;
  if (isAdmin()) return {status: !self, role: true, team: true, mute: !self, grant: !self};
  if (isMod() && !shielded(u) && !self) return {status: true, role: true, team: true, mute: true, grant: false};
  if (isCaptain() && !shielded(u) && !u.captain && !self && u.team === prof.team) return {status: true, role: false, team: false, mute: true, grant: false};
  return {};
}

function drawAdmin() {
  const p = $('adminp');
  if (!p) return;
  if (!canManage() || !adminOpen) { p.innerHTML = ''; return; }
  const tags = u => (u.admin ? ' <span class="ptag adm">👑 Admin</span>' : '') + (u.mod ? ' <span class="ptag mod">🛡️ Mod</span>' : '')
    + (u.captain ? ' <span class="ptag cap">🎖️ Captain</span>' : '') + (u.muted ? ' <span class="ptag muted">🔇 Muted</span>' : '');
  const who = u => {
    const pw = powers(u);
    const role = pw.role ? `<select data-admrole="${u.uid}" class="rolesel" aria-label="Role">${Object.entries(ROLES).map(([k, v]) => `<option value="${k}"${roleOf(u) === k ? ' selected' : ''}${!u.team && k !== 'guest' ? ' disabled' : ''}>${v}</option>`).join('')}</select>` : roleTag(u, true);
    return `<b>${esc(u.name)}</b> ${role}${tags(u)} ${u.team ? `<span class="tb">${u.team}${u.teamName ? ' · ' + esc(u.teamName) : ''}</span>` : '<span class="tb">no team</span>'}<small>${esc(emails.get(u.uid) || '')}${u.createdAt ? (emails.get(u.uid) ? ' · ' : '') + 'joined ' + u.createdAt.toDate().toLocaleDateString([], {month: 'short', day: 'numeric'}) : ''}</small>`;
  };
  const btn = (a, u, label, cls = '') => `<button data-adm="${a}" data-uid="${u.uid}"${cls ? ` class="${cls}"` : ''}>${label}</button>`;
  const controls = u => {
    const pw = powers(u);
    if (u.uid === user.uid) return '<small>you</small>';
    const out = [];
    if (pw.team) out.push(btn('team', u, '🔁 Team'));
    if (pw.mute && u.status !== 'banned') out.push(u.muted ? btn('unmute', u, '🔊 Unmute') : btn('mute', u, '🔇 Mute'));
    if (pw.grant) out.push(u.mod ? btn('unmod', u, 'Remove mod') : btn('mod', u, '🛡️ Make mod'));
    if (pw.grant && u.team) out.push(u.captain ? btn('uncap', u, 'Remove captain') : btn('cap', u, '🎖️ Make captain'));
    if (pw.status) out.push(u.status === 'banned' ? btn('approve', u, 'Unblock') : btn('ban', u, '🚫 Block'));
    return out.join('') || '<small>—</small>';
  };
  const scope = isMod() ? '' : ` for Team ${prof.team}`;
  p.innerHTML = `<div class="admin glass">
    ${!isAdmin() ? `<div class="anone">${isMod() ? '🛡️ You\'re a moderator: you can approve, block, mute and move people, and handle reports.' : `🎖️ You're Team ${prof.team}'s captain: you can approve, block and mute people on your team, and delete messages in your team chat.`}</div>` : ''}
    <h3>⏳ Waiting for approval${scope} (${pending.length})</h3>
    ${pending.map(u => `<div class="arow"><div>${who(u)}</div><div class="abtn">${powers(u).status ? `${btn('approve', u, 'Approve', 'pri')}${btn('reject', u, 'Reject')}${btn('ban', u, 'Block')}` : '<small>—</small>'}</div></div>`).join('') || '<div class="anone">Nobody waiting.</div>'}
    <h3>🚩 Reports${scope} (${reports.length})</h3>
    ${reports.map(r => `<div class="arow"><div><b>${esc(r.byName)}</b> reported <b>${esc(r.msgName)}</b> in ${esc(roomLabel(r.room))}<small>“${esc(r.text)}”</small></div><div class="abtn"><button data-adm="delmsg" data-id="${r.id}" class="pri">Delete message</button><button data-adm="dismiss" data-id="${r.id}">Dismiss</button></div></div>`).join('') || '<div class="anone">No reports.</div>'}
    <h3>👥 Members${scope} (${members.filter(u => u.status === 'approved').length})</h3>
    ${members.map(u => `<div class="arow${u.status === 'banned' ? ' banned' : ''}"><div>${who(u)}${u.status === 'banned' ? ' <small>🚫 blocked</small>' : ''}</div><div class="abtn">${controls(u)}</div></div>`).join('')}
  </div>`;
}

async function moveTeam(uid) {
  const u = [...members, ...pending].find(x => x.uid === uid);
  const n = parseInt((prompt(`Move ${u ? u.name : 'this person'} to which team? Type the team number.`) || '').replace(/\D/g, ''), 10);
  if (!(n > 0 && n < 100000)) return;
  let name = '';
  try { const r = await fetch(`${FTCSCOUT}/teams/${n}`); if (r.ok) name = ((await r.json()).name || '').slice(0, 60); } catch {}
  if (!name && !confirm(`Couldn't find team ${n} on FTCScout. Move them anyway?`)) return;
  if (name && !confirm(`Move ${u ? u.name : 'them'} to ${n} · ${name}?`)) return;
  await F.updateDoc(F.doc(db, 'users', uid), {team: n, teamName: name});
  toast(`Moved to Team ${n}${name ? ' · ' + esc(name) : ''}`);
}

async function adminAct(btn) {
  const a = btn.dataset.adm, uid = btn.dataset.uid, id = btn.dataset.id;
  const set = data => F.updateDoc(F.doc(db, 'users', uid), data);
  btn.disabled = true;
  try {
    if (a === 'approve') await set({status: 'approved'});
    else if (a === 'ban') { if (!confirm('Block this person from the chat?')) return; await set({status: 'banned'}); }
    else if (a === 'reject') {
      if (!confirm('Reject this request? They can sign up again.')) return;
      const b = F.writeBatch(db); b.delete(F.doc(db, 'users', uid)); if (isMod()) b.delete(F.doc(db, 'private', uid)); await b.commit();
    }
    else if (a === 'mute') { await set({muted: true}); toast('🔇 Muted: they can read but not post'); }
    else if (a === 'unmute') { await set({muted: false}); toast('🔊 Unmuted'); }
    else if (a === 'mod') { if (!confirm('Make this person a moderator? They can approve, block, mute and move anyone except you, and delete any message.')) return; await set({mod: true}); toast('🛡️ Now a moderator'); }
    else if (a === 'unmod') { await set({mod: false}); toast('No longer a moderator'); }
    else if (a === 'cap') { if (!confirm('Make this person their team\'s captain? They can approve, block and mute people on their team and delete messages in the team chat.')) return; await set({captain: true}); toast('🎖️ Now team captain'); }
    else if (a === 'uncap') { await set({captain: false}); toast('No longer team captain'); }
    else if (a === 'team') await moveTeam(uid);
    else if (a === 'delmsg') { const r = reports.find(x => x.id === id); const b = F.writeBatch(db); if (r) b.delete(F.doc(db, 'rooms', r.room, 'messages', r.mid)); b.delete(F.doc(db, 'reports', id)); await b.commit(); toast('Message deleted'); }
    else if (a === 'dismiss') await F.deleteDoc(F.doc(db, 'reports', id));
  } catch (e) { toast('That didn\'t work: ' + esc(e.message)); } finally { btn.disabled = false; }
}

// ---------- events ----------
function err(msg) { const e = box.querySelector('.cerr'); if (e) e.textContent = msg; }
const nice = e => ({
  'auth/invalid-credential': 'Wrong email or password.', 'auth/wrong-password': 'Wrong email or password.', 'auth/user-not-found': 'No account with that email yet. Tap "Create account".',
  'auth/email-already-in-use': 'That email already has an account. Tap "Sign in".', 'auth/weak-password': 'Use a password with at least 6 characters.',
  'auth/invalid-email': 'That email doesn\'t look right.', 'auth/popup-closed-by-user': 'Google sign-in was closed.', 'auth/too-many-requests': 'Too many tries. Wait a minute and try again.',
  'auth/popup-blocked': 'Your browser blocked the Google window. Use email instead, or open this site in Safari/Chrome.',
}[e.code] || e.message);

box.addEventListener('submit', async e => {
  e.preventDefault();
  const f = e.target, kind = f.dataset.f;
  if (kind === 'send') return send(f.t);
  if (kind === 'email') {
    const mode = e.submitter && e.submitter.value;
    err('');
    try {
      if (mode === 'up') {
        await F.createUserWithEmailAndPassword(auth, f.email.value.trim(), f.pw.value);   // the confirm screen sends the email
      }
      else await F.signInWithEmailAndPassword(auth, f.email.value.trim(), f.pw.value);
    } catch (x) { err(nice(x)); }
  }
  if (kind === 'profile') {
    const name = f.name.value.trim().replace(/\s+/g, ' ');
    if (!NAME_RE.test(name) || name.length < 3 || name.length > 40) return err('Please enter your first and last name.');
    if (hasSwear(name)) return err('Please use your real name.');
    const role = (f.querySelector('input[name=role]:checked') || {}).value;
    if (!role) return err('Pick whether you\'re a student, coach, parent, or guest.');
    if (role !== 'guest' && !f.team.value) return err('Search for your team and tap it to pick it.');
    if (!f.age.checked) return err('You need to be 13 or older to use the chat. Ask your coach about other ways to connect.');
    const btn = f.querySelector('button[type=submit]'); btn.disabled = true;
    try {
      const b = F.writeBatch(db);
      b.set(F.doc(db, 'users', user.uid), {name, team: role === 'guest' ? 0 : +f.team.value, teamName: role === 'guest' ? '' : f.teamName.value, status: isAdmin() ? 'approved' : 'pending', createdAt: F.serverTimestamp(), lastPost: F.serverTimestamp(), ageOk: true, ...(role !== 'team' ? {role} : {})});
      b.set(F.doc(db, 'private', user.uid), {email: user.email});
      await b.commit();
    } catch (x) { err('Couldn\'t save: ' + x.message); btn.disabled = false; }
  }
});
box.addEventListener('click', async e => {
  const a = e.target.closest('[data-a]');
  if (a) {
    const act = a.dataset.a;
    if (act === 'google') {
      err('');
      try { await F.signInWithPopup(auth, new F.GoogleAuthProvider()); } catch (x) { err(nice(x)); }
    } else if (act === 'reset') {
      const em = box.querySelector('input[name=email]').value.trim();
      if (!em) return err('Type your email above first, then tap "Forgot password?".');
      try { await F.sendPasswordResetEmail(auth, em); err('Check your email for a link to reset your password.'); } catch (x) { err(nice(x)); }
    } else if (act === 'verified') {
      err('');
      try {
        await F.reload(auth.currentUser);
        user = auth.currentUser;
        if (!user.emailVerified) return err('Not confirmed yet. Open the link in the email first, then tap the button again.');
        await user.getIdToken(true);
        if (prof && prof.status === 'pending' && isAdmin()) await F.updateDoc(F.doc(db, 'users', user.uid), {status: 'approved'});
        view = ''; draw();
      } catch (x) { err(nice(x)); }
    } else if (act === 'resend') {
      try { await F.sendEmailVerification(auth.currentUser); err('Sent! Check your inbox (and spam).'); } catch (x) { err(nice(x)); }
    } else if (act === 'out') { adminOpen = false; await F.signOut(auth); }
    else if (act === 'admin') { adminOpen = !adminOpen; drawAdmin(); if (adminOpen) $('adminp').scrollIntoView({behavior: 'smooth', block: 'start'}); }
    return;
  }
  const r = e.target.closest('[data-room]');
  if (r) { switchRoom(r.dataset.room); return; }
  const mm = e.target.closest('[data-menu]');
  if (mm) { menuFor = menuFor === mm.dataset.menu ? null : mm.dataset.menu; renderMsgs(); return; }
  const act = e.target.closest('[data-act]');
  if (act) {
    const id = act.closest('.m').dataset.id, m = msgsOf(room).find(x => x.id === id);
    menuFor = null;
    if (act.dataset.act === 'del' && m && confirm('Delete this message?')) {
      try { await F.deleteDoc(F.doc(db, 'rooms', room, 'messages', id)); } catch (x) { toast('Couldn\'t delete: ' + esc(x.message)); }
    } else if (act.dataset.act === 'report' && m) {
      try {
        await F.addDoc(F.collection(db, 'reports'), {room, mid: id, text: m.text, msgUid: m.uid, msgName: m.name, by: user.uid, byName: prof.name, at: F.serverTimestamp()});
        toast('Thanks. The admin will look at it.');
      } catch (x) { toast('Couldn\'t report: ' + esc(x.message)); }
    }
    renderMsgs();
    return;
  }
  const pk = e.target.closest('[data-pick]');
  if (pk) { pickTeam(JSON.parse(pk.dataset.pick)); return; }
  const adm = e.target.closest('[data-adm]');
  if (adm) adminAct(adm);
});
box.addEventListener('change', e => {
  if (e.target.matches('input[name=role]')) { const tp = box.querySelector('.teampick'); if (tp) tp.hidden = e.target.value === 'guest'; return; }
  if (e.target.matches('[data-role]')) return setRole(e.target.value);
  if (e.target.matches('[data-admrole]')) return F.updateDoc(F.doc(db, 'users', e.target.dataset.admrole), {role: e.target.value}).then(() => toast('Role changed')).catch(x => toast('That didn\'t work: ' + esc(x.message)));
  const s = e.target.closest('[data-a=anyroom]');
  if (s && /^\d{1,6}$/.test(s.value.trim())) { const r = teamRoom(+s.value.trim()); room = r; ensureRooms(); room = ''; switchRoom(r); }
});
box.addEventListener('input', e => {
  if (e.target.name === 'tq') teamSearch(e.target.value);
  if (e.target.name === 't') {   // warn while typing
    const bad = hasSwear(e.target.value);
    e.target.classList.toggle('bad', bad);
    const n = box.querySelector('.cwarn');
    if (n) n.hidden = !bad;
  }
});

// swipe sideways on the messages to flip between "My team" and "All teams"
let touch = null;
box.addEventListener('touchstart', e => { if (e.target.closest('#msgs') && e.touches.length === 1) touch = {x: e.touches[0].clientX, y: e.touches[0].clientY, t: Date.now()}; }, {passive: true});
box.addEventListener('touchend', e => {
  if (!touch || !prof) return;
  const dx = e.changedTouches[0].clientX - touch.x, dy = e.changedTouches[0].clientY - touch.y, dt = Date.now() - touch.t;
  touch = null;
  if (Math.abs(dx) < 60 || Math.abs(dy) > Math.abs(dx) * 0.6 || dt > 700) return;
  const [mine] = myRooms();
  switchRoom(dx < 0 ? 'all' : mine);   // swipe left = All teams (right side), swipe right = My team
}, {passive: true});
