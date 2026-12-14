# TV Remote (samsung-remote)

A LAN web app that works as a remote for the house's Samsung Tizen TVs.
Read `README.md` for setup, deploy and how the protocol works.

## Tech
- Express 5 + `ws` server (`server/`) with Vite + plain JS front end (`src/`). `npm run dev` runs Vite
  inside Express on one port (3000), listening on 0.0.0.0 for phone testing on the LAN.
- Docker: multi-stage node:24-alpine; `./deploy.sh` pushes `$REGISTRY/samsung-remote:latest`
  (REGISTRY lives in the gitignored `.env`; never commit the real registry name).
  Runs behind Caddy on a bridge network (`compose.yaml`).
- State: one JSON file (`$DATA_DIR/remote.json`): TVs, tokens, settings. Last-chosen TV is per phone
  (localStorage).

## Decisions (2026-12-14)
- TVs are all 2016+; no support for 2014–15 encrypted PIN pairing.
- Bridge network, not host: scan = subnet sweep over TCP. Wake-on-LAN goes through `relay/wol-relay.py`
  on a Pi on the TVs' network (10.0.2.x); the server is on a different subnet.
- No auth at all: access is controlled at the network/Caddy level.
- Installable PWA, online-only (no service worker or offline cache).
- Extra keys: Play and Pause (separate: Samsung has no reliable toggle), text input. No channels.

## Rules
- Keep it uncluttered: new buttons need a reason. Keep code simple and commented.
- Never send pairing tokens or the relay token to the browser. Never store or log SSH passwords
  (Settings → Wake relay uses them once, in `server/relay.js`).
- Commit only when asked.
