// Finding TVs: ask every address in a subnet for http://IP:8001/api/v2/ and keep the ones that answer
// like a Samsung TV. (SSDP multicast would be neater, but it can't get out of a Docker bridge network;
// plain TCP can.) A /24 takes a couple of seconds.

import { getInfo, summariseInfo } from './tv.js';

const MAX_HOSTS = 1024; // up to a /22

/** "192.168.1.0/24", "192.168.1.0", "192.168.1" → list of host IPs. */
export function hostsInSubnet(input) {
  let [addr, bits] = String(input).trim().split('/');
  const parts = addr.split('.').filter(Boolean).map(Number);
  while (parts.length < 4) parts.push(0);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    throw new Error('Enter a subnet like 192.168.1.0/24');
  }
  const prefix = bits === undefined ? 24 : Number(bits);
  if (!Number.isInteger(prefix) || prefix < 22 || prefix > 30) throw new Error('Subnet must be between /22 and /30');

  const base = ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0;
  const size = 2 ** (32 - prefix);
  const network = (base & ~(size - 1)) >>> 0;
  const hosts = [];
  for (let i = 1; i < size - 1 && hosts.length < MAX_HOSTS; i++) {
    const n = (network + i) >>> 0;
    hosts.push([n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.'));
  }
  return hosts;
}

export async function scan(subnet) {
  const hosts = hostsInSubnet(subnet);
  const found = [];
  let next = 0;
  async function worker() {
    while (next < hosts.length) {
      const ip = hosts[next++];
      const info = await getInfo(ip, 1200);
      if (info && /samsung/i.test(`${info.device.type} ${info.type} ${info.device.name}`)) {
        found.push({ ip, ...summariseInfo(info) });
      }
    }
  }
  await Promise.all(Array.from({ length: 64 }, worker));
  return found.sort((a, b) => a.ip.localeCompare(b.ip, undefined, { numeric: true }));
}
