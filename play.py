#!/usr/bin/env python3
"""Plays The Big Buzz at home without the internet: the TV screen on this computer, phones on the same Wi-Fi.

    python3 play.py [--open]

The game itself runs in the TV page. This only hands out the pages and passes notes between the TV and
the phones. Nothing leaves your home network. Stop it with Control-C."""
import asyncio, base64, hashlib, ipaddress, json, os, pathlib, re, socket, struct, subprocess, sys

ROOT = pathlib.Path(__file__).resolve().parent
PORT = int(os.environ.get('PORT', 4477))
FILES = re.compile(r'(index|play)\.html|[a-z]+\.(css|js|svg|mp4)|questions\.txt')          # nothing else is served
TYPES = {'.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.svg': 'image/svg+xml', '.mp4': 'video/mp4', '.txt': 'text/plain; charset=utf-8'}
MAX_MESSAGE = 65536
rooms = {}      # (code, 'tv' or 'phone') -> open lines


def lan_ip():
    """This computer's address on the home network, which is what phones need to reach."""
    for interface in ('en0', 'en1', 'en2', 'en3', 'en4', 'en5'):
        try: found = subprocess.run(['/usr/sbin/ipconfig', 'getifaddr', interface], capture_output=True, text=True, timeout=2).stdout.strip()
        except (OSError, subprocess.SubprocessError): break
        if found and not found.startswith('169.254.'): return found
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try: s.connect(('192.0.2.1', 9)); return s.getsockname()[0]      # picks a route; nothing is sent
    except OSError: return '127.0.0.1'
    finally: s.close()


def played():
    """Clues played with the first version of this game, so they don't come up again."""
    try: old = json.loads((ROOT / 'played.json').read_text())
    except (OSError, ValueError): return ''
    return ''.join(k[:6] for k in sorted(old, key=old.get) if re.fullmatch('[0-9a-f]{12}', k))


