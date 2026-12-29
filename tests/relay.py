#!/usr/bin/env python3
"""A stand-in for a public MQTT relay, for tests only. Speaks just enough MQTT over WebSocket.

    python3 tests/relay.py PORT [LOSE] [DELAY_MS]

LOSE is the share of messages to drop, DELAY_MS the longest random delay. POST /kick drops every
connection, /down refuses new ones, /up accepts them again, /lose?0.3 changes the loss, /stats counts."""
import base64, hashlib, http.server, json, random, struct, sys, threading, time

PORT = int(sys.argv[1]); state = {'lose': float(sys.argv[2]) if len(sys.argv) > 2 else 0, 'delay': float(sys.argv[3]) if len(sys.argv) > 3 else 0, 'down': False}
subs, socks, lock, stats = {}, set(), threading.Lock(), {'in': 0, 'out': 0, 'bytes_in': 0, 'bytes_out': 0, 'lost': 0, 'biggest': 0}

class H(http.server.BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'
    def log_message(self, *a): pass
    def say(self, x):
        b = json.dumps(x).encode(); self.send_response(200); self.send_header('Content-Length', str(len(b))); self.send_header('Access-Control-Allow-Origin', '*'); self.end_headers(); self.wfile.write(b)
    def do_POST(self):
        p, _, q = self.path.partition('?')
        if p == '/lose': state['lose'] = float(q)
        if p in ('/kick', '/down'):
            state['down'] = p == '/down'
            for s in list(socks):
                try: s.shutdown(2)
                except OSError: pass
        if p == '/up': state['down'] = False
        self.say(stats)
    def do_GET(self):
        if self.headers.get('Upgrade', '').lower() != 'websocket': return self.say(dict(stats, open=len(socks)))
        if state['down']: self.send_response(503); self.send_header('Content-Length', '0'); self.end_headers(); return
        key = base64.b64encode(hashlib.sha1((self.headers['Sec-WebSocket-Key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').encode()).digest()).decode()
        self.send_response(101); self.send_header('Upgrade', 'websocket'); self.send_header('Connection', 'Upgrade'); self.send_header('Sec-WebSocket-Accept', key); self.send_header('Sec-WebSocket-Protocol', 'mqtt'); self.end_headers()
        self.close_connection = True; self.mine = set(); self.out = threading.Lock()
        with lock: socks.add(self.connection)
        try: self.loop()
        except (OSError, ValueError, struct.error): pass
        finally:
            with lock:
                socks.discard(self.connection)
                for t in self.mine: subs[t].discard(self)
    def frame(self, data):
        n = len(data); head = b'\x82' + (bytes([n]) if n < 126 else b'\x7e' + struct.pack('>H', n) if n < 65536 else b'\x7f' + struct.pack('>Q', n))
        with self.out: self.connection.sendall(head + data)
    def need(self, n):
        b = self.rfile.read(n)
        if len(b) < n: raise ValueError
        return b
    def loop(self):
        buf = b''
        while True:
            a, b = self.need(2); n = b & 127
            if n == 126: n = struct.unpack('>H', self.need(2))[0]
            elif n == 127: n = struct.unpack('>Q', self.need(8))[0]
            mask = self.need(4); d = self.need(n); d = bytes(x ^ mask[i & 3] for i, x in enumerate(d))
            if a & 15 == 8: return
            buf += d
            while len(buf) > 1:
                n, k, m = 0, 1, 1
                while True:
                    if k >= len(buf): n = None; break
                    c = buf[k]; k += 1; n += (c & 127) * m; m *= 128
                    if not c & 128: break
                if n is None or len(buf) < k + n: break
                self.packet(buf[0] >> 4, buf[k:k + n], buf[:k + n]); buf = buf[k + n:]
    def packet(self, kind, body, raw):
        if kind == 1: self.frame(b'\x20\x02\x00\x00')
        if kind == 12: self.frame(b'\xd0\x00')
        if kind == 8:
            n = struct.unpack('>H', body[2:4])[0]; t = body[4:4 + n].decode()
            with lock: subs.setdefault(t, set()).add(self); self.mine.add(t)
            self.frame(b'\x90\x03' + body[:2] + b'\x00')
        if kind == 3:
            n = struct.unpack('>H', body[:2])[0]; t = body[2:2 + n].decode(); stats['in'] += 1; stats['bytes_in'] += len(raw); stats['biggest'] = max(stats['biggest'], len(raw))
            with lock: to = list(subs.get(t, ()))
            for s in to:
                if random.random() < state['lose']: stats['lost'] += 1; continue
                stats['out'] += 1; stats['bytes_out'] += len(raw)
                if state['delay']: threading.Timer(random.random() * state['delay'] / 1000, self.give, (s, raw)).start()
                else: self.give(s, raw)
    def give(self, s, raw):
        try: s.frame(raw)
        except OSError: pass

class S(http.server.ThreadingHTTPServer):
    daemon_threads = True; request_queue_size = 128
    def handle_error(self, *a): pass
S(('127.0.0.1', PORT), H).serve_forever()
