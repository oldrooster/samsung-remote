#!/usr/bin/env python3
"""Wake-on-LAN relay: runs on a machine that's on the same network as the TVs (e.g. a Raspberry Pi).

Wake-on-LAN packets are broadcasts, and broadcasts don't cross routers or leave Docker networks. So the
remote asks this relay to send them instead:

    POST /wake   {"mac": "aa:bb:cc:dd:ee:ff"}   (header "Authorization: Bearer <token>" if a token is set)
    GET  /healthz

Standard library only. Settings come from environment variables:
    WOL_RELAY_PORT   port to listen on (default 9009)
    WOL_RELAY_TOKEN  shared secret; if set, requests without it are refused
    WOL_BROADCAST    broadcast address to send to (default 255.255.255.255)
"""

import hmac
import json
import os
import re
import socket
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

PORT = int(os.environ.get("WOL_RELAY_PORT", "9009"))
TOKEN = os.environ.get("WOL_RELAY_TOKEN", "")
BROADCAST = os.environ.get("WOL_BROADCAST", "255.255.255.255")


def wake(mac: str) -> None:
    hex_mac = re.sub(r"[^0-9a-fA-F]", "", mac)
    if len(hex_mac) != 12:
        raise ValueError(f"bad MAC address: {mac}")
    packet = b"\xff" * 6 + bytes.fromhex(hex_mac) * 16
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        s.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
        for _ in range(3):  # UDP can drop, so a few times
            for port in (9, 7):
                s.sendto(packet, (BROADCAST, port))
            time.sleep(0.1)


class Handler(BaseHTTPRequestHandler):
    def reply(self, status: int, body: dict) -> None:
        data = json.dumps(body).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        if self.path == "/healthz":
            return self.reply(200, {"ok": True})
        self.reply(404, {"error": "not found"})

    def do_POST(self):
        if self.path != "/wake":
            return self.reply(404, {"error": "not found"})
        if TOKEN and not hmac.compare_digest(self.headers.get("Authorization", ""), f"Bearer {TOKEN}"):
            return self.reply(401, {"error": "bad token"})
        try:
            length = min(int(self.headers.get("Content-Length", "0")), 1024)
            mac = json.loads(self.rfile.read(length) or b"{}").get("mac", "")
            wake(mac)
        except (ValueError, json.JSONDecodeError) as e:
            return self.reply(400, {"error": str(e)})
        self.log_message("woke %s", mac)
        self.reply(200, {"ok": True})


if __name__ == "__main__":
    print(f"Wake-on-LAN relay on port {PORT}, broadcasting to {BROADCAST}" + (" (token required)" if TOKEN else ""), flush=True)
    ThreadingHTTPServer(("0.0.0.0", PORT), Handler).serve_forever()