class Line:
    """One WebSocket connection."""
    def __init__(self, reader, writer): self.reader, self.writer = reader, writer

    def frame(self, opcode, data=b''):
        if self.writer.is_closing(): return
        n = len(data)
        self.writer.write(bytes([0x80 | opcode]) + (bytes([n]) if n < 126 else struct.pack('!BH', 126, n) if n < 65536 else struct.pack('!BQ', 127, n)) + data)

    async def messages(self):
        buffer = b''
        while True:
            b0, b1 = await self.reader.readexactly(2); opcode, n = b0 & 15, b1 & 127
            if n == 126: n = struct.unpack('!H', await self.reader.readexactly(2))[0]
            elif n == 127: n = struct.unpack('!Q', await self.reader.readexactly(8))[0]
            if not b1 & 0x80 or n + len(buffer) > MAX_MESSAGE: return
            mask = await self.reader.readexactly(4); raw = await self.reader.readexactly(n)
            data = (int.from_bytes(raw, 'big') ^ int.from_bytes((mask * (n // 4 + 1))[:n], 'big')).to_bytes(n, 'big')
            if opcode == 8: return
            if opcode == 9: self.frame(10, data)
            elif opcode in (0, 1):
                buffer += data
                if b0 & 0x80: yield buffer; buffer = b''


async def handle(reader, writer):
    here = ipaddress.ip_address(writer.get_extra_info('peername')[0]).is_loopback      # only this computer may be the TV
    try:
        while True:
            head = (await asyncio.wait_for(reader.readuntil(b'\r\n\r\n'), 30)).decode('latin-1').split('\r\n')
            first = head[0].split(' '); h = {k.strip().lower(): v.strip() for k, _, v in (x.partition(':') for x in head[1:]) if v}
            if len(first) < 3: return
            path = first[1].split('?')[0].lstrip('/')
            # A page from elsewhere can't point its own name at this computer.
            if not re.fullmatch(r'(localhost|\d+\.\d+\.\d+\.\d+)(:\d+)?', h.get('host', '')): return reply(writer, 403, b'', 'text/plain')
            line = re.fullmatch(r'net/(tv|phone)/([A-Z]{8})', path)
            if line and h.get('upgrade', '').lower() == 'websocket': return await talk(reader, writer, h, here, *line.groups())
            if first[0] not in ('GET', 'HEAD'): return reply(writer, 405, b'', 'text/plain')
            if path == 'net/info':
                info = {'url': 'http://%s:%d/' % (await asyncio.get_event_loop().run_in_executor(None, lan_ip), PORT)}
                if here: info['played'] = played()
                reply(writer, 200, json.dumps(info).encode(), 'application/json')
            else: static(writer, path or ('index.html' if here else 'play.html'), h, first[0] == 'HEAD')
            await writer.drain()
    except (asyncio.IncompleteReadError, asyncio.LimitOverrunError, asyncio.TimeoutError, OSError): pass
    finally: writer.close()


def reply(writer, status, body, kind, extra='', head=False):
    names = {200: 'OK', 206: 'Partial Content', 403: 'Forbidden', 404: 'Not Found', 405: 'Method Not Allowed'}
    writer.write(('HTTP/1.1 %d %s\r\nContent-Type: %s\r\nContent-Length: %d\r\nCache-Control: no-cache\r\nX-Content-Type-Options: nosniff\r\n%s\r\n' % (status, names[status], kind, len(body), extra)).encode('latin-1'))
    if not head: writer.write(body)


def static(writer, name, h, head):
    f = ROOT / name
    if not FILES.fullmatch(name) or not f.is_file(): return reply(writer, 404, b'Not here', 'text/plain', head=head)
    body = f.read_bytes(); part = re.fullmatch(r'bytes=(\d+)-(\d*)', h.get('range', ''))
    if part and int(part[1]) < len(body):      # iPhones only play video from servers that support this
        a, b = int(part[1]), min(int(part[2] or len(body)), len(body) - 1)
        return reply(writer, 206, body[a:b + 1], TYPES[f.suffix], 'Accept-Ranges: bytes\r\nContent-Range: bytes %d-%d/%d\r\n' % (a, b, len(body)), head)
    reply(writer, 200, body, TYPES[f.suffix], 'Accept-Ranges: bytes\r\n', head)


async def talk(reader, writer, h, here, role, code):
    # Only pages served from here may connect, so other websites can't join in from someone's browser.
    if h.get('origin', '').split('://')[-1] != h.get('host') or (role == 'tv' and not here): return reply(writer, 403, b'', 'text/plain')
    accept = base64.b64encode(hashlib.sha1((h.get('sec-websocket-key', '') + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').encode()).digest()).decode()
    writer.write(('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: %s\r\n\r\n' % accept).encode())
    writer.get_extra_info('socket').setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
    line, mine, other = Line(reader, writer), rooms.setdefault((code, role), set()), (code, 'phone' if role == 'tv' else 'tv')
    mine.add(line)
    try:
        async for message in line.messages():
            for to in list(rooms.get(other, ())): to.frame(1, message)
    finally:
        mine.discard(line)


async def main():
    try: server = await asyncio.start_server(handle, '0.0.0.0', PORT, limit=MAX_MESSAGE)
    except OSError: sys.exit('Port %d is already in use. Is the game already running?' % PORT)
    tv = 'http://localhost:%d' % PORT
    print('\n  THE BIG BUZZ is running at home.\n\n  TV screen:  %s\n  Phones:     scan the code on the TV (same Wi-Fi)\n\n  Keep this window open while you play. Press Control-C to stop.\n' % tv, flush=True)
    if '--open' in sys.argv and subprocess.run(['open', '-a', 'Google Chrome', tv], capture_output=True).returncode: subprocess.run(['open', tv])
    async with server: await server.serve_forever()


if __name__ == '__main__':
    try: asyncio.run(main())
    except KeyboardInterrupt: print('\n  Thanks for playing!')
