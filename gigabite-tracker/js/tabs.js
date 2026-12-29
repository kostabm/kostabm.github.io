// ===================== Section tabs =====================
const PAGES = {live: ['countdown', 'content', 'parentbox'], season: ['seasonbox', 'awards'], nevada: ['nvhub'], favs: ['favs'], chat: ['chat']};
window.TEAM_NOW = TEAM;
let chatMod = null;
function loadChat() {
  chatMod = chatMod || import(new URL('chat.js', document.baseURI).href + '?v=' + encodeURIComponent((document.querySelector('meta[name=gb-version]') || {}).content || '')).catch(e => { chatMod = null; $('chat').innerHTML = `<div class="msg">Couldn't load the chat: ${esc(e.message)}</div>`; throw e; });
  return chatMod.then(m => { m.start(); return m; });
}
function showPage(pg, quiet) {
  if (!PAGES[pg]) pg = 'live';
  for (const [k, ids] of Object.entries(PAGES)) ids.forEach(id => { $(id).hidden = k !== pg; if (k === pg && !quiet) { $(id).classList.remove('page-in'); void $(id).offsetWidth; $(id).classList.add('page-in'); } });
  document.querySelectorAll('#nav [data-page]').forEach(b => b.classList.toggle('on', b.dataset.page === pg));
  const u = new URL(location.href); u.hash = pg === 'live' ? '' : pg; history.replaceState(null, '', u.href);
  if (pg === 'season' && typeof seasonData !== 'undefined' && seasonData.rows) drawSeason(seasonData.rows);   // chart sizes itself to the visible box
  if (pg === 'favs' && typeof drawFavs === 'function') drawFavs(true).catch(() => {});
  if (pg === 'chat') loadChat().then(m => m.shown()).catch(() => {});
  if (!quiet) {   // jump to the top of the section if we're scrolled past it
    const first = PAGES[pg].map(id => $(id)).find(el => el.offsetHeight) || $(PAGES[pg][0]);
    const top = first.getBoundingClientRect().top + scrollY - (innerWidth >= 760 ? 80 : 12);
    if (scrollY > top) scrollTo({top, behavior: 'smooth'});
  }
}
$('nav').addEventListener('click', e => { const b = e.target.closest('[data-page]'); if (b) showPage(b.dataset.page); });
showPage(location.hash.slice(1), true);
if (localStorage.getItem('gb-chat') && location.hash !== '#chat') setTimeout(() => loadChat().catch(() => {}), 3000);   // signed in before: listen for new messages
paintFavBtn();
