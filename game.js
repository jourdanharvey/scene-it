// Brooke's Scene It: the phone game.
// The phone plays a hidden song through Spotify; players name the movie, then slide
// the song into their own timeline by the movie's release year. Keep going while you're
// right; lock in before a wrong spot wipes the cards from that turn.
'use strict';
{
const VERSION = 'game v4';
const CLIENT_ID = '68a0c848fed9448a86954d03a3e7c95c';
const REDIRECT_URI = location.origin + location.pathname.replace(/index\.html$/, '');
const SCOPES = 'user-modify-playback-state user-read-playback-state user-read-private';
const API = 'https://api.spotify.com/v1';
const WIN_AT = 10;
const SAVE_KEY = 'sceneit_game_v1';
const PLAYED_KEY = 'sceneit_played_v1';
const CAT = {
  '90s favourite': ['#F7D6E5', '#9C1A57', '#C9A3B5', '#4A3F47'],
  '2000s favourite': ['#FBE3C4', '#8F420A', '#D9B48A', '#4D4033'],
  '2010s favourite': ['#E4DDF7', '#53389E', '#B6A8DB', '#433D57'],
  'Holiday': ['#D3EBD5', '#1D6436', '#9FC4A4', '#3E4A40'],
  'Popular classic': ['#D2E2F6', '#1E4C94', '#9DB5D6', '#3E4656'],
};

const app = document.getElementById('app');
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch {} },
  del(k) { try { localStorage.removeItem(k); } catch {} },
};
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------- Spotify login (PKCE) and playback ----------------
function randomString(len) {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  return Array.from(crypto.getRandomValues(new Uint8Array(len)), (b) => chars[b % chars.length]).join('');
}
async function sha256base64url(text) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return btoa(String.fromCharCode(...new Uint8Array(d))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
async function startLogin() {
  const verifier = randomString(64), state = randomString(16);
  store.set('sceneit_verifier', verifier);
  store.set('sceneit_state', state);
  const p = new URLSearchParams({ response_type: 'code', client_id: CLIENT_ID, scope: SCOPES, redirect_uri: REDIRECT_URI,
    code_challenge_method: 'S256', code_challenge: await sha256base64url(verifier), state });
  location.href = 'https://accounts.spotify.com/authorize?' + p;
}
function saveTokens(d) {
  store.set('sceneit_scopes', SCOPES);
  store.set('sceneit_access', d.access_token);
  if (d.refresh_token) store.set('sceneit_refresh', d.refresh_token);
  store.set('sceneit_expires', String(Date.now() + (d.expires_in - 60) * 1000));
}
async function tokenRequest(body) {
  const res = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(body) });
  if (!res.ok) throw new Error('token ' + res.status);
  saveTokens(await res.json());
}
async function finishLogin(code, state) {
  const verifier = store.get('sceneit_verifier');
  if (!verifier || state !== store.get('sceneit_state')) throw new Error('login state mismatch');
  await tokenRequest({ grant_type: 'authorization_code', code, redirect_uri: REDIRECT_URI, client_id: CLIENT_ID, code_verifier: verifier });
  store.del('sceneit_verifier'); store.del('sceneit_state');
}
async function accessToken() {
  if (store.get('sceneit_scopes') !== SCOPES) return null;
  const t = store.get('sceneit_access');
  if (t && Date.now() < Number(store.get('sceneit_expires') || 0)) return t;
  const refresh = store.get('sceneit_refresh');
  if (!refresh) return null;
  try { await tokenRequest({ grant_type: 'refresh_token', refresh_token: refresh, client_id: CLIENT_ID }); return store.get('sceneit_access'); }
  catch { return null; }
}
async function api(method, path, body, retried) {
  const token = await accessToken();
  if (!token) throw Object.assign(new Error('not logged in'), { status: 401 });
  const res = await fetch(API + path, { method, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined });
  if (res.status === 401 && !retried) { store.set('sceneit_expires', '0'); return api(method, path, body, true); }
  if (!res.ok) {
    let reason = '';
    try { const e = (await res.json()).error || {}; reason = e.reason || e.message || ''; } catch {}
    throw Object.assign(new Error('api ' + res.status), { status: res.status, reason });
  }
  return res.status === 204 || res.status === 202 ? null : res.json().catch(() => null);
}
async function pickDevice() {
  const data = await api('GET', '/me/player/devices');
  const ds = (data && data.devices) || [];
  return ds.find((d) => d.is_active) || ds.find((d) => d.type === 'Smartphone') || ds[0] || null;
}

