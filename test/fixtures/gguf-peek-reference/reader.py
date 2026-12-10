# Reference solution for the gguf-peek fixture, used only by test/bench.test.ts to drive the harness.
import struct
from dataclasses import dataclass, field

_SCALAR = {0: "<B", 1: "<b", 2: "<H", 3: "<h", 4: "<I", 5: "<i", 6: "<f", 7: "<?", 10: "<Q", 11: "<q", 12: "<d"}
_NAMES = {0: "F32", 1: "F16", 8: "Q8_0", 30: "BF16"}


@dataclass
class TensorInfo:
    name: str
    shape: tuple
    ggml_type: int
    type_name: str
    offset: int
    n_bytes: "int | None"


@dataclass
class GGUFFile:
    version: int
    metadata: dict = field(default_factory=dict)
    tensors: list = field(default_factory=list)


def _n_bytes(t, n):
    return {0: 4 * n, 1: 2 * n, 30: 2 * n}.get(t, n // 32 * 34 if t == 8 else None)


def read_gguf(path):
    with open(path, "rb") as f:
        data = f.read()
    pos = 0

    def take(fmt):
        nonlocal pos
        v = struct.unpack_from(fmt, data, pos)[0]
        pos += struct.calcsize(fmt)
        return v

    def string():
        nonlocal pos
        n = take("<Q")
        s = data[pos : pos + n].decode("utf-8")
        pos += n
        return s

    def value(t):
        if t == 8:
            return string()
        if t == 9:
            sub, n = take("<I"), take("<Q")
            return [value(sub) for _ in range(n)]
        return take(_SCALAR[t])

    if data[:4] != b"GGUF":
        raise ValueError("not a GGUF file")
    pos = 4
    version = take("<I")
    if version not in (2, 3):
        raise ValueError(f"unsupported GGUF version {version}")
    n_tensors, n_kv = take("<Q"), take("<Q")
    out = GGUFFile(version)
    for _ in range(n_kv):
        k = string()
        out.metadata[k] = value(take("<I"))
    for _ in range(n_tensors):
        name = string()
        shape = tuple(take("<Q") for _ in range(take("<I")))
        t, off = take("<I"), take("<Q")
        n = 1
        for d in shape:
            n *= d
        out.tensors.append(TensorInfo(name, shape, t, _NAMES.get(t, f"TYPE_{t}"), off, _n_bytes(t, n)))
    return out
