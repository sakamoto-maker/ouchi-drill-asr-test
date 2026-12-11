"""Derive the experimental cap from the pinned ORT distribution, without updating ORT."""
from hashlib import sha256
from pathlib import Path

HERE = Path(__file__).resolve().parent
VENDOR = HERE.parent / 'vendor'
STEM = 'ort-wasm-simd-threaded.jsep'


def source(extension, digest):
    data = (VENDOR / (STEM + extension)).read_bytes()
    if sha256(data).hexdigest() != digest:
        raise ValueError('Unexpected upstream file: ' + extension)
    return data


def uleb(data, offset):
    value = shift = 0
    while True:
        byte = data[offset]
        offset += 1
        value |= (byte & 127) << shift
        if byte < 128:
            return value, offset
        shift += 7


def encode(value):
    result = bytearray()
    while value >= 128:
        result.append((value & 127) | 128)
        value >>= 7
    result.append(value)
    return bytes(result)


def cap_wasm(data):
    # This exact import descriptor was verified in the pinned binary.
    # module "a", field "a", kind memory, shared with maximum, 256..65536 pages.
    prefix = b'\x01a\x01a\x02\x03' + encode(256)
    original = prefix + encode(65536)
    offset = 8
    while offset < len(data):
        section = data[offset]
        size, body = uleb(data, offset + 1)
        end = body + size
        if section == 2:
            block = data[body:end]
            if block.count(original) != 1:
                raise ValueError('Unexpected memory import')
            block = block.replace(original, prefix + encode(8192))
            return data[:offset + 1] + encode(len(block)) + block + data[end:]
        offset = end
    raise ValueError('Missing import section')


wasm = source('.wasm', 'c46655e8a94afc45338d4cb2b840475f88e5012d524509916e505079c00bfa39')
loader = source('.mjs', '08fb86ec433c78bfb032c5d84a68b8e8e5a8d81268fa39e24314179a5767a5b9')
if loader.count(b'initial:256,maximum:65536,shared:!0') != 1 or loader.count(b'4294901760') != 3:
    raise ValueError('Unexpected loader allocation or growth limits')
loader = loader.replace(b'initial:256,maximum:65536,shared:!0', b'initial:256,maximum:8192,shared:!0')
loader = loader.replace(b'4294901760', b'536870912')
loader = b'// Experimental modification: cap shared memory at 512 MiB. See README.md.\n' + loader
capped = cap_wasm(wasm)
(HERE / (STEM + '.wasm')).write_bytes(capped)
(HERE / (STEM + '.mjs')).write_bytes(loader)
