// Team chat for the tracker: Firebase sign-in, admin-approved accounts, a room for all teams and one private room per team.
import * as F from './fb.js';
import { firebaseConfig, ADMIN_EMAIL } from './firebase-config.js';

const $ = id => document.getElementById(id);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const box = $('chat');
// Local testing only: ?emu on localhost talks to the Firebase emulators instead of the real project.
const EMU = /^(localhost|127\.0\.0\.1)$/.test(location.hostname) && new URLSearchParams(location.search).has('emu');
const cfg = EMU ? {apiKey: 'demo-key', authDomain: 'localhost', projectId: 'demo-gb', appId: 'demo'} : firebaseConfig;

const BAD = ['fuck', 'shit', 'bitch', 'asshole', 'bastard', 'dick', 'pussy', 'cunt', 'slut', 'whore', 'fag', 'faggot', 'retard', 'nigger', 'nigga', 'motherfucker', 'bullshit', 'dumbass', 'jackass', 'piss'];
const BAD_RE = new RegExp(`\\b(${BAD.join('|')})(s|es|ed|ing|er|ers)?\\b`, 'gi');
const clean = t => t.replace(BAD_RE, w => w[0] + '*'.repeat(w.length - 1));
const NAME_RE = /^[\p{L}][\p{L}'.-]*( [\p{L}][\p{L}'.-]*)+$/u;

let auth, db, user = null, prof = null, profLoaded = false, view = '';
let room = 'all', msgs = [], unsubMsgs = null, unsubProf = null, firstBatch = true;
let adminOpen = false, unsubAdmin = [], pending = [], members = [], reports = [], emails = new Map();
let menuFor = null;

const isAdmin = () => !!user && user.email === ADMIN_EMAIL && user.emailVerified;
const teamRoom = t => 'team-' + t;
const roomLabel = r => r === 'all' ? '🌎 All teams' : '🤖 Team ' + r.slice(5);
const toast = (h) => window.toast ? window.toast(h) : alert(h.replace(/<[^>]+>/g, ''));
const visible = () => !box.hidden && !document.hidden;
function navDot(on) { const b = document.querySelector('#nav [data-page=chat]'); if (b) b.classList.toggle('dot', on); }

export function start() {
  if (!cfg) {
    box.innerHTML = `<h2>💬 Team chat</h2><div class="msg">The team chat is almost ready. It switches on as soon as the site's Firebase project is connected.</div>`;
    return;
  }
  if (auth) { if (visible()) navDot(false); return; }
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
      if (prof && prof.status === 'approved') {
        if (!unsubMsgs) listen();
        if (isAdmin() && !unsubAdmin.length) startAdmin();
      } else { stopMsgs(); }
      if (was === 'pending' && prof && prof.status === 'approved') toast('🎉 <b>You\'re approved!</b> Welcome to the chat.');
      draw();
    }, err => { profLoaded = true; prof = null; console.warn(err); draw(); });
  });
  document.addEventListener('visibilitychange', () => { if (visible()) navDot(false); });
}
export function shown() {
  navDot(false);
  // on phones, line the chat up under the top of the screen so the message box and typing bar both fit
  if (innerWidth < 760) setTimeout(() => scrollTo({top: box.getBoundingClientRect().top + scrollY - 6, behavior: 'smooth'}), 60);
  scrollDown(true);
}

function setView(name, html) { view = name; box.innerHTML = html; }

