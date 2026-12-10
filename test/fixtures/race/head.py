#!/usr/bin/env python3
# A partial `head` for the race harness test: default and -n N only.
import sys

args = sys.argv[1:]
n = 10
if len(args) >= 2 and args[0] == "-n" and args[1].isdigit():
    n, args = int(args[1]), args[2:]
data = open(args[0], "rb").read() if args else sys.stdin.buffer.read()
sys.stdout.buffer.write(b"".join(data.splitlines(keepends=True)[:n]))
