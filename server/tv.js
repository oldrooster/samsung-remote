// Talking to a Samsung Tizen TV (2016 and newer).
//
// Each TV has two doors:
//   - http://IP:8001/api/v2/        plain REST: device info, and launching apps on older models.
//   - ws(s)://IP:800x/api/v2/channels/samsung.remote.control
//                                   a websocket that takes remote key presses, text and app launches.
// 2017+ TVs ("TokenAuthSupport": "true") use wss on 8002 with a self-signed certificate and hand back a
// token the first time someone presses "Allow" on the TV. 2016 (K series) TVs use plain ws on 8001, no token.
//
// We keep one websocket open per TV while it's being used, and close it after a few idle minutes.

import WebSocket from 'ws';

const CLIENT_NAME = Buffer.from('Home Remote').toString('base64'); // shown on the TV's "Allow" prompt
const IDLE_CLOSE_MS = 5 * 60 * 1000;

// ---------- REST ----------

/** Device info from the TV, or null if it doesn't answer (off, wrong IP, not a Samsung). */
export async function getInfo(ip, timeoutMs = 1500) {
  try {
    const res = await fetch(`http://${ip}:8001/api/v2/`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return null;
    const json = await res.json();
    if (!json?.device) return null;
    return json;
  } catch {
    return null;
  }
}

/** The useful bits of getInfo(), flattened. */
export function summariseInfo(info) {
  const d = info.device;
  return {
    name: (d.name || info.name || 'Samsung TV').replace(/^\[TV\]\s*/, ''),
    model: d.modelName || d.model || '',
    mac: d.wifiMac || '',
    powerState: d.PowerState || 'on', // 2016–17 models don't report it; if they answer they're on
    tokenAuth: d.TokenAuthSupport === 'true',
    // 'wired' or 'wireless'. Matters for Wake-on-LAN: the API's MAC field is called wifiMac, and some models
    // really do put the Wi-Fi MAC there, which won't wake a TV on a cable. (Others report the cable MAC.)
    networkType: d.networkType || '',
  };
}

/** Is the app installed? (404 if not.) Used to pick the right ID when an app has several. */
async function appExists(ip, appId) {
  return (await appStatus(ip, appId)) === 'installed';
}

/** 'installed', 'missing' (the TV said 404), or 'unknown' (no clear answer: some TVs don't say). */
export async function appStatus(ip, appId) {
  try {
    const res = await fetch(`http://${ip}:8001/api/v2/applications/${encodeURIComponent(appId)}`, { signal: AbortSignal.timeout(2000) });
    if (res.ok) return 'installed';
    return res.status === 404 ? 'missing' : 'unknown';
  } catch {
    return 'unknown';
  }
}

async function restLaunch(ip, appId) {
  const res = await fetch(`http://${ip}:8001/api/v2/applications/${appId}`, {
    method: 'POST',
    signal: AbortSignal.timeout(3000),
  });
  return res.ok;
}

// ---------- Websocket ----------

function wsUrl(tv, token) {
  const base = tv.tokenAuth
    ? `wss://${tv.ip}:8002/api/v2/channels/samsung.remote.control`
    : `ws://${tv.ip}:8001/api/v2/channels/samsung.remote.control`;
  return `${base}?name=${CLIENT_NAME}${token ? `&token=${encodeURIComponent(token)}` : ''}`;
}

/**
 * Open a websocket and wait for the TV to accept it.
 * Resolves { ws, token } (token is new if the TV issued one). Rejects with a readable message.
 * If the TV doesn't know us yet, it shows the "Allow" prompt; timeoutMs needs to cover a human walking over.
 */
export function openSocket(tv, timeoutMs) {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl(tv, tv.token), { rejectUnauthorized: false, handshakeTimeout: 4000 });
    let settled = false;
    const finish = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) {
        ws.removeAllListeners();
        ws.on('error', () => {});
        ws.terminate();
        reject(err);
      } else resolve(value);
    };
    const timer = setTimeout(
      () => finish(new Error(tv.token ? 'The TV did not answer' : 'Timed out waiting for "Allow" on the TV')),
      timeoutMs,
    );

    ws.on('message', (raw) => {
      let msg;
      try {
        msg = JSON.parse(raw.toString());
      } catch {
        return;
      }
      if (msg.event === 'ms.channel.connect') finish(null, { ws, token: msg.data?.token || null });
      else if (msg.event === 'ms.channel.unauthorized') finish(new Error('The TV refused the connection (press Allow, or re-pair)'));
      else if (msg.event === 'ms.channel.timeOut') finish(new Error('Timed out waiting for "Allow" on the TV'));
    });
    ws.on('error', (e) => finish(new Error(e.code === 'ECONNREFUSED' || e.code === 'EHOSTUNREACH' ? 'TV is off or unreachable' : e.message)));
    ws.on('close', () => finish(new Error('The TV closed the connection')));
  });
}

// One open socket per TV id: { ws, idleTimer, pending: Promise|null }
const pool = new Map();

function closeSocket(id) {
  const entry = pool.get(id);
  if (!entry) return;
  pool.delete(id);
  clearTimeout(entry.idleTimer);
  entry.ws?.terminate();
}

/** Forget a TV's socket (after re-pairing, editing its IP, deleting it). */
export const dropConnection = closeSocket;

/**
 * Get a ready socket for this TV, opening one if needed.
 * onToken(token) is called when the TV hands out a new token, so the caller can save it.
 */