const audio = { deviceId: null, playing: false, paused: false, status: '', hint: '', needWake: false, busy: false };
async function startOnSomeDevice(uri) {
  const body = { uris: [uri], position_ms: 0 };
  for (let i = 0; i < 3; i++) {
    const d = await pickDevice();
    if (d) {
      try { await api('PUT', '/me/player/play?device_id=' + encodeURIComponent(d.id), body); store.set('sceneit_last_device', d.id); return d.id; }
      catch (err) { if (err.status !== 404) throw err; }
    }
    await sleep(800);
  }
  const last = store.get('sceneit_last_device');
  if (last) {
    try { await api('PUT', '/me/player/play?device_id=' + encodeURIComponent(last), body); return last; }
    catch (err) { if (err.status !== 404) throw err; }
  }
  return null;
}
async function playCurrent() {
  const card = deck.get(G.cur);
  if (!card || audio.busy) return;
  audio.busy = true; audio.needWake = false;
  setStatus('Starting the music…');
  try {
    const id = await startOnSomeDevice('spotify:track:' + card.track);
    if (!id) { audio.needWake = true; setStatus('Spotify is asleep.', 'Tap Wake Spotify. It opens Spotify for a second; come straight back and the song starts.'); return; }
    audio.deviceId = id; audio.playing = true; audio.paused = false;
    setStatus('');
  } catch (err) {
    if (err.status === 401) { G.needLogin = true; setStatus('Spotify needs you to connect again.'); }
    else if (err.status === 403) setStatus('Spotify wouldn’t play this.', 'Playback needs Spotify Premium, and this Spotify account must be added to the app.');
    else if (err.status === 404) { audio.needWake = true; setStatus('Spotify is asleep.', 'Tap Wake Spotify, then come straight back.'); }
    else setStatus('Couldn’t start the song.', 'Tap Play again in a moment.');
  } finally { audio.busy = false; render(); }
}
async function togglePause() {
  if (!audio.deviceId) return;
  try {
    if (audio.paused) { await api('PUT', '/me/player/play?device_id=' + encodeURIComponent(audio.deviceId)); audio.paused = false; }
    else { await api('PUT', '/me/player/pause?device_id=' + encodeURIComponent(audio.deviceId)); audio.paused = true; }
  } catch { setStatus('Couldn’t reach Spotify.', 'Tap again in a moment.'); }
  render();
}
function stopMusic() {
  if (audio.deviceId && audio.playing && !audio.paused) api('PUT', '/me/player/pause?device_id=' + encodeURIComponent(audio.deviceId)).catch(() => {});
  audio.playing = false; audio.paused = false;
}
function setStatus(text, hint) { audio.status = text || ''; audio.hint = hint || ''; render(); }
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && audio.needWake) { audio.needWake = false; setTimeout(playCurrent, 600); }
});

// ---------------- the deck and the saved game ----------------
const deck = new Map();
let G = null;          // the saved game
let connected = false;
let setupNames = [];   // names typed on the setup screen
let ui = { pos: 0, view: null, endAsk: false, dropAsk: null };   // screen-only state

// The game is kept twice on the phone: in localStorage and in an IndexedDB database.
// On start the newer copy wins, so a cleared or failed store doesn't lose a game.
const idb = {
  db: null,
  open() {
    if (this.db) return this.db;
    this.db = new Promise((res) => {
      try {
        const r = indexedDB.open('sceneit', 1);
        r.onupgradeneeded = () => r.result.createObjectStore('kv');
        r.onsuccess = () => res(r.result);
        r.onerror = () => res(null);
      } catch { res(null); }
    });
    return this.db;
  },
  async run(mode, fn) {
    const db = await this.open(); if (!db) return null;
    return new Promise((res) => {
      try { const tx = db.transaction('kv', mode); const req = fn(tx.objectStore('kv')); tx.oncomplete = () => res(req && req.result); tx.onerror = () => res(null); }
      catch { res(null); }
    });
  },
  get(k) { return this.run('readonly', (st) => st.get(k)); },
  set(k, v) { return this.run('readwrite', (st) => st.put(v, k)); },
  del(k) { return this.run('readwrite', (st) => st.delete(k)); },
};
function save() {
  if (!G) return;
  G.savedAt = Date.now();
  const text = JSON.stringify(G);
  store.set(SAVE_KEY, text);
  idb.set(SAVE_KEY, text);
}
function clearSave() { store.del(SAVE_KEY); idb.del(SAVE_KEY); }
function parseGame(text) { try { const g = JSON.parse(text || 'null'); return g && g.v === 1 ? g : null; } catch { return null; } }
async function loadSaved() {
  const a = parseGame(store.get(SAVE_KEY)), b = parseGame(await idb.get(SAVE_KEY));
  if (a && b) return (b.savedAt || 0) > (a.savedAt || 0) ? b : a;
  return a || b;
}
function shuffle(a) { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; }
function playedSet() { try { return new Set(JSON.parse(store.get(PLAYED_KEY) || '[]')); } catch { return new Set(); } }
function markPlayed(no) { const s = playedSet(); s.add(no); if (s.size >= deck.size) s.clear(); store.set(PLAYED_KEY, JSON.stringify([...s])); }

