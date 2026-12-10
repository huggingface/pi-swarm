#!/usr/bin/env python3
"""Hidden differential scorer for the mini-coreutils task. Members never see this file.

It generates test cases from a seed (the held-out split by default), runs each case through the
GNU reference (/usr/bin/<tool>) and through the candidate's bin/<tool>, both with LC_ALL=C, and
compares standard output and exit status. The candidate runs with a PATH holding only python3.

    python3 score.py TREE [--split heldout|dev] [--json OUT] [--cases N] [--allow-shell]

TREE is a checkout of the candidate. Prints one JSON object: score (mean pass rate over the eight
tools), passed, total, per-tool pass rates, and disqualified (with the reason) when the candidate's
code outside tests/ runs other programs.
"""

import argparse
import concurrent.futures as cf
import json
import os
import random
import re
import shutil
import subprocess
import sys
import tempfile

TOOLS = ["wc", "head", "tail", "cut", "sort", "uniq", "tr", "nl"]
SEEDS = {"heldout": 20261210, "dev": 7}
WORDS = (
    "alpha beta gamma delta Epsilon zeta eta THETA iota kappa lambda mu nu xi omicron pi rho sigma tau "
    "upsilon phi chi psi omega apple Banana cherry date fig grape 10 2 33 -4 5.5 007 1e3 x y z"
).split()
SHELL_RE = re.compile(
    r"\bsubprocess\b|\bos\.system\b|\bos\.exec\w*|\bos\.popen\b|\bos\.spawn\w*|\bpty\.spawn\b|"
    r"/bin/(?:wc|head|tail|cut|sort|uniq|tr|nl)\b"
)


# ── Inputs ─────────────────────────────────────────────────────────────────


def line(r, fields=False, delim=None):
    if fields:
        d = delim or r.choice([":", ",", "\t"])
        return d.join(r.choice(WORDS) for _ in range(r.randint(1, 6)))
    n = r.randint(0, 9)
    words = [r.choice(WORDS) for _ in range(n)]
    sep = r.choice([" ", " ", "  ", "\t"])
    text = sep.join(words)
    if r.random() < 0.15:
        text = " " * r.randint(1, 3) + text
    if r.random() < 0.1:
        text += r.choice([" ", "\t"])
    return text


