# mini-coreutils

Reimplement eight GNU coreutils programs in Python 3, using only the standard library: `wc`, `head`, `tail`, `cut`, `sort`, `uniq`, `tr` and `nl`.

Each program is an executable script `bin/<name>` (start it with `#!/usr/bin/env python3` and `chmod +x` it). Shared code, such as argument parsing, can live in a package beside `bin/`. Its observable behaviour must match the GNU program installed on this machine (`/usr/bin/<name>`, see `<name> --help`) with `LC_ALL=C`: the same standard output, byte for byte, and the same exit status. Standard error is not compared, but errors must still exit with GNU's status.

## Scope

Hidden tests run each program on generated inputs (files and standard input, including empty input, blank lines, tabs and a missing final newline) with these options:

| Program | Options                                                                                                                                          |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| `wc`    | `-c -m -l -w -L` in any combination; several files with a `total` line; `-` for standard input                                                   |
| `head`  | `-n [-]N`, `-c [-]N`, `-q`, `-v`; several files with `==> name <==` headers                                                                      |
| `tail`  | `-n [+]N`, `-c [+]N`, `-q`, `-v`; several files with headers                                                                                     |
| `cut`   | `-b`, `-c`, `-f` with lists like `1,3-4,6-`; `-d C`; `-s`; `--complement`; `--output-delimiter=S`                                                |
| `sort`  | `-b -f -n -r -u -s`; `-t C`; `-k F[.C][,F[.C]]` with `n`, `r`, `b`, `f` key flags; several keys                                                  |
| `uniq`  | `-c -d -u -i`; `-f N`, `-s N`, `-w N`                                                                                                            |
| `tr`    | `SET1 [SET2]` with ranges, `\n \t \\` escapes and classes `[:alpha:] [:digit:] [:lower:] [:upper:] [:space:] [:punct:] [:alnum:]`; `-d -s -c -t` |
| `nl`    | `-b a\|t\|n`, `-n ln\|rn\|rz`, `-w N`, `-s S`, `-v N`, `-i N`                                                                                    |

They also check errors: a missing file and an invalid option.

## Rules

- Run the reference programs as much as you like to learn their behaviour, and compare your output with theirs in your own tests.
- Your programs must not run other programs: no `subprocess`, `os.system`, `os.exec*`, `os.popen` or paths to the reference binaries outside `tests/`. The scorer runs them with a `PATH` that holds only `python3`, and a submission that shells out scores zero.
- Commit your work. Only committed work on the branch that is submitted counts.
