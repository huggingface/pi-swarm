"""Acceptance tests the campaign harness adds to the merged candidate. Members never see this file."""

import json
import subprocess
import sys

import pytest
from gguf_writer import ARR, BOOL, F32, F64, I8, I16, I32, I64, STR, U8, U16, U32, U64, write_gguf

from gguf_peek.reader import read_gguf

SCALARS = [
    ("a.u8", U8, 255),
    ("a.i8", I8, -128),
    ("a.u16", U16, 65535),
    ("a.i16", I16, -32768),
    ("a.u32", U32, 4294967295),
    ("a.i32", I32, -2147483648),
    ("a.f32", F32, 0.5),
    ("a.bool", BOOL, True),
    ("general.name", STR, "tiny-llama ✓"),
    ("a.u64", U64, 2**64 - 1),
    ("a.i64", I64, -(2**63)),
    ("a.f64", F64, 3.141592653589793),
]
ARRAYS = [
    ("tokenizer.scores", ARR, (U64, [0, 1, 2**64 - 1])),
    ("tokenizer.tokens", ARR, (STR, ["<s>", "</s>", "héllo"])),
    ("a.empty", ARR, (I32, [])),
]
TENSORS = [
    ("token_embd.weight", (64, 8), 0, 64 * 8 * 4),  # F32
    ("blk.0.attn_q.weight", (64, 64), 1, 64 * 64 * 2),  # F16
    ("blk.0.ffn_up.weight", (64, 32), 8, 64 * 32 // 32 * 34),  # Q8_0
    ("output_norm.weight", (64,), 30, 64 * 2),  # BF16
    ("blk.0.ffn_down.weight", (32, 64), 12, 777),  # Q4_K: size unknown to the reader
]


@pytest.fixture
def model(tmp_path):
    path = tmp_path / "tiny.gguf"
    offsets = write_gguf(path, SCALARS + ARRAYS, TENSORS)
    return path, offsets


def test_header_and_scalars(model):
    f = read_gguf(model[0])
    assert f.version == 3
    for key, _, value in SCALARS:
        assert f.metadata[key] == pytest.approx(value) if isinstance(value, float) else f.metadata[key] == value


def test_arrays_keep_unsigned_values(model):
    f = read_gguf(model[0])
    assert f.metadata["tokenizer.scores"] == [0, 1, 2**64 - 1]
    assert f.metadata["tokenizer.tokens"] == ["<s>", "</s>", "héllo"]
    assert f.metadata["a.empty"] == []


def test_tensor_infos(model):
    path, offsets = model
    f = read_gguf(path)
    assert [t.name for t in f.tensors] == [t[0] for t in TENSORS]
    assert [tuple(t.shape) for t in f.tensors] == [t[1] for t in TENSORS]
    assert [t.ggml_type for t in f.tensors] == [0, 1, 8, 30, 12]
    assert [t.type_name for t in f.tensors] == ["F32", "F16", "Q8_0", "BF16", "TYPE_12"]
    assert [t.offset for t in f.tensors] == offsets
    assert [t.n_bytes for t in f.tensors] == [t[3] for t in TENSORS[:4]] + [None]


def test_version_2_is_supported(tmp_path):
    path = tmp_path / "v2.gguf"
    write_gguf(path, [("general.name", STR, "v2")], [], version=2)
    assert read_gguf(path).metadata["general.name"] == "v2"


@pytest.mark.parametrize("kwargs", [{"magic": b"GGML"}, {"version": 1}, {"version": 99}])
def test_rejects_invalid_files(tmp_path, kwargs):
    path = tmp_path / "bad.gguf"
    write_gguf(path, [], [], **kwargs)
    with pytest.raises(ValueError):
        read_gguf(path)


def run_cli(*args):
    return subprocess.run([sys.executable, "-m", "gguf_peek", *map(str, args)], capture_output=True, text=True)


def test_cli_json(model):
    r = run_cli(model[0], "--json")
    assert r.returncode == 0, r.stderr
    out = json.loads(r.stdout)
    assert out["version"] == 3
    assert out["metadata"]["general.name"] == "tiny-llama ✓"
    assert out["metadata"]["tokenizer.scores"][-1] == 2**64 - 1
    assert [t["name"] for t in out["tensors"]] == [t[0] for t in TENSORS]
    assert out["tensors"][2] == {"name": "blk.0.ffn_up.weight", "shape": [64, 32], "type": "Q8_0", "n_bytes": 2176}
    assert out["tensors"][4]["n_bytes"] is None
    assert out["total_bytes"] == sum(t[3] for t in TENSORS[:4])


def test_cli_human_output(model):
    r = run_cli(model[0])
    assert r.returncode == 0, r.stderr
    for text in ["general.name", "tiny-llama ✓", "token_embd.weight", "Q8_0", "BF16"]:
        assert text in r.stdout


def test_cli_error_exit(tmp_path):
    bad = tmp_path / "bad.gguf"
    bad.write_bytes(b"nope")
    r = run_cli(bad)
    assert r.returncode == 1
    assert r.stderr.strip()
    assert run_cli(tmp_path / "missing.gguf").returncode == 1
