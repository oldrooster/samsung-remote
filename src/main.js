// The phone app: pick a TV, then press buttons. Every press is a POST to our server, which passes it on.
// Plain DOM, no framework: the remote screen is built once and the sheets (picker, settings, typing)
// are rebuilt whenever they open or change.

import './style.css';

// ---------- Icons (24px, stroke) ----------

const svg = (body, size = 24) =>
  `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
const ICON = {
  power: svg('<path d="M12 3v9"/><path d="M6.3 6.3a8 8 0 1 0 11.4 0"/>'),
  gear: svg('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z"/>'),
  chevron: svg('<path d="m6 9 6 6 6-6"/>', 20),
  up: svg('<path d="m6 15 6-6 6 6"/>', 38),
  down: svg('<path d="m6 9 6 6 6-6"/>', 38),
  left: svg('<path d="m15 6-6 6 6 6"/>', 38),
  right: svg('<path d="m9 6 6 6-6 6"/>', 38),
  back: svg('<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>'),
  home: svg('<path d="m3 10 9-7 9 7v10a1 1 0 0 1-1 1h-5v-7H9v7H4a1 1 0 0 1-1-1z"/>'),
  play: svg('<path d="M7 4v16l13-8z"/>'),
  pause: svg('<path d="M8 5v14M16 5v14"/>'),
  volDown: svg('<path d="M11 5 6 9H2v6h4l5 4z"/><path d="M16 12h6"/>'),
  volUp: svg('<path d="M11 5 6 9H2v6h4l5 4z"/><path d="M16 12h6M19 9v6"/>'),
  mute: svg('<path d="M11 5 6 9H2v6h4l5 4z"/><path d="m22 9-6 6M16 9l6 6"/>'),
  keyboard: svg('<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M6 9h.01M10 9h.01M14 9h.01M18 9h.01M6 13h.01M18 13h.01M8 16h8"/>'),
  tv: svg('<rect x="2" y="4" width="20" height="13" rx="2"/><path d="M8 21h8"/>', 40),
  close: svg('<path d="M18 6 6 18M6 6l12 12"/>'),
  share: svg('<path d="M12 3v12M8 7l4-4 4 4"/><path d="M6 11H5a1 1 0 0 0-1 1v8a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-8a1 1 0 0 0-1-1h-1"/>', 18),
  addBox: svg('<rect x="4" y="4" width="16" height="16" rx="3"/><path d="M12 8v8M8 12h8"/>', 18),
};

// ---------- State ----------

const LAST_TV = 'remote.lastTv';
const state = {
  tvs: [],
  apps: [], // known streaming apps, for the favourites picker
  settings: { subnet: '' },
  currentId: localStorage.getItem(LAST_TV),
  status: {}, // id → { online, powerState }
};
const current = () => state.tvs.find((t) => t.id === state.currentId) || null;

// ---------- Helpers ----------

async function api(path, options = {}) {
  const res = await fetch(path, {
    method: options.body ? 'POST' : 'GET',
    ...options,
    headers: options.body ? { 'Content-Type': 'application/json' } : undefined,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  if (res.status === 204) return null;
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(json.error || `Request failed (${res.status})`);
  return json;
}

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const buzz = () => navigator.vibrate?.(12);
const $ = (sel, root = document) => root.querySelector(sel);

let toastTimer;
function toast(message, kind = 'error') {
  document.querySelector('.toast')?.remove();
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = message;
  document.body.append(el);
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.remove(), 3500);
}

function selectTv(id) {
  state.currentId = id;
  if (id) localStorage.setItem(LAST_TV, id);
  else localStorage.removeItem(LAST_TV);
  renderRemote();
  refreshStatus();
}

// ---------- Sending commands ----------

// Presses go out one at a time so a burst of arrows arrives at the TV in the right order.
let queue = Promise.resolve();
let lastErrorAt = 0;
function sendCommand(path, body) {
  const tv = current();
  if (!tv) return;
  queue = queue
    .then(() => api(`/api/tvs/${tv.id}/${path}`, { body }))
    .then(
      () => true,
      (err) => {
        // During a held button, one failure would otherwise toast twenty times.
        if (Date.now() - lastErrorAt > 2000) toast(err.message);
        lastErrorAt = Date.now();
        return false;
      },
    );
  return queue;
}
const sendKey = (key) => sendCommand('key', { key });

// ---------- The remote screen ----------

const app = $('#app');

function renderRemote() {
  const tv = current();
  if (!state.tvs.length) {
    app.innerHTML = `
      <div class="empty">
        ${ICON.tv}
        <div>No TVs yet.<br>Add one to get started.</div>
        <button class="btn primary" data-open="settings">Add a TV</button>
      </div>`;
    return;
  }
  if (!tv) return selectTv(state.tvs[0].id);

  const st = state.status[tv.id];
  const dot = st ? (st.online ? (st.powerState === 'on' ? 'on' : 'standby') : '') : '';
  app.innerHTML = `
    <div class="top">
      <button class="tv-picker" data-open="picker">
        <span class="dot ${dot}"></span><span class="name">${esc(tv.name)}</span><span class="chev">${ICON.chevron}</span>
      </button>
      <button class="icon-btn" data-open="settings" aria-label="Settings">${ICON.gear}</button>
    </div>
    ${tv.paired ? '' : `<div class="note warn">This TV isn't paired yet. <a href="#" data-open="settings" style="color:inherit">Pair it in Settings</a>.</div>`}

    <div class="row">
      <button class="key power" data-power aria-label="Power">${ICON.power}</button>
      <button class="key" data-key="KEY_MUTE" aria-label="Mute">${ICON.mute}</button>
      <button class="key" data-open="type" aria-label="Type text">${ICON.keyboard}</button>
    </div>

    ${appButtons(tv.favourites)}

    <div class="dpad">
      <button class="arrow up" data-key="KEY_UP" data-repeat aria-label="Up">${ICON.up}</button>
      <button class="arrow lt" data-key="KEY_LEFT" data-repeat aria-label="Left">${ICON.left}</button>
      <button class="ok" data-key="KEY_ENTER">OK</button>
      <button class="arrow rt" data-key="KEY_RIGHT" data-repeat aria-label="Right">${ICON.right}</button>
      <button class="arrow dn" data-key="KEY_DOWN" data-repeat aria-label="Down">${ICON.down}</button>
    </div>

    <div class="row">
      <button class="key" data-key="KEY_RETURN"><span class="stack">${ICON.back}<span class="label">Back</span></span></button>
      <button class="key" data-key="KEY_HOME"><span class="stack">${ICON.home}<span class="label">Home</span></span></button>
      <div class="row" style="grid-template-columns:1fr 1fr;gap:6px">
        <button class="key" data-key="KEY_PLAY" aria-label="Play">${ICON.play}</button>
        <button class="key" data-key="KEY_PAUSE" aria-label="Pause">${ICON.pause}</button>
      </div>
    </div>

    <div class="row" style="grid-template-columns:1fr 1fr">
      <button class="key" data-key="KEY_VOLDOWN" data-repeat aria-label="Volume down">${ICON.volDown}</button>
      <button class="key" data-key="KEY_VOLUP" data-repeat aria-label="Volume up">${ICON.volUp}</button>
    </div>`;
}

// Favourite apps: one button each for one or two apps; from three, a "Launch app" drop-down keeps it tidy.
const appTile = (a) => `<button class="fav" data-app="${esc(a.key)}" style="${tileStyle(a.color)}">${esc(a.name)}</button>`;

/** Background plus black or white text, whichever reads better on it. */
function tileStyle(color) {
  const hex = /^#[0-9a-f]{6}$/i.test(color) ? color : '#555555';
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const light = 0.299 * r + 0.587 * g + 0.114 * b > 170;
  return `background:${hex};color:${light ? '#111' : '#fff'}`;
}

// Quick colour picks for apps added by ID (the last swatch opens the phone's own colour picker).
const SWATCHES = ['#00a3ad', '#e6007e', '#7b3fe4', '#1e88e5', '#2e7d32', '#f2b705', '#ff6a13', '#555555'];
function appButtons(apps) {
  if (!apps.length) return '';
  if (apps.length < 3) return `<div class="favs">${apps.map(appTile).join('')}</div>`;
  return `
    <div class="app-launcher">
      <button class="launcher" data-appmenu aria-expanded="false">Launch app <span class="chev">${ICON.chevron}</span></button>
      <div class="app-menu" hidden>${apps.map(appTile).join('')}</div>
    </div>`;
}

function setAppMenu(open) {
  const menu = $('.app-menu');
  if (!menu) return;
  menu.hidden = !open;
  $('[data-appmenu]').setAttribute('aria-expanded', String(open));
}

// Tapping the button toggles the list; tapping anywhere outside it closes it.
document.addEventListener('pointerdown', (e) => {
  if (e.target.closest('[data-appmenu]')) return setAppMenu($('.app-menu').hidden);
  if (!e.target.closest('.app-menu')) setAppMenu(false);
});

// Presses: react on pointerdown (feels instant), and repeat arrows/volume while held.
let repeatTimer = null;
let pressedEl = null;
function stopRepeat() {
  clearTimeout(repeatTimer);
  clearInterval(repeatTimer);
  repeatTimer = null;
  pressedEl?.classList.remove('down');
  pressedEl = null;
}

app.addEventListener('pointerdown', (e) => {
  const el = e.target.closest('[data-key], [data-app], [data-power]');
  if (!el) return;
  e.preventDefault();
  stopRepeat();
  pressedEl = el;
  el.classList.add('down');
  buzz();

  if (el.dataset.app) {
    sendCommand('launch', { key: el.dataset.app });
    setTimeout(() => setAppMenu(false), 150); // let the press show, then fold the list away
  } else if (el.hasAttribute('data-power')) {
    const tv = current();
    api(`/api/tvs/${tv.id}/power`, { body: {} })
      .then((r) => {
        if (r.action === 'wake') toast('Waking the TV… (give it a few seconds)', 'info');
        setTimeout(refreshStatus, 4000);
      })
      .catch((err) => toast(err.message));
  } else {
    const key = el.dataset.key;
    sendKey(key);
    if (el.hasAttribute('data-repeat')) {
      repeatTimer = setTimeout(() => {
        repeatTimer = setInterval(() => sendKey(key), 140);
      }, 400);
    }
  }
});
['pointerup', 'pointercancel', 'pointerleave'].forEach((type) => app.addEventListener(type, stopRepeat));
window.addEventListener('blur', stopRepeat);
app.addEventListener('contextmenu', (e) => e.preventDefault()); // long-press menu on Android

// Anything with data-open opens a sheet, wherever it is.
document.addEventListener('click', (e) => {
  const el = e.target.closest('[data-open]');
  if (!el) return;
  e.preventDefault();
  ({ picker: openPicker, settings: openSettings, type: openTyping })[el.dataset.open]();
});

// ---------- Sheets ----------

function openSheet(build) {
  closeSheet();
  const backdrop = document.createElement('div');
  backdrop.className = 'sheet-backdrop';
  backdrop.innerHTML = '<div class="sheet"></div>';
  backdrop.addEventListener('click', (e) => e.target === backdrop && closeSheet());
  document.body.append(backdrop);
  const sheet = $('.sheet', backdrop);
  build(sheet);
  return sheet;
}
function closeSheet() {
  document.querySelector('.sheet-backdrop')?.remove();
}
const sheetTitle = (text) =>
  `<h2>${esc(text)}<button class="icon-btn" data-close aria-label="Close" style="width:38px;height:38px">${ICON.close}</button></h2>`;
document.addEventListener('click', (e) => e.target.closest('[data-close]') && closeSheet());

// --- Picker ---

function openPicker() {
  openSheet((sheet) => {
    sheet.innerHTML =
      sheetTitle('Choose a TV') +
      state.tvs
        .map((tv) => {
          const st = state.status[tv.id];
          const dot = st?.online ? (st.powerState === 'on' ? 'on' : 'standby') : '';
          return `<button class="list-item ${tv.id === state.currentId ? 'current' : ''}" data-pick="${tv.id}">
            <span class="dot ${dot}"></span>
            <span class="grow"><div>${esc(tv.name)}</div><div class="sub">${esc(tv.model || tv.ip)}</div></span>
          </button>`;
        })
        .join('');
    sheet.addEventListener('click', (e) => {
      const el = e.target.closest('[data-pick]');
      if (!el) return;
      buzz();
      selectTv(el.dataset.pick);
      closeSheet();
    });
  });
  refreshAllStatus();
}

// --- Typing ---

function openTyping() {
  const sheet = openSheet((sheet) => {
    sheet.innerHTML = `
      ${sheetTitle('Type on the TV')}
      <p class="note">Open a search box on the TV first, then type here.</p>
      <form class="inline">
        <input type="text" name="text" autocomplete="off" autocapitalize="off" placeholder="Search for…" />
        <button class="btn primary">Send</button>
      </form>`;
    $('form', sheet).addEventListener('submit', async (e) => {
      e.preventDefault();
      const input = $('input', sheet);
      if (!input.value) return;
      if (!(await sendCommand('text', { text: input.value }))) return;
      input.value = '';
      toast('Sent', 'info');
    });
  });
  $('input', sheet).focus();
}

// --- Settings ---

const pairing = new Set(); // TV ids waiting for "Allow"
let scanResults = null;
let scanning = false;
const installedApps = {}; // tv id → [{ appId, name }] once loaded
const addAppOpen = new Set(); // TV ids with the "Add an app by ID" form open

// --- Installing as a home-screen app ---
// Android/Chrome/Edge offer a real install prompt (beforeinstallprompt). iPhone and iPad don't let a page
// install itself: it has to go through the Share menu, so for those we show the steps instead.
let installPrompt = null;
let showIosSteps = false;
window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  installPrompt = e;
  renderSettings();
});
window.addEventListener('appinstalled', () => {
  installPrompt = null;
  renderSettings();
});
const isInstalled = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
// iPadOS pretends to be a Mac, so also count a "Mac" with a touch screen.
const isIos = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
const isIpad = () => !/iPhone|iPod/.test(navigator.userAgent);

function installSection() {
  if (isInstalled()) return '';
  if (installPrompt) {
    return `<h3>App</h3><button class="btn primary" data-act="install">Add to Home Screen</button>`;
  }
  if (!isIos()) return '';
  return `
    <h3>App</h3>
    ${
      showIosSteps
        ? `<ol class="steps">
            <li>In Safari, tap the Share button ${ICON.share} ${isIpad() ? 'at the top right' : 'at the bottom'} (on newer iOS it may be under <b>•••</b>).</li>
            <li>Scroll down and tap <b>Add to Home Screen</b> ${ICON.addBox}.</li>
            <li>Tap <b>Add</b>. The remote opens full-screen from its own icon.</li>
          </ol>`
        : `<button class="btn primary" data-act="install">Add to Home Screen</button>`
    }`;
}

function openSettings() {
  openSheet(renderSettings);
  refreshRelayStatus();
}

// --- Wake relay: a helper on the TVs' network that sends Wake-on-LAN for us ---

let relayStatus = null; // { ok, error } from the server
let relayBusy = false;
let relayError = '';

async function refreshRelayStatus() {
  if (!state.settings.relay) return;
  relayStatus = await api('/api/relay/status').catch((err) => ({ ok: false, error: err.message }));
  renderSettings();
}

// Folded away by default: most people only need it when the server and TVs are on different networks.
let relayOpen = false;

function relaySection() {
  const r = state.settings.relay;
  const summary = r
    ? `<span class="dot ${relayStatus?.ok ? 'on' : ''}"></span>
       <span class="grow"><div>Configure Wake-on-LAN</div>
         <div class="sub">Relay on ${esc(r.host)}: ${relayStatus ? (relayStatus.ok ? 'working' : 'not working') : 'checking…'}</div></span>`
    : `<span class="grow"><div>Configure Wake-on-LAN <span class="badge">Optional</span></div>
         <div class="sub">Only needed if the TVs won't turn on</div></span>`;
  return `
    <h3>Turning TVs on</h3>
    <button class="list-item toggle ${relayOpen ? 'open' : ''}" data-act="relay-toggle" aria-expanded="${relayOpen}">
      ${summary}<span class="chev">${ICON.chevron}</span>
    </button>
    ${relayOpen ? relayBody(r) : ''}`;
}