// ---------- screens ----------
function draw() {
  if (!user) return drawSignIn();
  if (!profLoaded) return setView('loading', `<h2>💬 Team chat</h2><div class="msg">Loading…</div>`);
  if (!prof) return drawProfile();
  if (prof.status === 'pending') return setView('pending', `<h2>💬 Team chat</h2><div class="cauth glass">
      <div class="big">⏳</div><h3>Waiting for approval</h3>
      <p>Thanks, <b>${esc(prof.name)}</b> (Team ${prof.team})! The admin checks every new account before it can chat. This page updates by itself once you're approved.</p>
      <button data-a="out" class="link">Sign out</button></div>`);
  if (prof.status === 'banned') return setView('banned', `<h2>💬 Team chat</h2><div class="cauth glass">
      <div class="big">🚫</div><h3>This account can't use the chat</h3><p>If you think this is a mistake, email the address at the bottom of the page.</p>
      <button data-a="out" class="link">Sign out</button></div>`);
  drawChat();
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
      <label>Your team<input name="tq" placeholder="Search your team number or name" autocomplete="off" inputmode="search"></label>
      <input type="hidden" name="team"><input type="hidden" name="teamName">
      <div class="tsel"></div><div class="tres"></div>
      <label class="chk"><input type="checkbox" name="age" required> I'm 13 or older</label>
      <small>Your name and team are shown to other approved members. Your email is only seen by the admin.</small>
      <button type="submit" class="pri">Request access</button>
    </form>
    <div class="cerr" role="alert"></div>
    <button data-a="out" class="link">Sign out</button></div>`);
  // start with the team being viewed in the tracker; the person can search for another
  const n = window.TEAM_NOW || 20681;
  fetch(`${FTCSCOUT}/teams/${n}`).then(r => r.ok ? r.json() : null).then(t => { if (t && !box.querySelector('input[name=team]').value) pickTeam(t); }).catch(() => {});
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
  const rooms = ['all', teamRoom(prof.team)];
  if (!rooms.includes(room)) rooms.push(room);   // the admin can open any team's room
  const head = `<div class="crooms">${rooms.map(r => `<button data-room="${r}" class="${r === room ? 'on' : ''}">${roomLabel(r)}</button>`).join('')}
      ${isAdmin() ? `<input data-a="anyroom" class="anyroom" placeholder="Team # room" inputmode="numeric" aria-label="Open any team's room">` : ''}</div>
    <div class="cme"><span>${esc(prof.name)} · ${prof.team}${prof.teamName ? ' ' + esc(prof.teamName) : ''}</span>
      ${isAdmin() ? `<button data-a="admin" class="adm">🛡️ Admin${pending.length + reports.length ? ` <b>${pending.length + reports.length}</b>` : ''}</button>` : ''}
      <button data-a="out" class="link">Sign out</button></div>`;
  if (view !== 'chat:' + room) {
    setView('chat:' + room, `<h2>💬 Team chat</h2><div class="chat glass">
      <div class="ctop">${head}</div>
      <div class="msgs" id="msgs"><div class="cempty">Loading messages…</div></div>
      <form data-f="send" class="composer"><input name="t" maxlength="500" placeholder="Message ${esc(roomLabel(room).replace(/^\S+ /, ''))}…" autocomplete="off" enterkeyhint="send"><button type="submit" aria-label="Send">➤</button></form>
      <div class="cnote">Be kind. Tap ⋯ on a message to report it. ${room === 'all' ? 'Everyone approved, from every team, can read this room.' : 'Only this team (and the admin) can read this room.'}</div>
    </div><div id="adminp"></div>`);
    renderMsgs(true);
    if (visible()) shown();
  } else box.querySelector('.ctop').innerHTML = head;
  drawAdmin();
}

// ---------- messages ----------
function listen() {
  stopMsgs();
  firstBatch = true;
  const q = F.query(F.collection(db, 'rooms', room, 'messages'), F.orderBy('at', 'desc'), F.limit(150));
  unsubMsgs = F.onSnapshot(q, snap => {
    const before = msgs.length;
    msgs = snap.docs.map(d => ({id: d.id, ...d.data({serverTimestamps: 'estimate'})})).reverse();
    const fresh = !firstBatch && snap.docChanges().some(c => c.type === 'added' && c.doc.data().uid !== user.uid);
    firstBatch = false;
    if (fresh && !visible()) navDot(true);
    renderMsgs(before === 0);
  }, err => { console.warn(err); const m = $('msgs'); if (m) m.innerHTML = `<div class="cempty">Couldn't load messages (${esc(err.code || err.message)}).</div>`; });
}
function stopMsgs() { unsubMsgs && unsubMsgs(); unsubMsgs = null; msgs = []; }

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
  if (!msgs.length) { el.innerHTML = `<div class="cempty">No messages yet. Say hi! 👋</div>`; return; }
  let lastUid = null, lastDay = '';
  el.innerHTML = msgs.map(m => {
    const mine = m.uid === user.uid;
    const d = m.at && m.at.toDate ? m.at.toDate() : new Date();
    const day = d.toDateString();
    const sep = day !== lastDay ? `<div class="cday">${d.toDateString() === new Date().toDateString() ? 'Today' : d.toLocaleDateString([], {weekday: 'short', month: 'short', day: 'numeric'})}</div>` : '';
    const cont = m.uid === lastUid && !sep;
    lastUid = m.uid; lastDay = day;
    const menu = menuFor === m.id ? `<div class="mmenu">${!mine ? '<button data-act="report">🚩 Report</button>' : ''}${mine || isAdmin() ? '<button data-act="del">🗑️ Delete</button>' : ''}<button data-act="close">Cancel</button></div>` : '';
    return `${sep}<div class="m${mine ? ' mine' : ''}${cont ? ' cont' : ''}" data-id="${esc(m.id)}">
      ${cont ? '' : `<div class="mh"><b>${esc(m.name)}</b><span class="tb" title="${esc(m.teamName || '')}">${esc(m.team)}${m.teamName ? ' · ' + esc(m.teamName) : ''}</span>${isAdmin() && emails.has(m.uid) ? `<small>${esc(emails.get(m.uid))}</small>` : ''}</div>`}
      <div class="mb"><span class="mt">${esc(clean(m.text || ''))}</span><time>${when(m)}</time><button class="mm" data-menu="${esc(m.id)}" aria-label="Message options">⋯</button></div>${menu}</div>`;
  }).join('');
  scrollDown(force);
}

