import sys, struct, zlib
def check(path, fix=False):
    b = bytearray(open(path, 'rb').read())
    sig = b'\xef\xbe\xad\xdeNullsoftInst'
    pos = None
    for off in range(0, len(b), 512):
        if b[off + 4:off + 20] == sig: pos = off; break
    if pos is None: return 'no header'
    total = struct.unpack('<I', b[pos + 24:pos + 28])[0]
    end = pos + total - 4
    crc = zlib.crc32(bytes(b[512:end])) & 0xffffffff
    stored = struct.unpack('<I', b[end:end + 4])[0]
    if fix and crc != stored:
        b[end:end + 4] = struct.pack('<I', crc)
        open(path, 'wb').write(b)
        return f'fixed {stored:#x} -> {crc:#x}'
    return f'header@{pos} len={total} filelen={len(b)} stored={stored:#x} computed={crc:#x} {"OK" if crc == stored else "BAD"}'
for p in sys.argv[1:]:
    fix = p.startswith('fix:')
    print(p, check(p[4:] if fix else p, fix))
