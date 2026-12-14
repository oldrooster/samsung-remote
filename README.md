# TV Remote

A phone remote for the house's Samsung TVs (2016 and newer, Tizen), because the real remotes keep
going missing. Pick a TV, then use the D-pad, Back/Home, volume, mute, power, play/pause, typing into
search boxes, and one-tap buttons for favourite apps (Netflix and Disney+ to start). Every phone in the
house shares the same TV list; each phone remembers which TV it last used.

## Run it

```sh
npm install
npm run dev      # http://localhost:3000 (and on the LAN at http://<this machine>:3000)
```

`npm run dev` runs the Express server with Vite inside it, so the front end hot-reloads and the
server restarts when `server/` changes. Data goes in `./data/remote.json`.

## Deploy

```sh
echo "REGISTRY=registry.example.com" > .env   # once: your Docker registry (.env isn't committed)
./deploy.sh      # builds and pushes $REGISTRY/samsung-remote:latest
```

On the server, next to `compose.yaml` with the same `.env` (set the Caddy network name in it first):

```sh
docker compose pull && docker compose up -d
```

and in Caddy: `remote.example.lan { reverse_proxy samsung-remote:3000 }`. There's no login: keep it
LAN-only. Over HTTPS, phones can "Add to Home Screen" for a full-screen app.

| Env var | Default | What it does |
| --- | --- | --- |
| `PORT` | `3000` | Port the server listens on |
| `DATA_DIR` | `./data` (`/data` in Docker) | Where TVs, tokens and settings are saved |
| `SCAN_SUBNET` | (empty) | Pre-fills the Scan box, e.g. `192.168.1.0/24` |
| `WOL_BROADCAST` | (none) | An extra address to send Wake-on-LAN packets to |

## Adding a TV

1. Turn the TV on. Settings (gear) → **Add a TV**: type your network (e.g. `192.168.1.0/24`) and Scan,
   or type the TV's IP.
2. Tap **Add**. The TV pops up an "Allow" prompt: press **Allow** with the TV's own remote (or the
   buttons on the TV) within 30 seconds. That's needed once per TV.
3. Give each TV a fixed IP (a DHCP reservation in the router), or it'll get lost when its address changes.

If you pressed Deny by mistake: on the TV, Settings → General → External Device Manager →
Device Connection Manager → Device List, delete "Home Remote", then Re-pair.

## Turning TVs on

When a TV is off, its network remote API is off too, so power-on uses Wake-on-LAN (the TV's MAC is
filled in automatically when it's added). On the TV, turn on **Power On with Mobile** (2016–2018:
Settings → General → Network → Expert Settings) or **Network Standby**.

From inside a Docker bridge network, Wake-on-LAN broadcasts usually can't reach the LAN. The app
sends the packet straight to the TV's IP and to the subnet broadcast as well, which often works for a
TV in standby, but not always. If power-on doesn't work for you, run the container with
`network_mode: host` (and point Caddy at `<homelab-ip>:3000`). Everything else, including power-off,
works in the bridge network.

## How it works

- `server/tv.js` – the Samsung protocol: REST info on `:8001`, and a websocket on `wss://:8002`
  (token-based, 2017+) or `ws://:8001` (2016) for keys, text and app launches.
- `server/scan.js` – finds TVs by asking every address in the subnet for `:8001/api/v2/`
  (SSDP multicast can't get out of a Docker bridge network).
- `server/wol.js` – Wake-on-LAN. `server/apps.js` – known streaming apps and their IDs.
- `server/index.js` – the JSON API. `src/main.js` – the phone UI (plain JS, no framework).

Apps with different IDs on different TV years (e.g. Netflix) list every ID; the TV is asked which one
it has. Other apps: in Settings, "More apps from this TV…" lists what's installed (2016–2019 TVs only;
newer TVs don't share their app list).