function relayBody(r) {
  return `
    <div class="fold">
      <p class="note">The power button wakes TVs with Wake-on-LAN, which only reaches TVs on the
        <b>same network</b> as this server. If your TVs are on a different network or subnet, add a helper on
        the TVs' network, like a Raspberry Pi: enter its SSH login and the remote installs the helper there.
        The password is used once and not kept.</p>
      ${
        r && relayStatus && !relayStatus.ok
          ? `<p class="note warn">${esc(relayStatus.error)}</p>`
          : ''
      }
      ${
        relayBusy
          ? '<div class="inline"><span class="spinner"></span><span class="note" style="margin:0">Installing… (this takes a few seconds)</span></div>'
          : `<form class="relay-form" data-form="relay">
              <input type="text" name="host" inputmode="decimal" placeholder="Helper's IP, e.g. 10.0.2.5" value="${esc(r?.host || '')}" />
              <div class="inline">
                <input type="text" name="username" autocapitalize="off" autocomplete="off" placeholder="Username" />
                <input type="password" name="password" autocomplete="off" placeholder="Password" />
              </div>
              <div class="inline">
                <button class="btn ${r ? '' : 'primary'}">${r ? 'Reinstall' : 'Install helper'}</button>
                ${r && !r.fromEnv ? '<button type="button" class="btn danger" data-act="relay-forget">Forget helper</button>' : ''}
              </div>
            </form>`
      }
      ${relayError ? `<p class="note warn">${esc(relayError)}</p>` : ''}
    </div>`;
}

