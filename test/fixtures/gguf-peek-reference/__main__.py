# Reference solution for the gguf-peek fixture, used only by test/bench.test.ts to drive the harness.
import json, sys
from .reader import read_gguf

def main(argv):
    if not argv:
        print("usage: gguf_peek FILE [--json]", file=sys.stderr); return 1
    try:
        f = read_gguf(argv[0])
    except (OSError, ValueError, Exception) as e:
        print(f"error: {e}", file=sys.stderr); return 1
    if "--json" in argv:
        ts = [{"name": t.name, "shape": list(t.shape), "type": t.type_name, "n_bytes": t.n_bytes} for t in f.tensors]
        print(json.dumps({"version": f.version, "metadata": f.metadata, "tensors": ts, "total_bytes": sum(t["n_bytes"] or 0 for t in ts)}, ensure_ascii=False))
    else:
        print(f"version: {f.version}")
        for k, v in f.metadata.items(): print(f"  {k} = {v}")
        for t in f.tensors: print(f"  {t.name}  {list(t.shape)}  {t.type_name}  {t.n_bytes}")
    return 0

sys.exit(main(sys.argv[1:]))
