#!/usr/bin/env python3
"""Fail the build if the `init` loader implant (found 2026-12-10) is in the tree.

The implant came back after being removed once, because an infected machine
amends its latest commit and force-pushes. Every shape it has taken in these
repositories is checked here:

  * a file named `init`, run by `node init && ...` prefixed on package scripts
  * an obfuscated payload appended to a real file (app.js, babel.config.js,
    vite.config.mjs, .eslintrc.js, a .ts script) after a long run of spaces,
    so it sits off-screen to the right in an editor and in a GitHub diff
  * JavaScript disguised as a font (public/fonts/fa-solid-700.otf, .ttf, .orc)
  * a .vscode/tasks.json that runs it on folder open, plus the settings.json
    that switches automatic tasks on

Pure stdlib and reads files only: it must never execute anything from the repo.
Do not weaken a rule to get a build green. Find out what tripped it first.
"""
import os, re, subprocess, sys

PAD = re.compile(rb'[ \t]{100,}(?=\S)')
OBF = re.compile(rb'parseInt\(0x')
NODE_INIT = re.compile(rb'node\s+(?:\./)?init\b')
# The C2 is resolved through an Ethereum contract read via these APIs.
MARKERS = [bytes.fromhex(h) for h in (
    '657468706c6f726572',              # ethplorer
    '7075626c69636e6f6465',            # publicnode
    '6148523063484d364c79396863476b755a5852',  # base64 prefix of https://api.eth
)]
FONT_EXT = (b'.ttf', b'.otf', b'.woff', b'.woff2', b'.orc', b'.eot')
SELF = os.path.relpath(os.path.abspath(__file__)).encode()

def files():
    out = subprocess.run(['git', 'ls-files', '-z'], capture_output=True, check=True).stdout
    return [p for p in out.split(b'\0') if p]

def check(path, data):
    name = path.rsplit(b'/', 1)[-1]
    if name == b'init':
        return 'a file named init (the loader)'
    binary = b'\0' in data[:8000]
    if name.lower().endswith(FONT_EXT) and not binary:
        return 'a "font" that is actually text (disguised script)'
    if binary:
        return None
    if path.startswith(b'.vscode/') or b'/.vscode/' in path:
        if b'folderOpen' in data:
            return 'a VS Code task that runs on folder open'
        if b'allowAutomaticTasks' in data:
            return 'VS Code automatic tasks switched on'
    if name == b'package.json' and NODE_INIT.search(data):
        return 'a package script that runs `node init`'
    for line in data.split(b'\n'):
        if PAD.search(line):
            return 'code hidden after a long run of whitespace'
    if len(OBF.findall(data)) > 10:
        return 'obfuscated JavaScript (javascript-obfuscator output)'
    for m in MARKERS:
        if m in data:
            return 'a known command-and-control marker'
    return None

def main():
    bad = []
    for p in files():
        if p == SELF or not os.path.isfile(p):
            continue
        if os.path.getsize(p) > 20_000_000:
            continue
        with open(p, 'rb') as f:
            why = check(p, f.read())
        if why:
            bad.append((p.decode(errors='replace'), why))
    for p, why in bad:
        print(f'::error file={p}::implant guard: {why}')
    if bad:
        print(f'\n{len(bad)} file(s) match the init-loader implant. Do not run npm/bun/node here.')
        sys.exit(1)
    print('implant guard: clean')

if __name__ == '__main__':
    main()
