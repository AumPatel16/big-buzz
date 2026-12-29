"""A small QR code generator (byte mode, error correction level M, versions 1 to 10)."""

ECC_PER_BLOCK = [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26]
BLOCKS = [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5]


def _raw_modules(v):
    n = (16 * v + 128) * v + 64
    if v >= 2:
        align = v // 7 + 2
        n -= (25 * align - 10) * align - 55
        if v >= 7:
            n -= 36
    return n


def _mul(x, y):
    z = 0
    for i in range(7, -1, -1):
        z = (z << 1) ^ ((z >> 7) * 0x11D)
        z ^= ((y >> i) & 1) * x
    return z


def _divisor(degree):
    result = [0] * (degree - 1) + [1]
    root = 1
    for _ in range(degree):
        for j in range(degree):
            result[j] = _mul(result[j], root)
            if j + 1 < degree:
                result[j] ^= result[j + 1]
        root = _mul(root, 2)
    return result


def _remainder(data, divisor):
    result = [0] * len(divisor)
    for b in data:
        factor = b ^ result.pop(0)
        result.append(0)
        result = [r ^ _mul(d, factor) for r, d in zip(result, divisor)]
    return result


def _codewords(data, v):
    capacity = _raw_modules(v) // 8 - ECC_PER_BLOCK[v] * BLOCKS[v]
    bits = [0, 1, 0, 0]
    bits += [(len(data) >> i) & 1 for i in range((8 if v < 10 else 16) - 1, -1, -1)]
    for b in data:
        bits += [(b >> i) & 1 for i in range(7, -1, -1)]
    bits += [0] * min(4, capacity * 8 - len(bits))
    bits += [0] * (-len(bits) % 8)
    words = [int("".join(map(str, bits[i:i + 8])), 2) for i in range(0, len(bits), 8)]
    pad = 0xEC
    while len(words) < capacity:
        words.append(pad)
        pad ^= 0xEC ^ 0x11
    raw, count, ecc = _raw_modules(v) // 8, BLOCKS[v], ECC_PER_BLOCK[v]
    short_blocks, short_len = count - raw % count, raw // count
    divisor, blocks, k = _divisor(ecc), [], 0
    for i in range(count):
        n = short_len - ecc + (0 if i < short_blocks else 1)
        chunk = words[k:k + n]
        k += n
        blocks.append((chunk, _remainder(chunk, divisor)))
    out = []
    for i in range(short_len - ecc + 1):
        out += [d[i] for d, _ in blocks if i < len(d)]
    for i in range(ecc):
        out += [e[i] for _, e in blocks]
    return out