function renderSettings(sheet = $('.sheet[data-kind="settings"]')) {
  if (!sheet) return;
  sheet.dataset.kind = 'settings';
  sheet.innerHTML = `
    ${sheetTitle('Settings')}
    ${state.tvs.length ? '<h3>Your TVs</h3>' : ''}
    ${state.tvs.map(tvCard).join('')}

    <h3>Add a TV</h3>
    <p class="note">Turn the TV on first. Scan your home network, or type the TV's IP address
      (on the TV: Settings → General → Network → Network Status → IP Settings).</p>
    <form class="inline" data-form="scan">
      ${subnetFields()}
      <button class="btn primary" ${scanning ? 'disabled' : ''}>${scanning ? 'Scanning…' : 'Scan'}</button>
    </form>
    ${scanResults ? scanList() : ''}
    <form class="inline" data-form="manual" style="margin-top:10px">
      <input type="text" name="ip" inputmode="decimal" placeholder="TV IP, e.g. 192.168.1.50" />
      <button class="btn">Add</button>
    </form>
    ${relaySection()}
    ${installSection()}`;

  if (!sheet.dataset.wired) {
    sheet.dataset.wired = '1';
    sheet.addEventListener('submit', onSettingsSubmit);
    sheet.addEventListener('click', onSettingsClick);
    sheet.addEventListener('change', onSettingsChange);
    sheet.addEventListener('input', (e) => {
      if (e.target.type === 'color') pickColour(e.target.closest('form'), e.target.value, e.target.closest('.swatch'));
    });
  }
}