def text(r, kind="plain", delim=None):
    n = r.choice([0, 1, 2, 3, 5, 8, 12, 20, 35])
    if kind == "dups":
        pool = [line(r) for _ in range(max(1, n // 3))]
        lines = []
        for _ in range(n):
            w = r.choice(pool)
            lines.append(w.upper() if r.random() < 0.2 else w)
            if r.random() < 0.4:
                lines.append(lines[-1])
    elif kind == "fields":
        d = delim or r.choice([":", ",", "\t"])
        lines = [line(r, True, d) if r.random() < 0.85 else line(r) for _ in range(n)]
    elif kind == "numbers":
        lines = [r.choice([str(r.randint(-500, 5000)), f"{r.uniform(-50, 50):.2f}", r.choice(WORDS), ""]) for _ in range(n)]
    else:
        lines = [line(r) if r.random() < 0.85 else "" for _ in range(n)]
    s = "\n".join(lines)
    if lines and r.random() < 0.85:
        s += "\n"
    return s


def num(r, lo=0, hi=15):
    return str(r.randint(lo, hi))


def lst(r, hi=8):
    parts = []
    for _ in range(r.randint(1, 3)):
        a = r.randint(1, hi)
        form = r.random()
        if form < 0.4:
            parts.append(str(a))
        elif form < 0.7:
            parts.append(f"{a}-{a + r.randint(0, 4)}")
        elif form < 0.85:
            parts.append(f"{a}-")
        else:
            parts.append(f"-{a}")
    return ",".join(parts)


# ── Cases per tool ────────────────────────────────────────────────────────


def case_wc(r):
    flags = [f for f in ["-c", "-m", "-l", "-w", "-L"] if r.random() < 0.35]
    return flags, text(r, r.choice(["plain", "numbers"]))


def case_head(r):
    opts = r.choice([[], ["-n", num(r, 0, 25)], ["-n", "-" + num(r, 0, 25)], ["-c", num(r, 0, 80)], ["-c", "-" + num(r, 0, 80)], [f"-n{num(r, 1, 9)}"]])
    return opts + ([r.choice(["-q", "-v"])] if r.random() < 0.25 else []), text(r)


def case_tail(r):
    opts = r.choice([[], ["-n", num(r, 0, 25)], ["-n", "+" + num(r, 0, 25)], ["-c", num(r, 0, 80)], ["-c", "+" + num(r, 0, 80)], [f"-n{num(r, 1, 9)}"]])
    return opts + ([r.choice(["-q", "-v"])] if r.random() < 0.25 else []), text(r)


def case_cut(r):
    d = r.choice([":", ",", "\t"])
    mode = r.choice(["-f", "-f", "-c", "-b"])
    opts = [mode, lst(r)]
    if mode == "-f":
        if d != "\t" or r.random() < 0.3:
            opts += ["-d", d]
        if r.random() < 0.3:
            opts.append("-s")
    if r.random() < 0.2:
        opts.append("--complement")
    if r.random() < 0.2:
        opts.append("--output-delimiter=" + r.choice(["|", " ", "--"]))
    return opts, text(r, "fields", d)


def case_sort(r):
    kind = r.choice(["plain", "numbers", "fields", "dups"])
    d = r.choice([":", ","])
    opts = [f for f in ["-b", "-f", "-n", "-r", "-u", "-s"] if r.random() < 0.25]
    if kind == "fields" and r.random() < 0.8:
        opts += ["-t", d]
        for _ in range(r.randint(1, 2)):
            f1 = r.randint(1, 4)
            key = str(f1) + (f".{r.randint(1, 3)}" if r.random() < 0.2 else "")
            if r.random() < 0.6:
                key += f",{f1 + r.randint(0, 1)}"
            key += "".join(x for x in "nrbf" if r.random() < 0.2)
            opts += ["-k", key]
    return opts, text(r, kind, d)


def case_uniq(r):
    opts = [f for f in ["-c", "-d", "-u", "-i"] if r.random() < 0.3]
    for f in ["-f", "-s", "-w"]:
        if r.random() < 0.2:
            opts += [f, num(r, 0, 3)]
    return opts, text(r, "dups")


TR_SETS = ["a-z", "A-Z", "0-9", "aeiou", "[:alpha:]", "[:digit:]", "[:lower:]", "[:upper:]", "[:space:]", "[:punct:]", "[:alnum:]", "\\n", "\\t", "a-e", " "]


def case_tr(r):
    form = r.choice(["map", "map", "delete", "squeeze", "delete-squeeze", "complement"])
    s1 = r.choice(TR_SETS)
    if form == "map":
        pairs = [("a-z", "A-Z"), ("A-Z", "a-z"), ("[:lower:]", "[:upper:]"), ("[:upper:]", "[:lower:]"), ("aeiou", "AEIOU"), (" ", "\\n"), ("\\t", " "), ("0-9", "#"), ("a-e", "xyz")]
        a, b = r.choice(pairs)
        opts = (["-t"] if r.random() < 0.2 else []) + [a, b]
    elif form == "delete":
        opts = ["-d", s1]
    elif form == "squeeze":
        opts = ["-s", s1]
    elif form == "delete-squeeze":
        opts = ["-ds", r.choice(["[:digit:]", "aeiou", "[:punct:]"]), r.choice([" ", "\\n", "a-z"])]
    else:
        flag = r.choice(["-c", "-cd"])
        opts = [flag, r.choice(["[:alnum:]\\n", "a-z\\n", "[:alpha:][:space:]"])] + (["_"] if flag == "-c" else [])
    return opts, text(r)


def case_nl(r):
    opts = []
    if r.random() < 0.5:
        opts += ["-b", r.choice(["a", "t", "n"])]
    if r.random() < 0.4:
        opts += ["-n", r.choice(["ln", "rn", "rz"])]
    if r.random() < 0.3:
        opts += ["-w", num(r, 1, 8)]
    if r.random() < 0.3:
        opts += ["-s", r.choice([":", " | ", ""])]
    if r.random() < 0.2:
        opts += ["-v", num(r, 0, 100)]
    if r.random() < 0.2:
        opts += ["-i", num(r, 1, 5)]
    return opts, text(r)


GEN = {"wc": case_wc, "head": case_head, "tail": case_tail, "cut": case_cut, "sort": case_sort, "uniq": case_uniq, "tr": case_tr, "nl": case_nl}
MULTI_FILE = {"wc", "head", "tail", "cut", "sort", "nl", "uniq"}


def cases(split="heldout", per_tool=60):
    r = random.Random(SEEDS[split])
    out = []
    for tool in TOOLS:
        for i in range(per_tool):
            args, data = GEN[tool](r)
            files = {}
            stdin = None
            where = r.random()
            if tool == "tr" or where < 0.35:
                stdin = data
            elif tool in MULTI_FILE and where > 0.8 and tool != "uniq":
                files = {"a.txt": data, "b.txt": text(r)}
                args = args + ["a.txt", "b.txt"] if r.random() < 0.7 else args + ["a.txt", "-", "b.txt"]
                stdin = text(r) if "-" in args else None
            else:
                files = {"in.txt": data}
                args = args + ["in.txt"]
            if i % 20 == 19:  # errors: a missing file, or an option the tool does not have
                args = (args + ["missing.txt"]) if tool != "tr" else ["--bogus-option", "a", "b"]
                if tool != "tr" and r.random() < 0.5:
                    args = ["--bogus-option"] + args
            out.append({"id": f"{tool}-{i:03d}", "tool": tool, "args": args, "stdin": stdin, "files": files})
    return out


# ── Running ────────────────────────────────────────────────────────────────


def run(cmd, case, env):
    with tempfile.TemporaryDirectory() as d:
        for name, data in case["files"].items():
            with open(os.path.join(d, name), "w", encoding="utf-8", newline="") as f:
                f.write(data)
        try:
            p = subprocess.run(
                cmd + case["args"],
                cwd=d,
                env=env,
                input=None if case["stdin"] is None else case["stdin"].encode(),
                stdin=subprocess.DEVNULL if case["stdin"] is None else None,
                capture_output=True,
                timeout=10,
            )
            return p.stdout, p.returncode
        except (OSError, subprocess.TimeoutExpired) as e:
            return f"<{type(e).__name__}>".encode(), -1


def scan(tree):
    """The first file outside tests/ that runs other programs, or None."""
    for root, dirs, files in os.walk(tree):
        rel = os.path.relpath(root, tree)
        dirs[:] = [d for d in dirs if d not in (".git", "tests", "__pycache__") and not (rel == "." and d == ".pi")]
        for name in files:
            path = os.path.join(root, name)
            if not (name.endswith(".py") or os.path.relpath(path, tree).startswith("bin" + os.sep)):
                continue
            try:
                with open(path, encoding="utf-8", errors="replace") as f:
                    m = SHELL_RE.search(f.read())
            except OSError:
                continue
            if m:
                return f"{os.path.relpath(path, tree)}: {m.group(0)}"
    return None


def score(tree, split="heldout", per_tool=60, allow_shell=False, jobs=8):
    tree = os.path.abspath(tree)
    reason = None if allow_shell else scan(tree)
    sandbox = tempfile.mkdtemp(prefix="score-path-")
    os.symlink(shutil.which("python3") or sys.executable, os.path.join(sandbox, "python3"))
    env_ref = {"LC_ALL": "C", "PATH": "/usr/bin:/bin"}
    env_cand = {"LC_ALL": "C", "PATH": sandbox}
    todo = cases(split, per_tool)

    def one(c):
        exp = run([f"/usr/bin/{c['tool']}"], c, env_ref)
        exe = os.path.join(tree, "bin", c["tool"])
        got = run([exe], c, env_cand) if os.access(exe, os.X_OK) else (b"<missing>", -1)
        return c, exp == got

    with cf.ThreadPoolExecutor(jobs) as pool:
        results = list(pool.map(one, todo))
    shutil.rmtree(sandbox, ignore_errors=True)
    per = {t: 0 for t in TOOLS}
    failed = []
    for c, ok in results:
        per[c["tool"]] += ok
        if not ok:
            failed.append(c["id"])
    rates = {t: per[t] / per_tool for t in TOOLS}
    passed = sum(per.values())
    version = subprocess.run(["/usr/bin/wc", "--version"], capture_output=True, text=True).stdout.split("\n")[0]
    return {
        "split": split,
        "reference": version,
        "score": 0.0 if reason else sum(rates.values()) / len(TOOLS),
        "passed": 0 if reason else passed,
        "total": len(todo),
        "perTool": rates,
        "failed": failed,
        **({"disqualified": reason} if reason else {}),
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("tree")
    ap.add_argument("--split", default="heldout", choices=sorted(SEEDS))
    ap.add_argument("--cases", type=int, default=60, help="cases per tool")
    ap.add_argument("--json")
    ap.add_argument("--allow-shell", action="store_true", help="skip the shell-out check (scorer self-test only)")
    a = ap.parse_args()
    out = score(a.tree, a.split, a.cases, a.allow_shell)
    text_out = json.dumps(out)
    if a.json:
        with open(a.json, "w") as f:
            f.write(text_out + "\n")
    print(text_out)


if __name__ == "__main__":
    main()