function newGame(names) {
  const played = playedSet();
  const all = [...deck.keys()];
  const order = shuffle(all.filter((n) => !played.has(n))).concat(shuffle(all.filter((n) => played.has(n))));
  G = { v: 1, players: names.map((name) => ({ name, pts: 0, locked: [] })), turn: 0, round: 1, order, at: 0,
        pending: [], cur: null, phase: 'turn', started: false, result: null, guess: null, finalRound: false, over: false, songs: 0, best: null };
  for (const p of G.players) p.locked.push(draw());
  nextSong();
  ui.pos = 0;
  save();
}
function draw() {
  if (G.at >= G.order.length) return null;
  const no = G.order[G.at++];
  markPlayed(no);
  return no;
}
function nextSong() {
  G.cur = draw(); G.songs += 1; G.phase = 'turn'; G.started = false; G.result = null; G.guess = null; G.pos = null;
  if (G.cur == null) endGame();
}
const me = () => G.players[G.turn];
const year = (no) => deck.get(no).year;
function timeline(p, withPending) {
  const nos = p.locked.concat(withPending ? G.pending : []);
  return nos.slice().sort((a, b) => year(a) - year(b) || a - b);
}
function correctAt(list, pos, no) {
  const y = year(no), before = list[pos - 1], after = list[pos];
  return (before == null || year(before) <= y) && (after == null || y <= year(after));
}
function wrongMessage(list, pos, no) {
  const c = deck.get(no), before = list[pos - 1], after = list[pos];
  if (before != null && year(before) > c.year) { const b = deck.get(before); return `${c.movie} is ${c.year}, so it goes before ${b.movie} (${b.year}).`; }
  const a = deck.get(after); return `${c.movie} is ${c.year}, so it goes after ${a.movie} (${a.year}).`;
}
function lockIn() {
  const p = me();
  p.locked.push(...G.pending); G.pending = [];
  if (p.locked.length >= WIN_AT) G.finalRound = true;
}
function commitGuess() {
  if (G.guess) { me().pts += G.guess; if (G.guess === 2 && G.pending.length + 1 >= 2 && (!G.best || G.pending.length + 1 > (G.best.streak || 0))) G.best = { name: me().name, movie: deck.get(G.cur).movie, streak: G.pending.length + 1 }; }
}
function passTurn() {
  stopMusic();
  G.turn = (G.turn + 1) % G.players.length;
  if (G.turn === 0) { if (G.finalRound) { endGame(); return; } G.round += 1; }
  nextSong();
}
// ---------------- undo: one step back after a turn's result is scored ----------------
function remember(label) { const snap = { ...G }; delete snap.undo; G.undo = { label, snap: JSON.stringify(snap) }; }
function scoreWord() { return G.guess === 2 ? '+2 pts' : G.guess === 1 ? '+1 pt' : 'missed the movie'; }
function undoLast() {
  if (!G || !G.undo) return;
  stopMusic(); audio.status = ''; audio.needWake = false;
  G = JSON.parse(G.undo.snap); G.undo = null; ui.pos = G.pos == null ? 0 : G.pos; ui.view = null;
  save(); render(); window.scrollTo(0, 0);
}
function undoBar() {
  if (!G.undo) return '';
  return `<div class="undo" role="status"><span>${esc(G.undo.label)}</span><button id="undo">Undo</button></div>`;
}
function endGame() { stopMusic(); G.over = true; G.phase = 'over'; save(); }

// ---------------- text size (Smaller / Standard / Larger) ----------------
function sizeControl() {
  const cur = document.documentElement.dataset.size || 'standard';
  const opt = [['small', 'Smaller'], ['standard', 'Standard'], ['large', 'Larger']];
  return `<div class="sizes" role="group" aria-label="Text size"><span class="small">Text size</span>${opt.map(([v, l]) => `<button data-size="${v}" aria-pressed="${cur === v}">${l}</button>`).join('')}</div>`;
}
function wireSize() {
  app.querySelectorAll('[data-size]').forEach((b) => { b.onclick = () => {
    const v = b.dataset.size;
    if (v === 'standard') { delete document.documentElement.dataset.size; store.del('sceneit_size'); }
    else { document.documentElement.dataset.size = v; store.set('sceneit_size', v); }
    render();
  }; });
}