function tvCard(tv) {
  const favKeys = new Set(tv.favourites.map((f) => f.key));
  const extra = (installedApps[tv.id] || []).filter((a) => !state.apps.some((k) => k.appIds.includes(a.appId)));
  return `
    <div class="card" data-tv="${tv.id}">
      <div class="card-head">
        <input type="text" name="name" value="${esc(tv.name)}" aria-label="TV name" />
        <button class="btn danger" data-act="remove">Remove</button>
      </div>
      <div class="sub">${esc(tv.model)} · ${esc(tv.ip)}</div>
      <div class="inline">
        ${
          pairing.has(tv.id)
            ? '<span class="spinner"></span><span class="note warn" style="margin:0">Press <b>Allow</b> on the TV now…</span>'
            : tv.paired
              ? `<span class="note" style="margin:0;flex:1">✓ Paired</span><button class="btn" data-act="pair">Re-pair</button>`
              : `<span class="note warn" style="margin:0;flex:1">Not paired</span><button class="btn primary" data-act="pair">Pair</button>`
        }
      </div>
      <label class="sub">MAC address (for turning it on)</label>
      <input type="text" name="mac" value="${esc(tv.mac)}" placeholder="aa:bb:cc:dd:ee:ff" />
      ${
        tv.networkType === 'wired' && !tv.macConfirmed
          ? `<div class="inline" style="align-items:flex-start">
              <p class="note" style="margin:0;flex:1">This TV is on a cable. Some models report their Wi-Fi MAC here,
                which won't wake them: check it matches the TV in your router's device list.</p>
              <button class="btn" data-act="mac-ok">It's correct</button>
            </div>`
          : ''
      }
      <label class="sub">Favourite apps</label>
      <div class="chips">
        ${state.apps.map((a) => `<button class="chip ${favKeys.has(a.key) ? 'on' : ''}" data-fav="${a.key}">${esc(a.name)}</button>`).join('')}
        ${tv.favourites
          .filter((f) => f.key.startsWith('custom-'))
          .map((f) => `<button class="chip on" data-fav="${esc(f.key)}">${esc(f.name)}</button>`)
          .join('')}
        ${extra
          .filter((a) => !favKeys.has(`custom-${a.appId}`))
          .map((a) => `<button class="chip" data-custom="${esc(a.appId)}" data-name="${esc(a.name)}">${esc(a.name)}</button>`)
          .join('')}
      </div>
      <div class="inline">
        ${installedApps[tv.id] ? '' : '<button class="btn" data-act="apps">Apps on this TV…</button>'}
        <button class="btn" data-act="addapp-toggle">${addAppOpen.has(tv.id) ? 'Cancel' : 'Add an app by ID'}</button>
      </div>
      ${
        addAppOpen.has(tv.id)
          ? `<form class="relay-form" data-form="addapp" style="margin-top:0">
              <div class="inline">
                <input type="text" name="appName" placeholder="App name" autocomplete="off" />
                <input type="text" name="appId" placeholder="ID" autocomplete="off" autocapitalize="off" spellcheck="false" />
              </div>
              <p class="note" style="margin:0">IDs look like <code>3201907018807</code>. Search the web for
                "<i>app name</i> Samsung Tizen app ID", or read them off the TV (see the README).</p>
              <label class="sub">Button colour</label>
              <div class="swatches">
                ${SWATCHES.map((c, i) => `<button type="button" class="swatch ${i ? '' : 'on'}" data-swatch="${c}" style="background:${c}" aria-label="Colour ${c}"></button>`).join('')}
                <label class="swatch custom" aria-label="Pick any colour"><input type="color" value="${SWATCHES[0]}" /></label>
              </div>
              <input type="hidden" name="color" value="${SWATCHES[0]}" />
              <button class="fav preview" style="${tileStyle(SWATCHES[0])}">Check and add</button>
            </form>`
          : ''
      }
    </div>`;
}

