// Brooke's Scene It player.
// Scanning a card opens this page as ?c=042. The page tells the phone's Spotify app
// to play that card's song, and never fetches or shows the song's name.

// 1. Paste the Client ID of your Spotify developer app here.
const CLIENT_ID = '68a0c848fed9448a86954d03a3e7c95c';

// The redirect URI is this page's own address. Add exactly this address
// (for example https://yourname.github.io/scene-it/) to the app's Redirect URIs.
const REDIRECT_URI = location.origin + location.pathname;
const SCOPES = 'user-modify-playback-state user-read-playback-state user-read-private';
const API = 'https://api.spotify.com/v1';

const $ = (id) => document.getElementById(id);
const ui = {
  record: $('record'), cardNo: $('cardNo'), msg: $('msg'), hint: $('hint'),
  connect: $('connectBtn'), play: $('playBtn'), controls: $('controls'),
  pause: $('pauseBtn'), replay: $('replayBtn'),
};

// ---------- storage (wrapped: private windows can refuse it) ----------
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch {} },
  del(k) { try { localStorage.removeItem(k); } catch {} },
};

// ---------- small UI helpers ----------
function show(el, on) { el.hidden = !on; }
function say(text, hint) {
  ui.msg.textContent = text;
  ui.hint.textContent = hint || '';
  show(ui.hint, !!hint);
}
function spinning(on) { ui.record.classList.toggle('spin', on); }

// ---------- card number from the URL ----------
function cardFromUrl() {
  const raw = new URLSearchParams(location.search).get('c');
  if (!raw || !/^\d{1,3}$/.test(raw)) return null;
  return raw.padStart(3, '0');
}

function trackUri(value) {
  if (!value) return null;
  const m = String(value).match(/track[/:]([A-Za-z0-9]{22})/) || String(value).match(/^([A-Za-z0-9]{22})$/);
  return m ? 'spotify:track:' + m[1] : null;
}

// A card is either a Spotify track link, or {song, artist} / {song, q} to look up.
// The lookup result is never shown on screen.
async function resolveCard(card) {
  if (!card) return null;
  if (typeof card === 'string') return trackUri(card);
  if (card.track) return trackUri(card.track);
  const clean = (s) => String(s).replace(/"/g, '');
  const queries = card.q
    ? [card.q]
    : [`track:"${clean(card.song)}" artist:"${clean(card.artist)}"`, `${card.song} ${card.artist}`];
  for (const q of queries) {
    const data = await api('GET', '/search?type=track&limit=1&q=' + encodeURIComponent(q));
    const hit = data && data.tracks && data.tracks.items && data.tracks.items[0];
    if (hit) return hit.uri;
  }
  return null;
}

// ---------- PKCE login ----------
function randomString(len) {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  const bytes = crypto.getRandomValues(new Uint8Array(len));
  return Array.from(bytes, (b) => chars[b % chars.length]).join('');
}
async function sha256base64url(text) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return btoa(String.fromCharCode(...new Uint8Array(digest)))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function startLogin(card) {
  const verifier = randomString(64);
  const state = randomString(16);
  store.set('sceneit_verifier', verifier);
  store.set('sceneit_state', state);
  if (card) store.set('sceneit_pending_card', card);
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: CLIENT_ID,
    scope: SCOPES,
    redirect_uri: REDIRECT_URI,
    code_challenge_method: 'S256',
    code_challenge: await sha256base64url(verifier),
    state,
  });
  location.href = 'https://accounts.spotify.com/authorize?' + params;
}

function saveTokens(data) {
  store.set('sceneit_scopes', SCOPES);
  store.set('sceneit_access', data.access_token);
  if (data.refresh_token) store.set('sceneit_refresh', data.refresh_token);
  store.set('sceneit_expires', String(Date.now() + (data.expires_in - 60) * 1000));
}

async function tokenRequest(body) {
  const res = await fetch('https://accounts.spotify.com/api/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body),
  });
  if (!res.ok) throw new Error('token ' + res.status);
  saveTokens(await res.json());
}

async function finishLogin(code, state) {
  const verifier = store.get('sceneit_verifier');
  if (!verifier || state !== store.get('sceneit_state')) throw new Error('login state mismatch');
  await tokenRequest({
    grant_type: 'authorization_code', code, redirect_uri: REDIRECT_URI,
    client_id: CLIENT_ID, code_verifier: verifier,
  });
  store.del('sceneit_verifier');
  store.del('sceneit_state');
}

async function accessToken() {
  if (store.get('sceneit_scopes') !== SCOPES) return null;
  const token = store.get('sceneit_access');
  const expires = Number(store.get('sceneit_expires') || 0);
  if (token && Date.now() < expires) return token;
  const refresh = store.get('sceneit_refresh');
  if (!refresh) return null;
  try {
    await tokenRequest({ grant_type: 'refresh_token', refresh_token: refresh, client_id: CLIENT_ID });
    return store.get('sceneit_access');
  } catch {
    return null;
  }
}

