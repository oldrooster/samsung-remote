// Installing and checking the Wake-on-LAN relay (relay/wol-relay.py) on a machine on the TVs' network.
//
// Install: we SSH in with the login typed in Settings (used once, never saved or logged), upload a fixed
// install script, and run it with sudo. The script writes the relay and its systemd service, with a fresh
// random token in a root-only drop-in file. Then we check the relay answers and accepts that token.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Client } from 'ssh2';

const RELAY_DIR = path.resolve('relay');
export const RELAY_PORT = 9009;

/** The install script, with the relay files and token baked in. Runs as root on the target. */
function installScript(token) {
  const py = fs.readFileSync(path.join(RELAY_DIR, 'wol-relay.py'), 'utf8');
  const unit = fs.readFileSync(path.join(RELAY_DIR, 'wol-relay.service'), 'utf8');
  return `set -e
command -v python3 >/dev/null || { echo "python3 isn't installed on this machine (sudo apt install python3)"; exit 1; }
command -v systemctl >/dev/null || { echo "This machine doesn't use systemd, so the relay can't be installed automatically"; exit 1; }
cat > /usr/local/bin/wol-relay.py <<'WOLRELAY_EOF'
${py}
WOLRELAY_EOF
chmod 755 /usr/local/bin/wol-relay.py
cat > /etc/systemd/system/wol-relay.service <<'WOLRELAY_EOF'
${unit}
WOLRELAY_EOF
mkdir -p /etc/systemd/system/wol-relay.service.d
umask 077
printf '[Service]\\nEnvironment=WOL_RELAY_TOKEN=%s\\nEnvironment=WOL_RELAY_PORT=${RELAY_PORT}\\n' '${token}' > /etc/systemd/system/wol-relay.service.d/remote.conf
systemctl daemon-reload
systemctl enable wol-relay >/dev/null 2>&1
systemctl restart wol-relay
sleep 1
systemctl is-active wol-relay
`;
}

function connect({ host, username, password }) {
  return new Promise((resolve, reject) => {
    const conn = new Client();
    conn
      .on('ready', () => resolve(conn))
      .on('error', (err) =>
        reject(
          new Error(
            err.level === 'client-authentication'
              ? 'Wrong username or password (or this machine only allows SSH keys)'
              : `Couldn't connect to ${host} over SSH (${err.code || err.message})`,
          ),
        ),
      )
      // Some SSH servers ask for the password as "keyboard-interactive" instead of plain password auth.
      .on('keyboard-interactive', (name, instructions, lang, prompts, finish) => finish(prompts.map(() => password)))
      .connect({ host, port: 22, username, password, tryKeyboard: true, readyTimeout: 10000 });
  });
}

/** Runs a command, writing stdin to it. Resolves { code, output }. */
function run(conn, command, stdin) {
  return new Promise((resolve, reject) => {
    conn.exec(command, (err, stream) => {
      if (err) return reject(err);
      let output = '';
      stream.on('data', (d) => (output += d));
      stream.stderr.on('data', (d) => (output += d));
      stream.on('close', (code) => resolve({ code, output: output.trim() }));
      stream.end(stdin);
    });
  });
}

export async function install({ host, username, password }) {
  const token = crypto.randomBytes(24).toString('hex');
  const conn = await connect({ host, username, password });
  try {
    // 1. Upload the script to a private temp file (mktemp makes it readable by us only).
    const upload = await run(conn, 'f=$(mktemp) && cat > "$f" && echo "$f"', installScript(token));
    const file = upload.output.split('\n').pop();
    if (upload.code !== 0 || !/^\/[\w./-]+$/.test(file)) throw new Error(`Couldn't upload the installer: ${upload.output}`);

    // 2. Run it as root. sudo -S reads the password from stdin (ignored if sudo needs none). Then tidy up.
    const asRoot = username === 'root' ? `sh "${file}"` : `sudo -S -p '' sh "${file}"`;
    const result = await run(conn, `${asRoot}; rc=$?; rm -f "${file}"; exit $rc`, `${password}\n`);
    if (result.code !== 0) {
      const why = /incorrect password|no password was provided|not in the sudoers/i.test(result.output)
        ? `${username} can't use sudo with that password`
        : result.output.split('\n').slice(-3).join(' ');
      throw new Error(`Install failed: ${why}`);
    }
  } finally {
    conn.end();
  }

  const relay = { host, url: `http://${host}:${RELAY_PORT}`, token };
  const status = await check(relay);
  if (!status.ok) throw new Error(`Installed, but ${status.error}`);
  return relay;
}

/** Is the relay up, and does it accept our token? Resolves { ok, error? }. */
export async function check(relay) {
  try {
    // An empty MAC with the right token gets "400 bad MAC"; a wrong token gets 401. Nothing is woken.
    const res = await fetch(`${relay.url}/wake`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(relay.token ? { Authorization: `Bearer ${relay.token}` } : {}) },
      body: '{"mac":""}',
      signal: AbortSignal.timeout(3000),
    });
    if (res.status === 400) return { ok: true };
    if (res.status === 401) return { ok: false, error: 'the relay refused our token. Install it again.' };
    return { ok: false, error: `the relay answered oddly (${res.status})` };
  } catch (err) {
    return {
      ok: false,
      error: `the relay at ${relay.url} isn't answering (${err.cause?.code || err.message}). Is port ${RELAY_PORT} blocked by a firewall?`,
    };
  }
}