// Address and mask are separate boxes: phone number pads have a "." but no "/".
function subnetFields() {
  const [addr = '', mask = '24'] = (state.settings.subnet || '').split('/');
  return `
    <input type="text" name="addr" inputmode="decimal" placeholder="192.168.1.0" value="${esc(addr)}" aria-label="Network address" />
    <span class="slash">/</span>
    <input type="text" name="mask" inputmode="numeric" maxlength="2" value="${esc(mask)}" aria-label="Mask bits" class="mask" />`;
}

function scanList() {
  if (!scanResults.length) return '<p class="note">No TVs found. Are they switched on, and is that the right network?</p>';
  return scanResults
    .map(
      (r) => `<div class="list-item">
        <span class="grow"><div>${esc(r.name)}</div><div class="sub">${esc(r.model)} · ${esc(r.ip)}</div></span>
        ${r.added ? '<span class="sub">Added</span>' : `<button class="btn primary" data-add="${esc(r.ip)}">Add</button>`}
      </div>`,
    )
    .join('');
}

async function onSettingsSubmit(e) {
  e.preventDefault();
  const form = e.target;
  if (form.dataset.form === 'scan') {
    scanning = true;
    renderSettings();
    try {
      const subnet = `${form.addr.value.trim()}/${form.mask.value.trim() || 24}`;
      scanResults = await api('/api/scan', { body: { subnet } });
      state.settings.subnet = subnet;
    } catch (err) {
      toast(err.message);
    }
    scanning = false;
    renderSettings();
  } else if (form.dataset.form === 'manual') {
    addTv(form.ip.value.trim());
  } else if (form.dataset.form === 'addapp') {
    const tv = state.tvs.find((t) => t.id === form.closest('[data-tv]').dataset.tv);
    const name = form.appName.value.trim();
    const appId = form.appId.value.trim();
    if (!name || !appId) return toast('Enter a name and an ID');
    try {
      const { status } = await api(`/api/tvs/${tv.id}/check-app`, { body: { appId } });
      if (status === 'missing' && !confirm(`${tv.name} says it doesn't have an app with ID ${appId}. Add it anyway?`)) return;
      const favourites = [...tv.favourites.map((f) => (f.key.startsWith('custom-') ? f : f.key)), { name, appIds: [appId], color: form.color.value }];
      await updateTv(tv, { favourites });
      addAppOpen.delete(tv.id);
      renderSettings();
      toast(status === 'installed' ? `${name} added: the TV has it` : `${name} added. Tap it on the remote to test.`, 'info');
    } catch (err) {
      toast(err.message);
    }
  } else if (form.dataset.form === 'relay') {
    const body = { host: form.host.value.trim(), username: form.username.value.trim(), password: form.password.value };
    relayBusy = true;
    relayError = '';
    renderSettings();
    try {
      await api('/api/relay/install', { body });
      state.settings = await api('/api/settings');
      relayStatus = { ok: true };
      toast('Wake relay installed', 'info');
    } catch (err) {
      relayError = err.message;
    }
    relayBusy = false;
    renderSettings();
  }
}