// ---------- Spotify calls ----------
async function api(method, path, body, retried) {
  const token = await accessToken();
  if (!token) throw Object.assign(new Error('not logged in'), { status: 401 });
  const res = await fetch(API + path, {
    method,
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401 && !retried) {
    store.set('sceneit_expires', '0');
    return api(method, path, body, true);
  }
  if (!res.ok) {
    let reason = '';
    try { const e = (await res.json()).error || {}; reason = e.reason || e.message || ''; } catch {}
    throw Object.assign(new Error('api ' + res.status), { status: res.status, reason });
  }
  return res.status === 204 || res.status === 202 ? null : res.json().catch(() => null);
}

async function pickDevice() {
  const data = await api('GET', '/me/player/devices');
  const devices = (data && data.devices) || [];
  return devices.find((d) => d.is_active)
    || devices.find((d) => d.type === 'Smartphone')
    || devices[0]
    || null;
}

// ---------- game flow ----------
let currentUri = null;
let deviceId = null;
let paused = false;

async function playCard() {
  ui.play.disabled = true;
  say('Starting the music…');
  try {
    const device = await pickDevice();
    if (!device) {
      say('Spotify isn’t awake yet.', 'Open the Spotify app for a second, come back here, then tap again.');
      return;
    }
    deviceId = device.id;
    await api('PUT', '/me/player/play?device_id=' + encodeURIComponent(deviceId), { uris: [currentUri], position_ms: 0 });
    paused = false;
    ui.pause.textContent = 'Pause';
    spinning(true);
    show(ui.play, false);
    show(ui.controls, true);
    say('Name the movie. Then the year.', 'Flip the card to check. Scan the next card when you’re done.');
  } catch (err) {
    if (err.status === 401) { show(ui.connect, true); say('Spotify needs you to connect again.'); }
    else if (err.status === 403) say('Spotify wouldn’t play this.', 'Playback needs Spotify Premium, and this account must be added to the app.');
    else if (err.status === 404) say('Spotify isn’t awake yet.', 'Open the Spotify app for a second, come back here, then tap again.');
    else say('Something went wrong starting the song.', 'Tap to try again.');
  } finally {
    ui.play.disabled = false;
  }
}

async function togglePause() {
  try {
    if (paused) {
      await api('PUT', '/me/player/play?device_id=' + encodeURIComponent(deviceId));
      paused = false; ui.pause.textContent = 'Pause'; spinning(true);
    } else {
      await api('PUT', '/me/player/pause?device_id=' + encodeURIComponent(deviceId));
      paused = true; ui.pause.textContent = 'Resume'; spinning(false);
    }
  } catch {
    say('Couldn’t reach Spotify.', 'Tap again in a moment.');
  }
}

async function main() {
  const params = new URLSearchParams(location.search);
  let card = cardFromUrl();

  if (CLIENT_ID.startsWith('PASTE_')) {
    say('Almost ready.', 'Paste your Spotify Client ID into player.js.');
    return;
  }

  // Coming back from the Spotify login page.
  if (params.has('code') || params.has('error')) {
    card = store.get('sceneit_pending_card');
    store.del('sceneit_pending_card');
    try {
      if (params.has('error')) throw new Error(params.get('error'));
      await finishLogin(params.get('code'), params.get('state'));
    } catch {
      history.replaceState(null, '', REDIRECT_URI + (card ? '?c=' + card : ''));
      show(ui.connect, true);
      say('Spotify login didn’t finish.', 'Tap Connect Spotify to try again.');
      ui.connect.onclick = () => startLogin(card);
      return;
    }
    history.replaceState(null, '', REDIRECT_URI + (card ? '?c=' + card : ''));
  }

  ui.connect.onclick = () => startLogin(card);
  ui.play.onclick = playCard;
  ui.pause.onclick = togglePause;
  ui.replay.onclick = playCard;

  if (card) { ui.cardNo.textContent = 'No. ' + card; show(ui.cardNo, true); }

  if (!(await accessToken())) {
    show(ui.connect, true);
    say('Connect Spotify once on this phone.', 'After that, every scan just plays.');
    return;
  }

  if (!card) { say('Ready. Scan a card to play.'); return; }

  let cards = {};
  try {
    const res = await fetch('cards.json', { cache: 'no-cache' });
    cards = await res.json();
  } catch {}
  say('Finding the song…');
  try {
    currentUri = await resolveCard(cards[card]);
  } catch (err) {
    if (err.status === 401) { show(ui.connect, true); say('Spotify needs you to connect again.'); return; }
    if (err.status === 403) {
      say('Spotify refused this account.', 'Add this Spotify email under User Management in the app. The app owner also needs Premium. (403 ' + (err.reason || '') + ')');
      return;
    }
    say('Couldn’t reach Spotify.', 'Error ' + (err.status || err.message) + ' ' + (err.reason || '') + '. Scan again.');
    return;
  }
  if (!currentUri) { say('Spotify couldn’t find this card’s song.', 'Its entry in cards.json needs a track link.'); return; }

  // Phone browsers only allow playback to start from a tap.
  show(ui.play, true);
  say('Ready when you are.');
}

main();