async function getSocket(tv, onToken) {
  let entry = pool.get(tv.id);
  if (entry?.ws && entry.ws.readyState === WebSocket.OPEN) {
    bumpIdle(tv.id, entry);
    return entry.ws;
  }
  if (entry?.pending) return entry.pending;

  entry = { ws: null, idleTimer: null, pending: null, listeners: new Set() };
  pool.set(tv.id, entry);
  entry.pending = openSocket(tv, 5000)
    .then(({ ws, token }) => {
      if (token && token !== tv.token) onToken(token);
      entry.ws = ws;
      entry.pending = null;
      ws.on('close', () => pool.get(tv.id) === entry && pool.delete(tv.id));
      ws.on('error', () => {});
      ws.on('message', (raw) => {
        let msg;
        try {
          msg = JSON.parse(raw.toString());
        } catch {
          return;
        }
        // Log anything the TV says about apps or errors: it's the only clue when a launch does nothing.
        if (/^ed\.|^ms\.error/.test(msg.event || '')) console.log(`[${tv.name}] TV says:`, JSON.stringify(msg).slice(0, 300));
        for (const listener of entry.listeners) listener(msg);
      });
      bumpIdle(tv.id, entry);
      return ws;
    })
    .catch((err) => {
      if (pool.get(tv.id) === entry) pool.delete(tv.id);
      throw err;
    });
  return entry.pending;
}

function bumpIdle(id, entry) {
  clearTimeout(entry.idleTimer);
  entry.idleTimer = setTimeout(() => closeSocket(id), IDLE_CLOSE_MS);
}

async function send(tv, onToken, payload) {
  const ws = await getSocket(tv, onToken);
  ws.send(JSON.stringify(payload));
}

/** Sends, then waits (up to timeoutMs) for a reply that matches(msg). Resolves the reply, or null on timeout. */
async function request(tv, onToken, payload, matches, timeoutMs) {
  const ws = await getSocket(tv, onToken);
  const entry = pool.get(tv.id);
  return new Promise((resolve) => {
    const listener = (msg) => matches(msg) && done(msg);
    const timer = setTimeout(() => done(null), timeoutMs);
    function done(msg) {
      clearTimeout(timer);
      entry?.listeners.delete(listener);
      resolve(msg);
    }
    entry?.listeners.add(listener);
    ws.send(JSON.stringify(payload));
  });
}

// ---------- Commands ----------

/** cmd: 'Click' (tap), 'Press' / 'Release' (hold). */
export function sendKey(tv, onToken, key, cmd = 'Click') {
  return send(tv, onToken, {
    method: 'ms.remote.control',
    params: { Cmd: cmd, DataOfCmd: key, Option: 'false', TypeOfRemote: 'SendRemoteKey' },
  });
}

/** Types into whatever on-screen keyboard is open on the TV (e.g. a search box). */
export async function sendText(tv, onToken, text) {
  await send(tv, onToken, {
    method: 'ms.remote.control',
    params: { Cmd: Buffer.from(text, 'utf8').toString('base64'), DataOfCmd: 'base64', TypeOfRemote: 'SendInputString' },
  });
  await send(tv, onToken, { method: 'ms.remote.control', params: { TypeOfRemote: 'SendInputEnd' } });
}

// Tried in this order. REST first: it's the only one that answers straight away with a yes or no.
export const LAUNCH_METHODS = ['REST', 'DEEP_LINK', 'NATIVE_LAUNCH'];

/**
 * Which of an app's IDs does this TV have? Asks the TV about each (2016–19 TVs answer; newer ones may
 * not, then all of them stay in play, best guess first). Returns the IDs in the order to try.
 */
export async function rankAppIds(ip, appIds) {
  if (appIds.length < 2) return appIds;
  for (const id of appIds) {
    if (await appExists(ip, id)) return [id, ...appIds.filter((x) => x !== id)];
  }
  return appIds;
}

/**
 * One launch attempt: app ID + method (REST, or DEEP_LINK / NATIVE_LAUNCH over the websocket). Returns as soon as the request is sent, with `outcome`: a promise of what the TV said:
 *   'ok'      the TV confirmed it
 *   'refused' the TV said no
 *   'silent'  no answer within a few seconds (some TVs never answer, even when the launch works)
 * Throws straight away only if the TV can't be reached at all.
 */
export async function launchWith(tv, onToken, appId, method) {
  if (method === 'REST') {
    // Not awaited, so a slow TV doesn't hold up the phone; a "no" moves on to the next method.
    return { outcome: restLaunch(tv.ip, appId).then((ok) => (ok ? 'ok' : 'refused'), () => 'refused') };
  }
  await getSocket(tv, onToken); // surfaces "TV is off" now, rather than in the background
  const outcome = request(
    tv,
    onToken,
    { method: 'ms.channel.emit', params: { event: 'ed.apps.launch', to: 'host', data: { appId, action_type: method } } },
    (m) => m.event === 'ed.apps.launch' || m.event === 'ms.error',
    3000,
  ).then((reply) => (!reply ? 'silent' : reply.event === 'ed.apps.launch' && Number(reply.data) === 200 ? 'ok' : 'refused'));
  return { outcome };
}

/** Installed apps as [{ appId, name }]. Works on 2016–2019 TVs; newer ones may ignore the request (→ []). */
export async function listInstalledApps(tv, onToken) {
  const reply = await request(
    tv,
    onToken,
    { method: 'ms.channel.emit', params: { event: 'ed.installedApp.get', to: 'host' } },
    (m) => m.event === 'ed.installedApp.get',
    4000,
  );
  return (reply?.data?.data || []).map((a) => ({ appId: a.appId, name: a.name }));
}