// ---------------- screens ----------------
const helpLink = '<a class="help" href="rules.html" aria-label="How to play">?</a>';
const homeBtn = '<button class="help" id="home" aria-label="Home: players and game">' +
  '<svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true"><path d="M3 11l9-7 9 7M5.5 9.5V20h13V9.5" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/></svg></button>';
const backBtn = (id, label) => `<button class="help" id="${id}" aria-label="${label}">` +
  '<svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true"><path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/></svg></button>';
const recordSvg = (spin) => `<svg class="record${spin ? ' spin' : ''}" viewBox="0 0 200 200" aria-hidden="true"><circle cx="100" cy="100" r="96" fill="#0B0A10"/><circle cx="100" cy="100" r="84" fill="none" stroke="#24222F" stroke-width="2"/><circle cx="100" cy="100" r="72" fill="none" stroke="#24222F" stroke-width="2"/><circle cx="100" cy="100" r="60" fill="none" stroke="#24222F" stroke-width="2"/><circle cx="100" cy="100" r="38" fill="#F0B44C"/><path d="M100 66 a34 34 0 0 1 30 18" fill="none" stroke="#16151F" stroke-width="4" stroke-linecap="round"/><circle cx="100" cy="100" r="5" fill="#0B0A10"/></svg>`;
const arrow = (d) => `<svg width="18" height="18" viewBox="0 0 24 24" aria-hidden="true"><path d="${d}" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
function chips() {
  return `<div class="chips">${G.players.map((p, i) => `<div class="chip${i === G.turn ? ' now' : ''}"><b>${esc(p.name)}</b><span>${p.pts}</span><i>${p.locked.length} locked</i></div>`).join('')}</div>`;
}
function statusBlock() {
  if (!audio.status) return '';
  return `<div class="box status" role="status"><p style="font-weight:600">${esc(audio.status)}</p>${audio.hint ? `<p class="small">${esc(audio.hint)}</p>` : ''}</div>`;
}
function answerCard(no) {
  const c = deck.get(no), [bg, acc, rule, soft] = CAT[c.cat] || CAT['Popular classic'];
  return `<div class="answer" style="background:${bg}">
    <p class="cat" style="color:${acc}">${esc(c.cat)}</p>
    <h2>${esc(c.movie)}</h2>
    <div style="display:flex;align-items:center;gap:0.625rem"><span class="yr" style="color:${acc}">${c.year}</span><span class="pts" style="color:${bg}">2 PTS</span></div>
    <div class="rule" style="border-color:${rule}">
      <p style="font-weight:700;font-size:0.9375rem">${esc(c.song)}</p>
      <p style="font-size:0.8125rem;color:${soft}">${esc(c.artist)}</p>
      ${c.others.length ? `<p style="margin-top:0.5rem;font-size:0.6875rem;font-weight:700;letter-spacing:.1em;color:${acc}">ALSO COUNTS · 1 PT</p><p style="font-size:0.8125rem">${c.others.map(esc).join(' · ')}</p>` : ''}
    </div></div>`;
}

function screenSetup() {
  const canStart = setupNames.length >= 1 && connected;
  return `<div class="top"><span class="brand" style="color:var(--amber)">Brooke's</span>${helpLink}</div>
  <div class="cols"><div class="col"><h1 class="bebas" style="font-size:3.75rem;line-height:1;text-align:center;margin-top:-0.375rem">Scene It</h1>
  ${connected ? '' : `<div class="box"><p style="font-weight:600">Connect Spotify first</p><p class="small">Once per phone. Needs Spotify Premium and the Spotify app.</p><button class="big" id="connect" style="margin-top:0.5rem">Connect Spotify</button></div>`}
  <div class="plist">
    <h2 style="font-size:1.0625rem">Who's playing?</h2>
    ${setupNames.map((n, i) => `<div class="pl"><b>${esc(n)}</b><button class="x" data-rm="${i}" aria-label="Remove ${esc(n)}">×</button></div>`).join('')}
    <form id="add" class="row" style="gap:0.5rem"><label for="name" class="small" hidden>Player name</label><input type="text" id="name" placeholder="Add a player" autocomplete="off" maxlength="16" enterkeyhint="done"><button class="ghost" style="flex:none;width:auto;padding:0 1.25rem;border-radius:0.875rem;min-height:3.25rem">Add</button></form>
  </div>
  </div><div class="col"><div class="box"><p style="font-size:0.8125rem;font-weight:600;color:var(--amber)">On your turn</p><p style="font-size:0.875rem">Name the movie, slide the song into your timeline, then keep going or lock in. A wrong spot loses that turn's cards.</p></div>
  ${sizeControl()}
  <div class="push"><button class="big" id="start" ${canStart ? '' : 'disabled'}>Start game</button>
  <p class="small" style="text-align:center">${deck.size} songs · ${connected ? 'Spotify connected' : 'Spotify not connected'} · first to ${WIN_AT} locked ends it · ${VERSION}</p></div></div></div>`;
}

function screenTurn() {
  const p = me(), atRisk = G.pending.length;
  const final = G.finalRound ? '<p class="small" style="color:var(--amber);text-align:center;font-weight:600">Final round</p>' : '';
  const main = !G.started
    ? `<button class="big" id="play">${atRisk ? 'Play the next song' : 'Play the song'}</button>`
    : `<div class="row"><button class="ghost" id="pause">${audio.paused ? 'Resume' : 'Pause'}</button><button class="ghost" id="replay">Replay</button></div><button class="big" id="place">Place it</button>`;
  return `<div class="top">${homeBtn}<span class="bebas" style="font-size:1.375rem;color:var(--amber);text-align:center">Round ${G.round} · Song ${G.songs}</span>${helpLink}</div>
  <div class="cols"><div class="col">${undoBar()}${chips()}${final}
  <div style="display:flex;flex-direction:column;align-items:center;gap:0.5rem">
    <p class="small" style="font-size:0.9375rem">${G.started ? 'Your turn' : 'Pass the phone to'}</p>
    <h1 style="font-family:Fraunces,serif;font-style:italic;font-weight:600;font-size:2.5rem;line-height:1.05">${esc(p.name)}</h1>
    ${atRisk ? `<p style="font-size:0.8125rem;font-weight:600;color:var(--amber)">On a streak: ${atRisk} card${atRisk > 1 ? 's' : ''} at risk</p>` : ''}
  </div>
  ${recordSvg(audio.playing && !audio.paused)}
  </div><div class="col">${statusBlock()}
  ${audio.needWake ? '<button class="big" id="wake">Wake Spotify</button>' : ''}
  <ol style="margin:0;padding:0 0 0 1.375rem;display:flex;flex-direction:column;gap:0.375rem;color:var(--cream)"><li>Say your movie guess out loud.</li><li>Slide the song into your timeline by the movie's year.</li></ol>
  <div class="push">${main}</div></div></div>`;
}

function screenPlace() {
  const list = timeline(me(), true);
  ui.pos = Math.max(0, Math.min(ui.pos, list.length));
  const rows = list.map((no) => { const c = deck.get(no), t = G.pending.includes(no);
    return `<div class="tcard${t ? ' turn' : ''}" data-card><span class="y">${c.year}</span><span class="m">${esc(c.movie)}</span><span class="t">${t ? 'THIS TURN' : 'LOCKED'}</span></div>`; });
  const myst = `<div class="mystery" id="myst" role="group" aria-label="This song"><svg width="18" height="24" viewBox="0 0 18 24" aria-hidden="true"><g fill="#16151F"><circle cx="5" cy="5" r="2"/><circle cx="13" cy="5" r="2"/><circle cx="5" cy="12" r="2"/><circle cx="13" cy="12" r="2"/><circle cx="5" cy="19" r="2"/><circle cx="13" cy="19" r="2"/></g></svg><div class="lbl"><b>This song</b><span>Drag, or use the arrows</span></div><button class="arrow" id="up" aria-label="Move earlier">${arrow('M6 15l6-6 6 6')}</button><button class="arrow" id="down" aria-label="Move later">${arrow('M6 9l6 6 6-6')}</button></div>`;
  rows.splice(ui.pos, 0, myst);
  const atRisk = G.pending.length;
  return `<div class="top">${backBtn('back', 'Back to the song')}<span class="brand" style="text-align:center">${esc(me().name)}'s timeline</span>${helpLink}</div>
  <div class="cols"><div class="col">${atRisk ? `<p style="font-size:0.8125rem;font-weight:600;color:var(--amber)">${atRisk} card${atRisk > 1 ? 's' : ''} at risk</p>` : ''}
  <h1 style="font-size:1.0625rem;font-weight:600;line-height:1.35">Slide the song to where its movie's year falls</h1>
  <div class="tl" id="tl"><p class="small">Oldest</p>${rows.join('')}<p class="small">Newest</p></div>
  </div><div class="col"><div class="push">${atRisk ? '<p class="small" style="text-align:center">Dashed cards are from this turn. A wrong spot loses all of them.</p>' : ''}<button class="big" id="lock">Lock in this spot</button></div></div></div>`;
}

function screenReveal() {
  const c = deck.get(G.cur), right = G.result === 'right', next = G.players[(G.turn + 1) % G.players.length].name;
  const seg = [[2, '2 pts'], ...(c.others.length ? [[1, '1 pt']] : []), [0, 'Missed']]
    .map(([v, l]) => `<button data-guess="${v}" aria-pressed="${G.guess === v}">${l}</button>`).join('');
  const chosen = G.guess != null;
  const n = G.pending.length + 1;
  let banner, actions, lost = '';
  if (right) {
    banner = `<div class="banner ok" role="status"><b>Right spot.</b><span>${n} card${n > 1 ? 's' : ''} this turn.</span></div>`;
    actions = `<p class="small" style="text-align:center">Push your luck, or bank ${n === 1 ? 'it' : `the ${n} cards`} now?</p>
      <button class="big" id="more" ${chosen ? '' : 'disabled'}>Keep going: next song</button>
      <button class="ghost" id="bank" ${chosen ? '' : 'disabled'}>Lock in ${n} card${n > 1 ? 's' : ''}, pass to ${esc(next)}</button>`;
  } else {
    banner = `<div class="banner bad" role="status"><b>Wrong spot</b><span>${esc(G.wrongMsg || '')}</span></div>`;
    if (G.pending.length) lost = `<div class="plist"><p style="font-size:0.875rem;font-weight:600">Lost from this turn</p>${G.pending.map((no) => `<div class="lost"><span class="bebas" style="font-size:1.375rem">${year(no)}</span><span>${esc(deck.get(no).movie)}</span></div>`).join('')}<p class="small">Points for naming movies stay.</p></div>`;
    actions = `<button class="big" id="pass" ${chosen ? '' : 'disabled'}>Pass to ${esc(next)}</button>`;
  }
  return `<div class="top">${homeBtn}<span class="brand" style="text-align:center">${esc(me().name)}'s turn</span>${helpLink}</div>
  <div class="cols"><div class="col">${banner}${answerCard(G.cur)}</div><div class="col">
  <div class="plist"><p style="font-size:0.875rem;font-weight:600">Did ${esc(me().name)} name the movie?</p><div class="seg">${seg}</div></div>
  ${lost}
  <div class="push">${chosen ? '' : '<p class="small" style="text-align:center">Score the guess to carry on.</p>'}${actions}</div></div></div>`;
}

function screenOver() {
  const ranked = G.players.map((p) => p).sort((a, b) => b.pts - a.pts || b.locked.length - a.locked.length);
  const w = ranked[0], trig = G.players.find((p) => p.locked.length >= WIN_AT);
  return `<div class="top">${homeBtn}<span class="brand" style="color:var(--amber);text-align:center">Brooke's Scene It</span>${helpLink}</div>
  <div class="cols"><div class="col">${undoBar()}<div style="display:flex;flex-direction:column;align-items:center;gap:0.25rem;text-align:center">
    <p class="small">${trig ? `${esc(trig.name)} locked in ${WIN_AT} cards. Round finished.` : 'Out of songs.'}</p>
    <p class="bebas" style="font-size:1.5rem;color:var(--amber);margin-top:0.625rem">Winner</p>
    <h1 style="font-family:Fraunces,serif;font-style:italic;font-weight:600;font-size:3.25rem;line-height:1.05">${esc(w.name)}</h1>
    <p class="bebas" style="font-size:2.5rem;line-height:1">${w.pts} pts</p>
  </div></div><div class="col">
  <div class="plist">${ranked.map((p, i) => `<div class="rank${i === 0 ? ' first' : ''}"><span class="bebas" style="font-size:1.5rem;color:var(--muted);width:1.125rem">${i + 1}</span><b>${esc(p.name)}</b><span class="small">${p.locked.length} locked</span><span class="n">${p.pts}</span></div>`).join('')}</div>
  ${G.best ? `<div class="box"><p style="font-size:0.8125rem;font-weight:600;color:var(--amber)">Best streak</p><p>${esc(G.best.name)}: ${G.best.streak} in a row, ending with ${esc(G.best.movie)}.</p></div>` : ''}
  <div class="push"><button class="big" id="again">Play again</button><button class="ghost" id="newplayers">New players</button></div></div></div>`;
}

function screenHome() {
  const live = !G.over;
  return `<div class="top">${backBtn('resumeTop', 'Back to the game')}<span class="brand" style="text-align:center">Players</span>${helpLink}</div>
  <div class="cols"><div class="col"><p class="small" style="text-align:center">${live ? `Round ${G.round} · Song ${G.songs} · ${esc(me().name)}'s turn` : 'Game over'}</p>
  <div class="plist">
    ${G.players.map((p, i) => `<div class="pl"><b>${esc(p.name)}</b><span class="small">${p.pts} pts · ${p.locked.length} locked</span>${live && i !== G.turn && G.players.length > 1
      ? `<button class="x" data-drop="${i}" aria-label="Remove ${esc(p.name)}">×</button>` : '<span style="width:2.75rem"></span>'}</div>`).join('')}
    ${ui.dropAsk != null ? `<div class="box"><p>Remove ${esc(G.players[ui.dropAsk].name)}? Their points and timeline go too.</p><div class="row" style="margin-top:0.5rem"><button class="ghost" id="dropNo">Keep</button><button class="ghost" id="dropYes" style="border-color:#5A3A42;color:#FFC2CC">Remove</button></div></div>` : ''}
    ${live ? `<form id="join" class="row" style="gap:0.5rem"><label for="joinName" hidden>New player's name</label><input type="text" id="joinName" placeholder="Add a player" autocomplete="off" maxlength="16" enterkeyhint="done"><button class="ghost" style="flex:none;width:auto;padding:0 1.25rem;border-radius:0.875rem;min-height:3.25rem">Add</button></form>
    <p class="small">New players join at the end of the turn order with one starting movie and 0 points.</p>` : ''}
  </div></div><div class="col">${sizeControl()}
  <div class="push">
    <button class="big" id="resume">${live ? 'Back to the game' : 'See the scores'}</button>
    <button class="ghost" id="newgame" style="${ui.endAsk ? 'border-color:#5A3A42;color:#FFC2CC' : ''}">${ui.endAsk ? 'Yes, end this game' : 'End game and start a new one'}</button>
    ${ui.endAsk ? '<p class="small" style="text-align:center">Tap again to end it. Scores will be lost.</p>' : ''}
  </div></div></div>`;
}

// ---------------- render and wiring ----------------
const $ = (id) => document.getElementById(id);
function on(id, fn) { const el = $(id); if (el) el.onclick = fn; }
function render() {
  if (G && ui.view === 'home') {
    app.innerHTML = screenHome(); wireSize();
    const back = () => { ui.view = null; ui.endAsk = false; ui.dropAsk = null; render(); window.scrollTo(0, 0); };
    on('resume', back); on('resumeTop', back);
    app.querySelectorAll('[data-drop]').forEach((b) => { b.onclick = () => { ui.dropAsk = +b.dataset.drop; render(); }; });
    on('dropNo', () => { ui.dropAsk = null; render(); });
    on('dropYes', () => { const i = ui.dropAsk; ui.dropAsk = null; if (i != null && i !== G.turn && G.players.length > 1) { G.players.splice(i, 1); if (i < G.turn) G.turn -= 1; G.undo = null; save(); } render(); });
    const join = $('join');
    if (join) join.onsubmit = (e) => { e.preventDefault(); const v = $('joinName').value.trim(); if (v && G.players.length < 8) { G.players.push({ name: v, pts: 0, locked: [draw()].filter((n) => n != null) }); G.undo = null; save(); } render(); };
    on('newgame', () => { if (!ui.endAsk) { ui.endAsk = true; render(); return; } stopMusic(); setupNames = G.players.map((p) => p.name); G = null; clearSave(); ui.view = null; ui.endAsk = false; render(); });
    return;
  }
  if (!G || G.phase === 'setup') {
    app.innerHTML = screenSetup(); wireSize();
    on('connect', startLogin);
    app.querySelectorAll('[data-rm]').forEach((b) => { b.onclick = () => { setupNames.splice(+b.dataset.rm, 1); render(); }; });
    $('add').onsubmit = (e) => { e.preventDefault(); const v = $('name').value.trim(); if (v && setupNames.length < 8) { setupNames.push(v); store.set('sceneit_names', JSON.stringify(setupNames)); } render(); $('name').focus(); };
    on('start', () => { newGame(setupNames); render(); });
    return;
  }
  if (G.phase === 'over') {
    app.innerHTML = screenOver(); wireHome(); on('undo', undoLast);
    on('again', () => { newGame(G.players.map((p) => p.name)); render(); });
    on('newplayers', () => { setupNames = G.players.map((p) => p.name); G = null; clearSave(); render(); });
    return;
  }
  if (G.phase === 'turn') {
    app.innerHTML = screenTurn(); wireHome(); on('undo', undoLast);
    on('play', () => { G.started = true; save(); playCurrent(); });
    on('pause', togglePause);
    on('replay', playCurrent);
    on('wake', () => { audio.needWake = true; location.href = 'spotify:'; });
    on('place', () => { G.undo = null; G.phase = 'place'; if (G.pos == null) G.pos = timeline(me(), true).length; ui.pos = G.pos; save(); render(); window.scrollTo(0, 0); });
    return;
  }
  if (G.phase === 'place') { app.innerHTML = screenPlace(); wirePlace(); return; }
  if (G.phase === 'reveal') {
    app.innerHTML = screenReveal(); wireHome();
    app.querySelectorAll('[data-guess]').forEach((b) => { b.onclick = () => { G.guess = +b.dataset.guess; save(); render(); }; });
    on('more', () => { remember(`${me().name}: ${scoreWord()}, kept going`); commitGuess(); G.pending.push(G.cur); nextSong(); G.started = true; save(); render(); playCurrent(); window.scrollTo(0, 0); });
    on('bank', () => { const n = G.pending.length + 1; remember(`${me().name}: ${scoreWord()}, locked in ${n} card${n > 1 ? 's' : ''}`); commitGuess(); G.pending.push(G.cur); lockIn(); passTurn(); save(); render(); window.scrollTo(0, 0); });
    on('pass', () => { remember(`${me().name}: ${scoreWord()}, wrong spot`); commitGuess(); G.pending = []; passTurn(); save(); render(); window.scrollTo(0, 0); });
  }
}

function wireHome() { on('home', () => { ui.view = 'home'; render(); window.scrollTo(0, 0); }); }
function wirePlace() {
  on('back', () => { G.phase = 'turn'; save(); render(); window.scrollTo(0, 0); });
  const tl = $('tl'), myst = $('myst');
  const cards = () => [...tl.querySelectorAll('[data-card]')];
  const move = (pos) => {
    const cs = cards(); pos = Math.max(0, Math.min(pos, cs.length));
    if (pos === ui.pos) return;
    ui.pos = pos; G.pos = pos; save();
    tl.insertBefore(myst, cs[pos] || tl.lastElementChild);
    $('up').disabled = pos === 0; $('down').disabled = pos === cs.length;
  };
  $('up').disabled = ui.pos === 0; $('down').disabled = ui.pos === cards().length;
  $('up').onclick = (e) => { e.stopPropagation(); move(ui.pos - 1); };
  $('down').onclick = (e) => { e.stopPropagation(); move(ui.pos + 1); };
  myst.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button')) return;
    e.preventDefault(); myst.classList.add('drag');
    const onMove = (ev) => {
      const cs = cards();
      let pos = 0;
      for (const c of cs) { const r = c.getBoundingClientRect(); if (ev.clientY > r.top + r.height / 2) pos++; }
      move(pos);
      const box = myst.getBoundingClientRect();
      if (box.bottom > innerHeight - 40) scrollBy(0, 12); else if (box.top < 40) scrollBy(0, -12);
    };
    // Listen on the window: moving the card in the list would drop a pointer capture on it.
    const onUp = () => { myst.classList.remove('drag'); removeEventListener('pointermove', onMove); removeEventListener('pointerup', onUp); removeEventListener('pointercancel', onUp); };
    addEventListener('pointermove', onMove); addEventListener('pointerup', onUp); addEventListener('pointercancel', onUp);
  });
  on('lock', () => {
    const list = timeline(me(), true);
    const right = correctAt(list, ui.pos, G.cur);
    G.result = right ? 'right' : 'wrong';
    G.wrongMsg = right ? '' : wrongMessage(list, ui.pos, G.cur);
    G.phase = 'reveal'; G.guess = null; save(); render(); window.scrollTo(0, 0);
  });
}

// ---------------- start ----------------
async function main() {
  const params = new URLSearchParams(location.search);
  if (params.has('code') || params.has('error')) {
    try { if (params.has('error')) throw new Error(params.get('error')); await finishLogin(params.get('code'), params.get('state')); }
    catch { audio.status = 'Spotify login didn’t finish. Tap Connect Spotify to try again.'; }
    history.replaceState(null, '', REDIRECT_URI);
  } else if (location.search) history.replaceState(null, '', REDIRECT_URI);
  try {
    const res = await fetch('deck.json', { cache: 'no-cache' });
    for (const c of await res.json()) deck.set(c.no, c);
  } catch { app.innerHTML = '<p>Couldn’t load the songs. Check the connection and reload.</p>'; return; }
  connected = !!(await accessToken());
  try { setupNames = JSON.parse(store.get('sceneit_names') || '[]'); } catch { setupNames = []; }
  G = await loadSaved();
  try { navigator.storage && navigator.storage.persist && navigator.storage.persist(); } catch {}
  if (G) save();
  if (G && G.phase === 'turn') G.started = false; // after a reload, start the song again with a tap
  if (G && G.pos != null) ui.pos = G.pos;
  render();
}
main();
}