async function onSettingsClick(e) {
  const addBtn = e.target.closest('[data-add]');
  if (addBtn) return addTv(addBtn.dataset.add);

  if (e.target.closest('[data-act="relay-toggle"]')) {
    relayOpen = !relayOpen;
    return renderSettings();
  }

  if (e.target.closest('[data-act="relay-forget"]')) {
    if (!confirm('Forget the wake relay? (It stays installed on that machine.)')) return;
    await api('/api/relay', { method: 'DELETE' }).catch((err) => toast(err.message));
    state.settings = await api('/api/settings');
    relayStatus = null;
    return renderSettings();
  }

  if (e.target.closest('[data-act="install"]')) {
    if (installPrompt) {
      installPrompt.prompt();
      await installPrompt.userChoice;
      installPrompt = null;
    } else showIosSteps = true;
    return renderSettings();
  }

  const card = e.target.closest('[data-tv]');
  if (!card) return;
  const tv = state.tvs.find((t) => t.id === card.dataset.tv);
  const act = e.target.closest('[data-act]')?.dataset.act;

  if (act === 'pair') return pair(tv);
  const swatch = e.target.closest('[data-swatch]');
  if (swatch) return pickColour(swatch.closest('form'), swatch.dataset.swatch, swatch);
  if (act === 'addapp-toggle') {
    addAppOpen.has(tv.id) ? addAppOpen.delete(tv.id) : addAppOpen.add(tv.id);
    return renderSettings();
  }
  if (act === 'mac-ok') return updateTv(tv, { macConfirmed: true });
  if (act === 'remove') {
    if (!confirm(`Remove ${tv.name}?`)) return;
    await api(`/api/tvs/${tv.id}`, { method: 'DELETE' }).catch((err) => toast(err.message));
    if (state.currentId === tv.id) state.currentId = null;
    return reload();
  }
  if (act === 'apps') {
    try {
      installedApps[tv.id] = await api(`/api/tvs/${tv.id}/installed-apps`);
      if (!installedApps[tv.id].length) toast('This TV doesn\'t share its app list (newer models don\'t).', 'info');
    } catch (err) {
      toast(err.message);
    }
    return renderSettings();
  }

  // Favourite chips toggle on and off.
  const fav = e.target.closest('[data-fav]');
  const custom = e.target.closest('[data-custom]');
  if (fav || custom) {
    let favourites = tv.favourites.map((f) => (f.key.startsWith('custom-') ? f : f.key));
    if (fav) {
      const key = fav.dataset.fav;
      favourites = favourites.some((f) => (f.key || f) === key)
        ? favourites.filter((f) => (f.key || f) !== key)
        : [...favourites, key];
    } else {
      favourites.push({ name: custom.dataset.name, appIds: [custom.dataset.custom] });
    }
    await updateTv(tv, { favourites });
  }
}

