// The remote's server: a small JSON API the phone app calls, which passes commands on to the TVs.
// In development (`npm run dev`) it also runs Vite for the front end, so everything is on one port.
// In production it serves the built front end from dist/.

import express from 'express';
import http from 'node:http';
import crypto from 'node:crypto';
import path from 'node:path';
import { load, save, data, findTv } from './store.js';
import * as tvApi from './tv.js';
import { wake } from './wol.js';
import * as relay from './relay.js';
import { scan } from './scan.js';
import { KNOWN_APPS, DEFAULT_FAVOURITES, favouritesFor } from './apps.js';

const PORT = Number(process.env.PORT) || 3000;
const PROD = process.env.NODE_ENV === 'production';

load();
const app = express();
app.use(express.json());

// ---------- helpers ----------

/** What the phone sees of a TV (never the token). */
function publicTv(tv) {
  return {
    id: tv.id,
    name: tv.name,
    ip: tv.ip,
    mac: tv.mac,
    model: tv.model,
    networkType: tv.networkType || '',
    macConfirmed: Boolean(tv.macConfirmed),
    paired: tv.tokenAuth ? Boolean(tv.token) : Boolean(tv.pairedAt),
    favourites: favouritesFor(tv),
  };
}

function requireTv(req, res) {
  const tv = findTv(req.params.id);
  if (!tv) res.status(404).json({ error: 'No such TV' });
  return tv;
}

/** Saves a new token when the TV hands one out (it sometimes rotates them). */
const tokenSaver = (tv) => (token) => {
  tv.token = token;
  save();
};

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

// ---------- TVs ----------

app.get('/api/tvs', (req, res) => res.json(data().tvs.map(publicTv)));

app.post('/api/tvs', async (req, res) => {
  const ip = String(req.body.ip || '').trim();
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) throw new HttpError(400, 'Enter the TV\'s IP address, like 192.168.1.50');
  if (data().tvs.some((t) => t.ip === ip)) throw new HttpError(409, 'That TV is already added');
  const info = await tvApi.getInfo(ip, 3000);
  if (!info) throw new HttpError(404, `No Samsung TV answered at ${ip}. Is it switched on?`);
  const s = tvApi.summariseInfo(info);
  const tv = {
    id: crypto.randomUUID(),
    name: String(req.body.name || '').trim() || s.name,
    ip,
    mac: s.mac,
    model: s.model,
    tokenAuth: s.tokenAuth,
    networkType: s.networkType,
    token: null,
    favourites: [...DEFAULT_FAVOURITES],
  };
  data().tvs.push(tv);
  save();
  res.status(201).json(publicTv(tv));
});

