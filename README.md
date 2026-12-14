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
| `WOL_RELAY_URL` | (none) | Wake-on-LAN relay on the TVs' network, e.g. `http://10.0.2.5:9009` |
| `WOL_RELAY_TOKEN` | (none) | Shared secret for the relay (same as on the relay) |

## Adding a TV

1. Turn the TV on. Settings (gear) → **Add a TV**: type your network (e.g. `192.168.1.0/24`) and Scan,
   or type the TV's IP.
2. Tap **Add**. The TV pops up an "Allow" prompt: press **Allow** with the TV's own remote (or the
   buttons on the TV) within 30 seconds. That's needed once per TV.
3. Give each TV a fixed IP (a DHCP reservation in the router), or it'll get lost when its address changes.

If you pressed Deny by mistake: on the TV, Settings → General → External Device Manager →
Device Connection Manager → Device List, delete "Home Remote", then Re-pair.

## Turning TVs on

When a TV is off, its network remote API is off too, so power-on uses Wake-on-LAN. On each TV, turn on
**Power On with Mobile** (Settings → General → Network → Expert Settings). For a TV on a cable,
check the MAC in Settings against your router's device list: some models report their Wi-Fi MAC instead
of the cable one.

Wake-on-LAN packets are broadcasts, which can't leave a Docker bridge network or cross from one subnet
to another. If the server isn't on the TVs' network, run the small **wake relay** on something that is
(a Raspberry Pi, say). It's one Python file with no dependencies.

**Easy way:** in the remote, Settings → **Wake relay**: enter the Pi's IP, SSH username and password, and
tap Install relay. The remote SSHes in, installs the relay as a systemd service with a random token, and
checks it works. The password is used once and not saved; the user needs sudo. Python 3 and systemd
must be on the Pi (they are on Raspberry Pi OS).

**By hand,** if the Pi only allows SSH keys:

```sh
# On the Pi, from this repo's relay/ folder:
sudo cp wol-relay.py /usr/local/bin/ && sudo cp wol-relay.service /etc/systemd/system/
sudo systemctl edit wol-relay        # add the two lines below, with your own random token
#   [Service]
#   Environment=WOL_RELAY_TOKEN=some-long-random-string
sudo systemctl enable --now wol-relay
curl http://localhost:9009/healthz   # {"ok": true}
```

Then add to the remote's `.env` and restart it (`docker compose up -d`). A relay set up in Settings
takes priority over these:

```sh
WOL_RELAY_URL=http://10.0.2.5:9009
WOL_RELAY_TOKEN=some-long-random-string
```

Without a relay, the remote sends the packet straight to the TV's IP and the subnet broadcast, which
sometimes works when the server and TVs share a network. Everything else, including power-off, works
either way.

## Adding other apps

Each TV's card in Settings has **Add an app by ID**: give it a name and the app's Tizen ID, and the
remote asks the TV whether it has that app before adding it as a favourite. IDs look like
`3201907018807`, and some apps have different IDs on different TV years.

Finding an ID:

1. **Search** for "*app name* Samsung Tizen app ID". Community lists (the homebridge-samsung-tizen and
   samsungctl GitHub issues about app IDs) cover the big international apps, but not NZ ones like
   TVNZ+, ThreeNow or Neon.
2. **Read it off the TV**, which always works. It takes a computer with Samsung's `sdb` tool (part of
   Tizen Studio):
   - On the TV, open **Apps**, then type **1 2 3 4 5** with the remote's number keys (on remotes without
     numbers, use the on-screen 123 pad). Switch **Developer mode** on, enter the computer's IP address,
     and restart the TV.
   - On the computer: `sdb connect <TV ip>`, then `sdb shell 0 applist`. It prints every installed app
     with its ID.
   - Turn Developer mode off again afterwards.
3. On **2016–2019 TVs**, "Apps on this TV…" on the TV's card lists installed apps and their IDs directly.
   Newer TVs don't share that list.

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