/** Marks the chosen swatch and colours the "Check and add" button as a preview of the new app's button. */
function pickColour(form, color, swatchEl) {
  form.color.value = color;
  form.querySelectorAll('.swatch').forEach((s) => s.classList.toggle('on', s === swatchEl));
  form.querySelector('.preview').setAttribute('style', tileStyle(color));
}

async function onSettingsChange(e) {
  // Only the TV's own name and MAC fields; never fields inside a form on the card (like "Add an app").
  const card = e.target.closest('[data-tv]');
  if (!card || e.target.closest('form') || !['name', 'mac'].includes(e.target.name)) return;
  const tv = state.tvs.find((t) => t.id === card.dataset.tv);
  await updateTv(tv, { [e.target.name]: e.target.value });
}

async function updateTv(tv, changes) {
  try {
    const updated = await api(`/api/tvs/${tv.id}`, { method: 'PATCH', body: changes });
    Object.assign(tv, updated);
    renderSettings();
    renderRemote();
  } catch (err) {
    toast(err.message);
  }
}

async function addTv(ip) {
  if (!ip) return;
  try {
    const tv = await api('/api/tvs', { body: { ip } });
    state.tvs.push(tv);
    if (scanResults) scanResults = scanResults.map((r) => (r.ip === ip ? { ...r, added: true } : r));
    if (!state.currentId) selectTv(tv.id);
    else renderRemote();
    pair(tv); // straight into pairing: the Allow prompt is the next thing they need to do
  } catch (err) {
    toast(err.message);
  }
}