app.patch('/api/tvs/:id', (req, res) => {
  const tv = requireTv(req, res);
  if (!tv) return;
  const { name, ip, mac, favourites } = req.body;
  if (typeof name === 'string' && name.trim()) tv.name = name.trim();
  if (typeof mac === 'string' && mac.trim() !== tv.mac) {
    tv.mac = mac.trim();
    tv.macConfirmed = true; // typed in by hand, so no need to keep asking
  }
  if (req.body.macConfirmed === true) tv.macConfirmed = true;
  if (typeof ip === 'string' && ip.trim() && ip.trim() !== tv.ip) {
    tv.ip = ip.trim();
    tvApi.dropConnection(tv.id);
  }
  if (Array.isArray(favourites)) {
    // Each favourite is a known app's key, or a custom { name, appIds, color }.
    tv.favourites = favourites
      .map((f) =>
        typeof f === 'string'
          ? KNOWN_APPS.some((a) => a.key === f) && f
          : f?.name && Array.isArray(f.appIds) && f.appIds.length
            ? { key: `custom-${f.appIds[0]}`, name: String(f.name), color: /^#[0-9a-f]{6}$/i.test(f.color) ? f.color : '#555555', appIds: f.appIds.map(String) }
            : null,
      )
      .filter(Boolean);
  }
  save();
  res.json(publicTv(tv));
});

app.delete('/api/tvs/:id', (req, res) => {
  const tv = requireTv(req, res);
  if (!tv) return;
  tvApi.dropConnection(tv.id);
  data().tvs = data().tvs.filter((t) => t !== tv);
  save();
  res.status(204).end();
});

/** Is it on? Cheap enough to poll every few seconds. */
app.get('/api/tvs/:id/status', async (req, res) => {
  const tv = requireTv(req, res);
  if (!tv) return;
  const info = await tvApi.getInfo(tv.ip);
  if (!info) return res.json({ online: false, powerState: 'off' });
  const s = tvApi.summariseInfo(info);
  if (s.networkType && s.networkType !== tv.networkType) {
    tv.networkType = s.networkType; // TVs added before we tracked this get it here
    save();
  }
  res.json({ online: true, powerState: s.powerState });
});

/**
 * Pairing: connect without a token so the TV shows its "Allow" prompt, and wait (up to 30 s) for
 * someone to press it. 2017+ TVs return a token we keep; 2016 TVs just remember the name.
 */
app.post('/api/tvs/:id/pair', async (req, res) => {
  const tv = requireTv(req, res);
  if (!tv) return;
  tvApi.dropConnection(tv.id);
  const info = await tvApi.getInfo(tv.ip, 3000);
  if (!info) throw new HttpError(502, 'The TV is off or unreachable. Turn it on and try again.');
  const s = tvApi.summariseInfo(info);
  tv.tokenAuth = s.tokenAuth;
  tv.networkType = s.networkType;
  if (!tv.mac && s.mac) tv.mac = s.mac;
  try {
    const { ws, token } = await tvApi.openSocket({ ...tv, token: null }, 30000);
    ws.terminate();
    if (tv.tokenAuth && !token) throw new HttpError(502, 'The TV accepted but sent no token. Try again.');
    tv.token = token;
    tv.pairedAt = new Date().toISOString();
    save();
    res.json(publicTv(tv));
  } catch (err) {
    throw err instanceof HttpError ? err : new HttpError(502, err.message);
  }
});

// ---------- Commands ----------

app.post('/api/tvs/:id/key', async (req, res) => {
  const tv = requireTv(req, res);
  if (!tv) return;
  const key = String(req.body.key || '');
  const cmd = ['Click', 'Press', 'Release'].includes(req.body.cmd) ? req.body.cmd : 'Click';
  if (!/^KEY_[A-Z0-9_]+$/.test(key)) throw new HttpError(400, 'Bad key');
  await command(tv, () => tvApi.sendKey(tv, tokenSaver(tv), key, cmd));
  res.json({ ok: true });
});

app.post('/api/tvs/:id/text', async (req, res) => {
  const tv = requireTv(req, res);
  if (!tv) return;
  const text = String(req.body.text || '');
  if (!text) throw new HttpError(400, 'Nothing to type');
  await command(tv, () => tvApi.sendText(tv, tokenSaver(tv), text));
  res.json({ ok: true });
});

/**
 * Launching apps, learning per TV and per app what works. Each app has a list of attempts to try in order:
 * every (app ID × method) pair. We remember which attempt we're on in tv.launches[appKey]:
 *   { ids: [ranked app IDs], attempt: index, confirmed: bool, lastTap: time }
 * - The phone gets its answer as soon as the launch is sent: no waiting on the TV.
 * - In the background: if the TV confirms, we stick with that attempt for good; if it refuses, we move
 *   to the next one and try it straight away; if it's silent (some TVs never answer), we keep it.
 * - Tapping the same app again within RETRY_MS (before it's been confirmed) means "that didn't work":
 *   we move on to the next attempt. So even a silent TV settles on whatever works, then stays fast.
 */
const RETRY_MS = 10000;
const METHOD_ORDER = tvApi.LAUNCH_METHODS.join(',');

app.post('/api/tvs/:id/launch', async (req, res) => {
  const tv = requireTv(req, res);
  if (!tv) return;
  const fav = favouritesFor(tv).find((a) => a.key === req.body.key) || KNOWN_APPS.find((a) => a.key === req.body.key);
  if (!fav) throw new HttpError(400, 'Unknown app');

  tv.launches ||= {};
  delete tv.appIdCache; // replaced by tv.launches
  let memo = tv.launches[fav.key];
  // Start over if the app's IDs or the method order changed since we learned it.
  if (!memo || !sameIds(memo.ids, fav.appIds) || memo.methods !== METHOD_ORDER) {
    memo = tv.launches[fav.key] = {
      ids: await tvApi.rankAppIds(tv.ip, fav.appIds),
      methods: METHOD_ORDER,
      attempt: 0,
      confirmed: false,
    };
  }
  const now = Date.now();
  if (!memo.confirmed && memo.lastTap && now - memo.lastTap < RETRY_MS) {
    memo.attempt = (memo.attempt + 1) % attemptCount(memo);
    console.log(`[${tv.name}] ${fav.name} tapped again quickly, so trying ${describe(memo)}`);
  }
  memo.lastTap = now;
  save();

  await command(tv, () => tryLaunch(tv, fav, memo, attemptCount(memo)));
  res.json({ ok: true });
});

const attemptCount = (memo) => memo.ids.length * tvApi.LAUNCH_METHODS.length;
const attemptOf = (memo) => ({
  appId: memo.ids[Math.floor(memo.attempt / tvApi.LAUNCH_METHODS.length)],
  method: tvApi.LAUNCH_METHODS[memo.attempt % tvApi.LAUNCH_METHODS.length],
});
const describe = (memo) => {
  const { appId, method } = attemptOf(memo);
  return `${appId} as ${method}`;
};
const sameIds = (ranked, ids) => ranked?.length === ids.length && ids.every((id) => ranked.includes(id));

/** Sends the current attempt; learns from the TV's answer in the background. `left` caps auto-fallbacks. */
async function tryLaunch(tv, fav, memo, left) {
  const { appId, method } = attemptOf(memo);
  const { outcome } = await tvApi.launchWith(tv, tokenSaver(tv), appId, method);
  outcome.then((result) => {
    console.log(`[${tv.name}] ${fav.name}: ${appId} as ${method}: ${result}`);
    if (result === 'ok' && !memo.confirmed) {
      memo.confirmed = true;
      save();
    } else if (result === 'refused' && left > 1) {
      memo.confirmed = false;
      memo.attempt = (memo.attempt + 1) % attemptCount(memo);
      save();
      tryLaunch(tv, fav, memo, left - 1).catch((err) => console.log(`[${tv.name}] ${fav.name}: ${err.message}`));
    }
  });
}

/**
 * Power is a toggle. If the TV is on, send KEY_POWER. If it's off, the websocket is gone, so the only
 * way in is Wake-on-LAN (best-effort from inside Docker, see wol.js).
 */
app.post('/api/tvs/:id/power', async (req, res) => {
  const tv = requireTv(req, res);
  if (!tv) return;
  const info = await tvApi.getInfo(tv.ip, 1200);
  const state = info ? tvApi.summariseInfo(info).powerState : 'off';
  if (state === 'on') {
    await command(tv, () => tvApi.sendKey(tv, tokenSaver(tv), 'KEY_POWER'));
    return res.json({ action: 'off' });
  }
  if (!tv.mac) throw new HttpError(400, 'The TV is off and its MAC address is unknown, so it can\'t be woken. Add it in Settings.');
  try {
    await wake(tv.mac, tv.ip, relayConfig());
  } catch (err) {
    throw new HttpError(502, err.message);
  }
  // Some TVs in standby still accept a key press, which wakes them faster than WoL.
  if (info) await tvApi.sendKey(tv, tokenSaver(tv), 'KEY_POWER').catch(() => {});
  res.json({ action: 'wake' });
});

/** Is this app ID on the TV? For checking an ID before adding it as a favourite. */
app.post('/api/tvs/:id/check-app', async (req, res) => {
  const tv = requireTv(req, res);
  if (!tv) return;
  const appId = String(req.body.appId || '').trim();
  if (!/^[\w.-]{3,64}$/.test(appId)) throw new HttpError(400, 'That doesn\'t look like an app ID (e.g. 3201907018807)');
  res.json({ status: await tvApi.appStatus(tv.ip, appId) });
});

/** Installed apps, for picking favourites (2016–2019 TVs only; newer ones return []). */
app.get('/api/tvs/:id/installed-apps', async (req, res) => {
  const tv = requireTv(req, res);
  if (!tv) return;
  res.json(await command(tv, () => tvApi.listInstalledApps(tv, tokenSaver(tv))));
});

/** Runs a TV command, turning connection failures into a 502 the phone can show. */
async function command(tv, fn) {
  if (tv.tokenAuth && !tv.token) throw new HttpError(409, `${tv.name} isn't paired yet. Pair it in Settings.`);
  try {
    return await fn();
  } catch (err) {
    tvApi.dropConnection(tv.id);
    throw new HttpError(502, err.message);
  }
}

// ---------- Scanning, settings, apps ----------

app.get('/api/apps', (req, res) => res.json(KNOWN_APPS));

/** Settings for the phone: never includes the relay's token. */
app.get('/api/settings', (req, res) => {
  const r = relayConfig();
  res.json({ subnet: data().settings.subnet, relay: r ? { host: r.host, url: r.url, fromEnv: !data().settings.relay } : null });
});

// ---------- Wake-on-LAN relay ----------

/** The relay set up in Settings, or else one given by WOL_RELAY_URL / WOL_RELAY_TOKEN. */
function relayConfig() {
  if (data().settings.relay) return data().settings.relay;
  const url = process.env.WOL_RELAY_URL;
  return url ? { host: new URL(url).hostname, url: url.replace(/\/$/, ''), token: process.env.WOL_RELAY_TOKEN || '' } : null;
}

app.get('/api/relay/status', async (req, res) => {
  const r = relayConfig();
  res.json(r ? await relay.check(r) : { ok: false, error: 'No relay set up' });
});

/** SSH into the machine and install the relay. The password is used for this request only. */
app.post('/api/relay/install', async (req, res) => {
  const host = String(req.body.host || '').trim();
  const username = String(req.body.username || '').trim();
  const password = String(req.body.password || '');
  if (!/^[\w.-]+$/.test(host)) throw new HttpError(400, 'Enter the IP address of the machine, like 10.0.2.5');
  if (!/^[a-z_][\w.-]*$/i.test(username)) throw new HttpError(400, 'Enter the SSH username');
  try {
    data().settings.relay = await relay.install({ host, username, password });
  } catch (err) {
    throw new HttpError(502, err.message);
  }
  save();
  res.json({ ok: true });
});

app.delete('/api/relay', (req, res) => {
  delete data().settings.relay;
  save();
  res.status(204).end();
});

app.post('/api/scan', async (req, res) => {
  const subnet = String(req.body.subnet || data().settings.subnet || '').trim();
  if (!subnet) throw new HttpError(400, 'Enter your home network, like 192.168.1.0/24');
  let found;
  try {
    found = await scan(subnet);
  } catch (err) {
    throw new HttpError(400, err.message);
  }
  data().settings.subnet = subnet;
  save();
  const known = new Set(data().tvs.map((t) => t.ip));
  res.json(found.map((f) => ({ ...f, added: known.has(f.ip) })));
});

app.get('/healthz', (req, res) => res.send('ok'));
app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

// ---------- Front end + startup ----------

const server = http.createServer(app);

if (PROD) {
  app.use(express.static(path.resolve('dist')));
} else {
  const { createServer } = await import('vite');
  const vite = await createServer({ server: { middlewareMode: true, hmr: { server } }, appType: 'spa' });
  app.use(vite.middlewares);
}

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (!err.status) console.error(err);
  res.status(err.status || 500).json({ error: err.message || 'Something went wrong' });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Samsung remote on http://localhost:${PORT} (${PROD ? 'production' : 'dev'})`);
});
