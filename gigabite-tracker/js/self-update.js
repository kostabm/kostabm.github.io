// ===================== Self-update =====================
// When a new version of this page is published, open copies (including the home-screen app) reload themselves.
// Bump the gb-version meta tag whenever the page changes.
(() => {
  const mine = document.querySelector('meta[name=gb-version]').content;
  const u = new URL(location.href);
  if (u.searchParams.has('v')) {            // came from an update: tidy the address and restore the scroll spot
    u.searchParams.delete('v'); history.replaceState(null, '', u.href);
    const y = +sessionStorage.getItem('gb-scroll'); sessionStorage.removeItem('gb-scroll');
    if (y) addEventListener('load', () => setTimeout(() => scrollTo(0, y), 1500));
    setTimeout(() => toast('✨ Updated to the newest version'), 1200);
  }
  let checking = false, last = 0;
  async function check() {
    if (checking || Date.now() - last < 30000) return;
    checking = true; last = Date.now();
    try {
      const r = await fetch('./?check=' + Date.now(), {cache: 'no-store'});
      const m = r.ok && (await r.text()).match(/name="gb-version" content="([^"]+)"/);
      if (m && m[1] !== mine && sessionStorage.getItem('gb-tried') !== m[1]) {   // guard: never loop on one version
        sessionStorage.setItem('gb-tried', m[1]);
        sessionStorage.setItem('gb-scroll', String(scrollY));
        const to = new URL(location.href); to.searchParams.set('v', m[1]);
        if (!document.hidden) toast('✨ Getting the newest version…');
        setTimeout(() => location.replace(to.href), document.hidden ? 0 : 1500);
      }
    } catch {} finally { checking = false; }
  }
  setInterval(() => { if (!document.hidden) check(); }, 120000);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) check(); });
  addEventListener('pageshow', e => { if (e.persisted) check(); });
  setTimeout(check, 5000);
})();
