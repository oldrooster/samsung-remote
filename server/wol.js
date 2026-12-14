// Wake-on-LAN: a "magic packet" (6 x 0xFF then the MAC 16 times) sent over UDP.
//
// The app normally runs in a Docker bridge network behind Caddy, where broadcasts don't reach the
// house LAN. So this is best-effort: we send the packet straight to the TV's IP (works if the router
// still remembers the TV's MAC), to the TV's /24 broadcast address, and to 255.255.255.255 (works in
// `npm run dev` on a LAN machine, or with host networking). A few times each, as UDP can drop.

import dgram from 'node:dgram';

function magicPacket(mac) {
  const hex = mac.replace(/[^0-9a-f]/gi, '');
  if (hex.length !== 12) throw new Error(`Bad MAC address: ${mac}`);
  const macBytes = Buffer.from(hex, 'hex');
  return Buffer.concat([Buffer.alloc(6, 0xff), ...Array(16).fill(macBytes)]);
}

export async function wake(mac, ip) {
  const packet = magicPacket(mac);
  const targets = new Set(['255.255.255.255']);
  if (ip) {
    targets.add(ip);
    targets.add(ip.replace(/\.\d+$/, '.255'));
  }
  if (process.env.WOL_BROADCAST) targets.add(process.env.WOL_BROADCAST);

  const socket = dgram.createSocket('udp4');
  await new Promise((resolve) => socket.bind(resolve));
  socket.setBroadcast(true);
  const sendOne = (addr, port) =>
    new Promise((resolve) => socket.send(packet, port, addr, () => resolve())); // ignore errors: best effort
  for (let round = 0; round < 3; round++) {
    for (const addr of targets) {
      await sendOne(addr, 9);
      await sendOne(addr, 7);
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  socket.close();
}