async function send(input) {
  const text = input.value.trim().replace(/\s+/g, ' ');
  if (!text) return;
  input.value = '';
  try {
    const b = F.writeBatch(db);
    b.set(F.doc(F.collection(db, 'rooms', room, 'messages')), {uid: user.uid, name: prof.name, team: prof.team, teamName: prof.teamName || '', text: text.slice(0, 500), at: F.serverTimestamp()});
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
  unsubAdmin.push(F.onSnapshot(F.collection(db, 'users'), snap => {
    const all = snap.docs.map(d => ({uid: d.id, ...d.data({serverTimestamps: 'estimate'})}));
    pending = all.filter(u => u.status === 'pending').sort((a, b) => (a.createdAt?.seconds || 0) - (b.createdAt?.seconds || 0));
    members = all.filter(u => u.status !== 'pending').sort((a, b) => a.team - b.team || a.name.localeCompare(b.name));
    all.forEach(u => { if (!emails.has(u.uid)) { emails.set(u.uid, ''); F.getDoc(F.doc(db, 'private', u.uid)).then(p => { emails.set(u.uid, p.exists() ? p.data().email : ''); drawAdmin(); }).catch(() => {}); } });
    if (pending.length && !visible()) navDot(true);
    if (view.startsWith('chat')) drawChat();
  }, e => console.warn(e)));
  unsubAdmin.push(F.onSnapshot(F.query(F.collection(db, 'reports'), F.orderBy('at', 'desc')), snap => {
    reports = snap.docs.map(d => ({id: d.id, ...d.data({serverTimestamps: 'estimate'})}));
    if (view.startsWith('chat')) drawChat();
  }, e => console.warn(e)));
}
function stopAdmin() { unsubAdmin.forEach(f => f()); unsubAdmin = []; pending = []; members = []; reports = []; }

function drawAdmin() {
  const p = $('adminp');
  if (!p) return;
  if (!isAdmin() || !adminOpen) { p.innerHTML = ''; return; }
  const who = u => `<b>${esc(u.name)}</b> <span class="tb">${u.team}${u.teamName ? ' · ' + esc(u.teamName) : ''}</span><small>${esc(emails.get(u.uid) || '')}${u.createdAt ? ' · joined ' + u.createdAt.toDate().toLocaleDateString([], {month: 'short', day: 'numeric'}) : ''}</small>`;
  p.innerHTML = `<div class="admin glass">
    <h3>🛡️ Waiting for approval (${pending.length})</h3>
    ${pending.map(u => `<div class="arow"><div>${who(u)}</div><div class="abtn"><button data-adm="approve" data-uid="${u.uid}" class="pri">Approve</button><button data-adm="reject" data-uid="${u.uid}">Reject</button><button data-adm="ban" data-uid="${u.uid}">Block</button></div></div>`).join('') || '<div class="anone">Nobody waiting.</div>'}
    <h3>🚩 Reports (${reports.length})</h3>
    ${reports.map(r => `<div class="arow"><div><b>${esc(r.byName)}</b> reported <b>${esc(r.msgName)}</b> in ${esc(roomLabel(r.room))}<small>“${esc(r.text)}”</small></div><div class="abtn"><button data-adm="delmsg" data-id="${r.id}" class="pri">Delete message</button><button data-adm="dismiss" data-id="${r.id}">Dismiss</button></div></div>`).join('') || '<div class="anone">No reports.</div>'}
    <h3>👥 Members (${members.filter(u => u.status === 'approved').length})</h3>
    ${members.map(u => `<div class="arow${u.status === 'banned' ? ' banned' : ''}"><div>${who(u)}${u.status === 'banned' ? ' <small>🚫 blocked</small>' : ''}</div><div class="abtn">${u.uid === user.uid ? '<small>you</small>' : u.status === 'banned' ? `<button data-adm="approve" data-uid="${u.uid}">Unblock</button>` : `<button data-adm="ban" data-uid="${u.uid}">Block</button>`}</div></div>`).join('')}
  </div>`;
}

async function adminAct(btn) {
  const a = btn.dataset.adm, uid = btn.dataset.uid, id = btn.dataset.id;
  btn.disabled = true;
  try {
    if (a === 'approve') await F.updateDoc(F.doc(db, 'users', uid), {status: 'approved'});
    else if (a === 'ban') { if (!confirm('Block this person from the chat?')) return; await F.updateDoc(F.doc(db, 'users', uid), {status: 'banned'}); }
    else if (a === 'reject') { if (!confirm('Reject this request? They can sign up again.')) return; const b = F.writeBatch(db); b.delete(F.doc(db, 'users', uid)); b.delete(F.doc(db, 'private', uid)); await b.commit(); }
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
      if (mode === 'up') await F.createUserWithEmailAndPassword(auth, f.email.value.trim(), f.pw.value);
      else await F.signInWithEmailAndPassword(auth, f.email.value.trim(), f.pw.value);
    } catch (x) { err(nice(x)); }
  }
  if (kind === 'profile') {
    const name = f.name.value.trim().replace(/\s+/g, ' ');
    if (!NAME_RE.test(name) || name.length < 3 || name.length > 40) return err('Please enter your first and last name.');
    if (!f.team.value) return err('Search for your team and tap it to pick it.');
    if (!f.age.checked) return err('You need to be 13 or older to use the chat. Ask your coach about other ways to connect.');
    const btn = f.querySelector('button[type=submit]'); btn.disabled = true;
    try {
      const b = F.writeBatch(db);
      b.set(F.doc(db, 'users', user.uid), {name, team: +f.team.value, teamName: f.teamName.value, status: isAdmin() ? 'approved' : 'pending', createdAt: F.serverTimestamp(), lastPost: F.serverTimestamp(), ageOk: true});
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
    } else if (act === 'out') { adminOpen = false; await F.signOut(auth); }
    else if (act === 'admin') { adminOpen = !adminOpen; drawAdmin(); if (adminOpen) $('adminp').scrollIntoView({behavior: 'smooth', block: 'start'}); }
    return;
  }
  const r = e.target.closest('[data-room]');
  if (r && r.dataset.room !== room) { room = r.dataset.room; menuFor = null; msgs = []; listen(); drawChat(); return; }
  const mm = e.target.closest('[data-menu]');
  if (mm) { menuFor = menuFor === mm.dataset.menu ? null : mm.dataset.menu; renderMsgs(); return; }
  const act = e.target.closest('[data-act]');
  if (act) {
    const id = act.closest('.m').dataset.id, m = msgs.find(x => x.id === id);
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
  const s = e.target.closest('[data-a=anyroom]');
  if (s && /^\d{1,6}$/.test(s.value.trim())) { room = teamRoom(+s.value.trim()); menuFor = null; msgs = []; listen(); drawChat(); }
});
box.addEventListener('input', e => { if (e.target.name === 'tq') teamSearch(e.target.value); });
