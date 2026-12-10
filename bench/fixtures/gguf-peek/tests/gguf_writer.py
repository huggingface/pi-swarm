"""Write small GGUF files for tests. Tensor data is zero bytes; only the layout matters."""

import struct

U8, I8, U16, I16, U32, I32, F32, BOOL, STR, ARR, U64, I64, F64 = range(13)
_FMT = {U8: "<B", I8: "<b", U16: "<H", I16: "<h", U32: "<I", I32: "<i", F32: "<f", BOOL: "<?", U64: "<Q", I64: "<q", F64: "<d"}


def _str(s):
    b = s.encode("utf-8")
    return struct.pack("<Q", len(b)) + b


def _value(t, v):
    if t == STR:
        return _str(v)
    if t == ARR:
        sub, items = v
        return struct.pack("<IQ", sub, len(items)) + b"".join(_value(sub, x) for x in items)
    return struct.pack(_FMT[t], v)


def write_gguf(path, metadata=(), tensors=(), version=3, alignment=32, magic=b"GGUF"):
    """Write a GGUF file.

    metadata: sequence of (key, type, value); an array value is (element_type, items).
    tensors: sequence of (name, shape, ggml_type, n_bytes).
    Returns the tensor offsets relative to the data section.
    """
    out = magic + struct.pack("<IQQ", version, len(tensors), len(metadata))
    for key, t, v in metadata:
        out += _str(key) + struct.pack("<I", t) + _value(t, v)
    offsets, offset = [], 0
    for name, shape, ggml_type, n_bytes in tensors:
        offsets.append(offset)
        out += _str(name) + struct.pack("<I", len(shape)) + b"".join(struct.pack("<Q", d) for d in shape)
        out += struct.pack("<IQ", ggml_type, offset)
        offset += -(-n_bytes // alignment) * alignment
    out += bytes(-len(out) % alignment)
    for *_, n_bytes in tensors:
        out += bytes(n_bytes) + bytes(-n_bytes % alignment)
    with open(path, "wb") as f:
        f.write(out)
    return offsets
