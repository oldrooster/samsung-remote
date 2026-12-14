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
  };
}

/** Is the app installed? (404 if not.) Used to pick the right ID when an app has several. */
async function appExists(ip, appId) {
  try {
    const res = await fetch(`http://${ip}:8001/api/v2/applications/${appId}`, { signal: AbortSignal.timeout(2000) });
    return res.ok;
  } catch {
    return false;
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

  entry = { ws: null, idleTimer: null, pending: null };
  pool.set(tv.id, entry);
  entry.pending = openSocket(tv, 5000)
    .then(({ ws, token }) => {
      if (token && token !== tv.token) onToken(token);
      entry.ws = ws;
      entry.pending = null;
      ws.on('close', () => pool.get(tv.id) === entry && pool.delete(tv.id));
      ws.on('error', () => {});
      ws.on('message', (raw) => entry.onMessage?.(raw));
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

/**
 * Launch an app. Apps can have different IDs on different TV years, so we try each until one is installed,
 * then launch it over the websocket (works on all years) and also over REST if the socket path fails.
 * Returns the ID that worked, so the caller can remember it for this TV.
 */
export async function launchApp(tv, onToken, appIds) {
  let chosen = appIds[0];
  if (appIds.length > 1) {
    for (const id of appIds) {
      if (await appExists(tv.ip, id)) {
        chosen = id;
        break;
      }
    }
  }
  try {
    await send(tv, onToken, {
      method: 'ms.channel.emit',
      params: { event: 'ed.apps.launch', to: 'host', data: { appId: chosen, action_type: 'DEEP_LINK' } },
    });
  } catch (err) {
    if (!(await restLaunch(tv.ip, chosen).catch(() => false))) throw err;
  }
  return chosen;
}

/** Installed apps as [{ appId, name }]. Works on 2016–2019 TVs; newer ones ignore the request (we time out → []). */
export async function listInstalledApps(tv, onToken) {
  const ws = await getSocket(tv, onToken);
  const entry = pool.get(tv.id);
  return new Promise((resolve) => {
    const timer = setTimeout(() => done([]), 4000);
    function done(list) {
      clearTimeout(timer);
      if (entry) entry.onMessage = null;
      resolve(list);
    }
    if (entry)
      entry.onMessage = (raw) => {
        try {
          const msg = JSON.parse(raw.toString());
          if (msg.event === 'ed.installedApp.get') done((msg.data?.data || []).map((a) => ({ appId: a.appId, name: a.name })));
        } catch {
          /* ignore */
        }
      };
    ws.send(JSON.stringify({ method: 'ms.channel.emit', params: { event: 'ed.installedApp.get', to: 'host' } }));
  });
}