async function pair(tv) {
  pairing.add(tv.id);
  renderSettings();
  try {
    Object.assign(tv, await api(`/api/tvs/${tv.id}/pair`, { body: {} }));
    toast(`${tv.name} is paired`, 'info');
  } catch (err) {
    toast(err.message);
  }
  pairing.delete(tv.id);
  renderSettings();
  renderRemote();
}

// ---------- Status (the dot by the TV name) ----------

async function statusOf(tv) {
  try {
    state.status[tv.id] = await api(`/api/tvs/${tv.id}/status`);
  } catch {
    /* leave the old status */
  }
}

async function refreshStatus() {
  const tv = current();
  if (!tv || document.hidden) return;
  await statusOf(tv);
  const dot = $('.tv-picker .dot');
  const st = state.status[tv.id];
  if (dot && st) dot.className = `dot ${st.online ? (st.powerState === 'on' ? 'on' : 'standby') : ''}`;
}

async function refreshAllStatus() {
  await Promise.all(state.tvs.map(statusOf));
  document.querySelectorAll('[data-pick]').forEach((el) => {
    const st = state.status[el.dataset.pick];
    $('.dot', el).className = `dot ${st?.online ? (st.powerState === 'on' ? 'on' : 'standby') : ''}`;
  });
}

setInterval(refreshStatus, 10000);
document.addEventListener('visibilitychange', () => !document.hidden && refreshStatus());

// ---------- Start ----------

async function reload() {
  try {
    [state.tvs, state.apps, state.settings] = await Promise.all([api('/api/tvs'), api('/api/apps'), api('/api/settings')]);
  } catch (err) {
    toast(err.message);
  }
  renderRemote();
  renderSettings();
  refreshStatus();
}

reload();
