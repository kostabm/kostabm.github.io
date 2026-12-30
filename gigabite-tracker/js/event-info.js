// ===================== Event info & explainer =====================
// Event-day info (where, when, the team's matches) and plain-English explainers, for everyone.
const evInfo = new Map();
function eventInfo(code) {
  const key = $('season').value + '/' + code;
  if (!evInfo.has(key)) evInfo.set(key, get(`/events/${key}`).catch(() => { evInfo.delete(key); return null; }));
  return evInfo.get(key);
}
let parentLast = null;
async function drawParent(matches, code, all) {
  if (matches) parentLast = {matches, code, all};
  const box = $('parentbox');
  if (!parentLast) { box.innerHTML = ''; return; }
  ({matches, code, all} = parentLast);
  const e = await eventInfo(code);
  const ev = events.find(x => x.code === code) || {};
  const name = (e && e.name) || ev.name || code;
  const days = e && e.start ? (e.end && e.end !== e.start ? `${fmtDate(e.start)} – ${fmtDate(e.end)}` : new Date(e.start + 'T12:00:00').toLocaleDateString([], {weekday: 'long', month: 'long', day: 'numeric'})) : '';
  const addr = e ? [e.venue, e.address, [e.city, e.state].filter(Boolean).join(', ')].filter(Boolean) : [];
  const q = encodeURIComponent(addr.join(', '));
  const t = m => m.scheduledStartTime ? new Date(m.scheduledStartTime) : null;
  const mine = matches.slice().sort((a, b) => (t(a) || 0) - (t(b) || 0));
  const timed = (all || []).map(t).filter(d => d && !isNaN(d)).sort((a, b) => a - b);
  const quals = (all || []).filter(m => !m.tournamentLevel || m.tournamentLevel === 'Quals').map(t).filter(d => d && !isNaN(d)).sort((a, b) => a - b);
  const over = (all || []).length && (all || []).every(m => m.hasBeenPlayed);
  const rows = mine.map(m => {
    const side = sideOf(m), r = result(m), d = t(m);
    return `<div class="prow${m.hasBeenPlayed ? ' done' : ''}"><b>${d && !isNaN(d) ? esc(clockTime(d)) : '—'}</b>
      <span>${esc(matchLabel(m))} <span class="pa-side ${side}">${side === 'red' ? 'Red side' : side === 'blue' ? 'Blue side' : ''}</span></span>
      <span class="pres ${r ? r.r : ''}">${r ? `${r.r === 'W' ? 'Won' : r.r === 'L' ? 'Lost' : 'Tie'} ${r.us}–${r.them}` : m.hasBeenPlayed ? 'Played' : 'Upcoming'}</span></div>`;
  }).join('');
  box.innerHTML = `
    <div class="pday glass">
      <h3>📍 ${esc(name)}</h3>
      <div class="pwhen">${esc(days)}${timed.length ? ` · first match ${esc(clockTime(timed[0]))}` : ''}</div>
      ${addr.length ? `<div class="ploc"><div>${addr.map(esc).join('<br>')}</div>
        <a class="pbtn" href="https://www.google.com/maps/search/?api=1&query=${q}" target="_blank" rel="noopener">🗺️ Directions</a>
        ${e.liveStreamURL ? `<a class="pbtn" href="${esc(e.liveStreamURL)}" target="_blank" rel="noopener">📺 Watch live</a>` : ''}</div>` : ''}
      <b>${esc(TNAME)}'s matches</b>
      ${rows ? `<div class="plist">${rows}</div>` : '<p class="pnote">The match schedule isn\'t posted yet. It usually comes out the night before or the morning of the event.</p>'}
      ${quals.length && !over ? `<p class="pnote">⏱️ The last scheduled qualification match is at <b>${esc(clockTime(quals[quals.length - 1]))}</b>. After that come alliance selection, the playoffs, and the awards ceremony, which usually take another 1–2 hours. Events often run 10–30 minutes behind, so the times above can slip.</p>` : ''}
      ${over ? '<p class="pnote">✅ This event is over. Pick an upcoming event above to see its details.</p>' : `<p class="pnote">🔔 Tap <b>Alerts</b> above to get a buzz before each of ${esc(TNAME)}'s matches, so you don't miss one while you're getting snacks.</p>`}
    </div>
    <div class="pexp glass">
      <h3>🤖 FTC in plain English</h3>
      <details><summary>What happens in a match?</summary>
        <p>A match lasts about 2½ minutes. Four robots play at once: two teams on the <b style="color:#ff6b7f">red alliance</b> against two teams on the <b style="color:#6ea4ff">blue alliance</b>.</p>
        <ul><li><b>Autonomous (first 30 seconds):</b> the robots drive themselves using code the students wrote. Nobody touches the controls.</li>
        <li><b>Driver-controlled (about 2 minutes):</b> students drive the robots with game controllers.</li>
        <li><b>Endgame (the final stretch):</b> special bonus tasks worth extra points, so watch the end closely!</li></ul></details>
      <details><summary>Why do partners change every match?</summary>
        <p>In qualification matches, the computer randomly assigns partners and opponents. A team you played against in one match can be your partner in the next one. That's why the score isn't only about one robot: it's the whole alliance's points.</p></details>
      <details><summary>How do rankings work?</summary>
        <p>Teams earn <b>ranking points (RP)</b> for winning or tying a match, plus bonus RP for reaching special goals in the season's game. Teams are ranked by their ranking points; ties are broken by points scored. The exact numbers change each season.</p></details>
      <details><summary>What are the playoffs and "alliance selection"?</summary>
        <p>After the qualification matches, the top-ranked teams become <b>alliance captains</b> and pick other teams to be their partners for the rest of the event. Those alliances then play the playoffs (a double-elimination bracket). Being picked is a big compliment!</p></details>
      <details><summary>League meet, league tournament, championship?</summary>
        <p>Nevada teams play in a league (Northern or Southern). At <b>league meets</b>, match results count toward the league rankings, but there are no playoffs or awards. The <b>League Tournament</b> at the end of the league season adds playoffs and awards, and the best teams there advance to the <b>Nevada Championship</b>. The top teams at the championship can go on to the FIRST Championship.</p></details>
      <details><summary>How are awards decided?</summary>
        <p>Many awards aren't about the robot's score. Judges interview the students and read the team's <b>engineering portfolio</b>, which shows how they designed, built, coded and reached out to their community. The <b>Inspire Award</b> is the top award; others include Think, Connect, Innovate, Control, Design and Motivate.</p></details>
      <details><summary>Words you'll hear</summary>
        <dl><dt>Alliance</dt><dd>The two teams playing together in a match (red or blue).</dd>
        <dt>Quals / Q12</dt><dd>Qualification match number 12.</dd>
        <dt>RP</dt><dd>Ranking points, used to rank teams.</dd>
        <dt>OPR</dt><dd>An estimate of how many points one team adds to its alliance, worked out from all its matches.</dd>
        <dt>Penalty</dt><dd>Points given to the other alliance when a robot breaks a rule.</dd>
        <dt>Pits</dt><dd>The area where each team has a table to fix and improve its robot between matches.</dd></dl></details>
      <details><summary>Tips for event day</summary>
        <ul><li>Matches are short and come fast; check this page for the team's next match before you step away.</li>
        <li>The gym gets loud: ear protection helps for little ones.</li>
        <li>Visiting the pits is usually welcome. Ask the students to show you the robot!</li>
        <li>Bring water and snacks; events often run all day.</li></ul></details>
    </div>`;
}
