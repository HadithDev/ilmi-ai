#!/usr/bin/env python3
"""Fail the build if a dependency could come from somewhere other than the npm registry,
could run code at install time, or is a known-malicious package.

Two modes:

  supply-chain-guard.py              check lockfiles, package.json files and registry config
  supply-chain-guard.py --osv F.json fail on any MAL-* advisory in an OSV-Scanner JSON report

Why each rule exists:

  * Lockfile sources. A dependency resolved from a git URL, a tarball URL or a
    second registry skips the integrity hash npm checks, so whoever controls that
    URL can change the code under an unchanged lockfile. Every package here
    (measured 2026-12-12) resolves from registry.npmjs.org, so the rule costs
    nothing today and turns a quiet change of source into a red build.
  * Install hooks in OUR package.json files. `node init &&` was hooked onto
    package scripts by the 2026-12 implant (see implant-guard.py). None of the
    repositories has a preinstall/install/postinstall script today; a new one is
    exactly what an attacker would add, so it has to be justified in review.
  * MAL-* advisories. OSV publishes the OpenSSF malicious-packages feed as MAL-*
    ids: packages that ARE malware, not packages with a bug. There is no
    acceptable version of these, so unlike ordinary CVEs they are never
    baselined and never ignored.

Pure stdlib and reads files only: it must never execute anything from the repo.
Do not weaken a rule to get a build green. Find out what tripped it first.
"""
import json, re, subprocess, sys

REGISTRY = 'https://registry.npmjs.org/'
INSTALL_HOOKS = ('preinstall', 'install', 'postinstall')
# A dependency spec that is not a semver range or a workspace/alias reference.
REMOTE_SPEC = re.compile(r'^(git\+|git:|github:|gitlab:|bitbucket:|https?:|file:|ssh:)|^[\w.-]+/[\w.-]+(#.*)?$')
DEP_FIELDS = ('dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies', 'overrides', 'resolutions')

def tracked():
    out = subprocess.run(['git', 'ls-files', '-z'], capture_output=True, check=True).stdout
    return [p.decode() for p in out.split(b'\0') if p]

def check_package_lock(path, bad):
    data = json.load(open(path, encoding='utf-8'))
    for key, pkg in (data.get('packages') or {}).items():
        if not key:
            continue  # the project itself
        resolved = pkg.get('resolved')
        version = str(pkg.get('version', ''))
        if REMOTE_SPEC.match(version):
            bad.append((path, f'{key} is installed from {version}, not the npm registry'))
        if resolved is None:
            continue  # bundled inside its parent's tarball, or a workspace link
        if not resolved.startswith(REGISTRY):
            bad.append((path, f'{key} resolves from {resolved}'))
        elif not pkg.get('integrity'):
            bad.append((path, f'{key} has no integrity hash'))

def check_bun_lock(path, bad):
    text = open(path, encoding='utf-8').read()
    # Package entries look like:  "name": ["name@1.2.3", "", {...}, "sha512-..."]
    # The second field is the registry; "" means the default (npm).
    for spec, registry in re.findall(r'^\s+"[^"]+": \["([^"]+)", "([^"]*)"', text, re.M):
        ref = spec.rsplit('@', 1)[-1] if not spec.startswith('@') or spec.count('@') > 1 else ''
        if ref.startswith(('workspace:', 'link:')):
            continue
        if registry not in ('', REGISTRY, REGISTRY.rstrip('/')):
            bad.append((path, f'{spec} resolves from registry {registry}'))
        if REMOTE_SPEC.match(ref):
            bad.append((path, f'{spec} is installed from {ref}, not the npm registry'))

def check_package_json(path, bad):
    data = json.load(open(path, encoding='utf-8'))
    for hook in INSTALL_HOOKS:
        if hook in (data.get('scripts') or {}):
            bad.append((path, f'a "{hook}" script runs code on every install: {data["scripts"][hook]!r}'))
    for field in DEP_FIELDS:
        for name, spec in (data.get(field) or {}).items():
            if isinstance(spec, str) and REMOTE_SPEC.match(spec) and not spec.startswith(('workspace:', 'npm:')):
                bad.append((path, f'{field}.{name} = {spec!r} is not from the npm registry'))

def check_registry_config(path, bad):
    for line in open(path, encoding='utf-8'):
        m = re.search(r'registry\s*=\s*["\']?([^"\'\s]+)', line)
        if m and not m.group(1).startswith(REGISTRY.rstrip('/')):
            bad.append((path, f'points npm at another registry: {m.group(1)}'))

def scan_tree():
    bad = []
    for p in tracked():
        name = p.rsplit('/', 1)[-1]
        if '/node_modules/' in f'/{p}':
            continue
        try:
            if name == 'package-lock.json':
                check_package_lock(p, bad)
            elif name == 'bun.lock':
                check_bun_lock(p, bad)
            elif name == 'package.json':
                check_package_json(p, bad)
            elif name in ('.npmrc', 'bunfig.toml', '.yarnrc', '.yarnrc.yml'):
                check_registry_config(p, bad)
        except (ValueError, OSError) as e:
            bad.append((p, f'could not be parsed ({e}); a lockfile we cannot read is one we cannot vouch for'))
    return bad, 'supply-chain guard'

def scan_osv(report):
    bad = []
    data = json.load(open(report, encoding='utf-8'))
    for result in data.get('results') or []:
        src = result.get('source', {}).get('path', '?')
        for pkg in result.get('packages') or []:
            p = pkg.get('package', {})
            for v in pkg.get('vulnerabilities') or []:
                ids = [v.get('id', '')] + list(v.get('aliases') or [])
                if any(i.startswith('MAL-') for i in ids):
                    bad.append((src, f'{p.get("name")}@{p.get("version")} is a known-malicious package ({v.get("id")})'))
    return bad, 'malicious-package check'

def main():
    if len(sys.argv) == 3 and sys.argv[1] == '--osv':
        bad, label = scan_osv(sys.argv[2])
    elif len(sys.argv) == 1:
        bad, label = scan_tree()
    else:
        sys.exit(__doc__)
    for path, why in bad:
        print(f'::error file={path}::{label}: {why}')
    if bad:
        print(f'\n{len(bad)} problem(s). Do not install or build this tree until each is explained.')
        sys.exit(1)
    print(f'{label}: clean')

if __name__ == '__main__':
    main()