MASKS = [
    lambda x, y: (x + y) % 2 == 0, lambda x, y: y % 2 == 0, lambda x, y: x % 3 == 0,
    lambda x, y: (x + y) % 3 == 0, lambda x, y: (x // 3 + y // 2) % 2 == 0,
    lambda x, y: x * y % 2 + x * y % 3 == 0, lambda x, y: (x * y % 2 + x * y % 3) % 2 == 0,
    lambda x, y: ((x + y) % 2 + x * y % 3) % 2 == 0,
]


def matrix(text):
    data = text.encode("utf-8")
    for v in range(1, 11):
        capacity = (_raw_modules(v) // 8 - ECC_PER_BLOCK[v] * BLOCKS[v]) * 8
        if 4 + (8 if v < 10 else 16) + 8 * len(data) <= capacity:
            break
    else:
        raise ValueError("text is too long for a QR code")
    size = v * 4 + 17
    grid = [[False] * size for _ in range(size)]
    fixed = [[False] * size for _ in range(size)]

    def put(x, y, dark):
        grid[y][x], fixed[y][x] = bool(dark), True

    for i in range(size):
        put(6, i, i % 2 == 0)
        put(i, 6, i % 2 == 0)
    for cx, cy in ((3, 3), (size - 4, 3), (3, size - 4)):
        for dy in range(-4, 5):
            for dx in range(-4, 5):
                x, y = cx + dx, cy + dy
                if 0 <= x < size and 0 <= y < size:
                    put(x, y, max(abs(dx), abs(dy)) not in (2, 4))
    if v > 1:
        count = v // 7 + 2
        step = (v * 8 + count * 3 + 5) // (count * 4 - 4) * 2
        spots = [6] + [size - 7 - i * step for i in range(count - 1)][::-1]
        for i, cx in enumerate(spots):
            for j, cy in enumerate(spots):
                if (i, j) in ((0, 0), (0, count - 1), (count - 1, 0)):
                    continue
                for dy in range(-2, 3):
                    for dx in range(-2, 3):
                        put(cx + dx, cy + dy, max(abs(dx), abs(dy)) != 1)

    def format_bits(mask):
        rem = mask  # level M is 0b00
        for _ in range(10):
            rem = (rem << 1) ^ ((rem >> 9) * 0x537)
        bits = (mask << 10 | rem) ^ 0x5412
        bit = lambda i: (bits >> i) & 1
        for i in range(6):
            put(8, i, bit(i))
        put(8, 7, bit(6)); put(8, 8, bit(7)); put(7, 8, bit(8))
        for i in range(9, 15):
            put(14 - i, 8, bit(i))
        for i in range(8):
            put(size - 1 - i, 8, bit(i))
        for i in range(8, 15):
            put(8, size - 15 + i, bit(i))
        put(8, size - 8, 1)

    format_bits(0)
    if v >= 7:
        rem = v
        for _ in range(12):
            rem = (rem << 1) ^ ((rem >> 11) * 0x1F25)
        bits = v << 12 | rem
        for i in range(18):
            a, b = size - 11 + i % 3, i // 3
            put(a, b, (bits >> i) & 1)
            put(b, a, (bits >> i) & 1)

    stream = [(w >> i) & 1 for w in _codewords(data, v) for i in range(7, -1, -1)]
    k, right = 0, size - 1
    while right >= 1:
        if right == 6:
            right = 5
        for vert in range(size):
            for j in range(2):
                x = right - j
                y = size - 1 - vert if (right + 1) & 2 == 0 else vert
                if not fixed[y][x] and k < len(stream):
                    grid[y][x] = bool(stream[k])
                    k += 1
        right -= 2

    def masked(m):
        return [[grid[y][x] ^ (not fixed[y][x] and MASKS[m](x, y)) for x in range(size)] for y in range(size)]

    best = None
    for m in range(8):
        format_bits(m)
        candidate = masked(m)
        score = _penalty(candidate, size)
        if best is None or score < best[0]:
            best = (score, candidate)
    return best[1]


def _penalty(g, size):
    score = 0
    for lines in (g, list(zip(*g))):
        for line in lines:
            s = "".join("1" if c else "0" for c in line)
            run = 1
            for i in range(1, size + 1):
                if i < size and s[i] == s[i - 1]:
                    run += 1
                else:
                    score += run - 2 if run >= 5 else 0
                    run = 1
            padded = "0000" + s + "0000"
            for i in range(len(padded) - 10):
                if padded[i:i + 11] in ("10111010000", "00001011101"):
                    score += 40
    for y in range(size - 1):
        for x in range(size - 1):
            if g[y][x] == g[y][x + 1] == g[y + 1][x] == g[y + 1][x + 1]:
                score += 3
    dark = sum(map(sum, g))
    return score + 10 * int(abs(dark * 20 - size * size * 10) / (size * size))


def svg(text, color="#0c1430"):
    g = matrix(text)
    n = len(g)
    path = "".join("M%d %dh1v1h-1z" % (x + 4, y + 4) for y in range(n) for x in range(n) if g[y][x])
    return ('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 %d %d" shape-rendering="crispEdges">'
            '<path fill="%s" d="%s"/></svg>') % (n + 8, n + 8, color, path)
