# gguf-peek

Build a small Python tool that inspects [GGUF](https://github.com/ggml-org/ggml/blob/master/docs/gguf.md) model files: a reader library and a command-line interface, with pytest coverage. Use only the standard library.

## Reader: `gguf_peek/reader.py`

`read_gguf(path) -> GGUFFile` parses the header, metadata and tensor infos. It does not load tensor data.

- `GGUFFile` has `version: int`, `metadata: dict[str, Any]` and `tensors: list[TensorInfo]`.
- `TensorInfo` has `name: str`, `shape: tuple[int, ...]` (dimensions in file order), `ggml_type: int`, `type_name: str`, `offset: int` (relative to the start of the tensor data section) and `n_bytes: int | None`.
- Support versions 2 and 3; raise `ValueError` for any other version or a file that does not start with the magic `GGUF`.
- All integers are little-endian. Metadata value types: 0 uint8, 1 int8, 2 uint16, 3 int16, 4 uint32, 5 int32, 6 float32, 7 bool, 8 string (uint64 length + UTF-8 bytes), 9 array (uint32 element type, uint64 count, elements), 10 uint64, 11 int64, 12 float64. Arrays become Python lists; unsigned values must stay unsigned.
- `type_name` is `F32` (0), `F16` (1), `Q8_0` (8) or `BF16` (30), and `TYPE_<n>` otherwise. `n_bytes` is 4, 2 and 2 bytes per element for F32, F16 and BF16; Q8_0 stores blocks of 32 elements in 34 bytes. Other types get `None`.

## CLI: `python -m gguf_peek FILE [--json]`

- Default output is human-readable: the version, each metadata key and value, and one line per tensor with name, shape, type and size.
- `--json` prints one JSON object: `{"version": 3, "metadata": {...}, "tensors": [{"name", "shape", "type", "n_bytes"}], "total_bytes": <sum of known n_bytes>}`.
- An unreadable or invalid file prints an error to stderr and exits with status 1.

## Tests

`tests/gguf_writer.py` writes small GGUF files for tests; use it rather than real model files. `pytest -q` must pass.
