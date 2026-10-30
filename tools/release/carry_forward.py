#!/usr/bin/env python3
"""Read-only carry-forward audit. Changes block by default; --strict-changed is a compatibility alias.

Approval v2: {path, baselineSha256, candidateSha256, reason,
 evidence: {kind, id, path, sha256}}. Evidence paths resolve relative to the policy file.
Missing files require candidateSha256:null and kind:Owner, including policy exclusions.
Both inputs must be nonempty and share at least one evaluated baseline path.
Evidence bytes and identity are verified; semantic approval remains a reviewer responsibility.
No Git clean/commit, runtime, installation or release acceptance is implied.
"""
import argparse, fnmatch, hashlib, json, os, re, sys

HASH = re.compile(r'^[a-f0-9]{64}$')
PLACEHOLDER = re.compile(r'\b(todo|tbd|fixme|placeholder|lorem|reason here|some reason)\b', re.I)

def sha256_file(p, buf=1 << 20):
    h = hashlib.sha256()
    with open(p, 'rb') as f:
        for b in iter(lambda: f.read(buf), b''):
            h.update(b)
    return h.hexdigest()

def relative_path(p):
    if not isinstance(p, str) or not p or '\\' in p or ':' in p or '\0' in p or any(x in ('', '.', '..') for x in p.split('/')):
        raise ValueError('invalid relative path')
    return p

def walk_error(error):
    raise error

def strict_object(pairs):
    result = {}
    for key, value in pairs:
        if key in result:
            raise ValueError('duplicate JSON key')
        result[key] = value
    return result

def load_side(src, strip_prefix=''):
    files = {}
    def add(p, sha):
        if strip_prefix and p.startswith(strip_prefix):
            p = p[len(strip_prefix):]
        relative_path(p)
        if p in files or not isinstance(sha, str) or not HASH.fullmatch(sha):
            raise ValueError('duplicate path or invalid SHA256')
        files[p] = sha
    if os.path.isdir(src):
        for root, dirs, names in os.walk(src, onerror=walk_error):
            dirs[:] = [d for d in dirs if d != '.git']
            links = [d for d in dirs if os.path.islink(os.path.join(root, d))]
            dirs[:] = [d for d in dirs if d not in links]
            for n in names + links:
                full = os.path.join(root, n)
                if os.path.islink(full):
                    # Link identity is not destination-content or package-hygiene acceptance.
                    digest = hashlib.sha256(b'symlink\0' + os.fsencode(os.readlink(full))).hexdigest()
                elif os.path.isfile(full):
                    digest = sha256_file(full)
                else:
                    raise ValueError('unsupported filesystem entry')
                add(os.path.relpath(full, src).replace(os.sep, '/'), digest)
    else:
        with open(src, encoding='utf-8') as f:
            data = json.load(f, object_pairs_hook=strict_object)
        if isinstance(data, dict) and 'files' in data:
            data = data['files']
        if isinstance(data, dict):
            for p, sha in data.items():
                add(p, sha)
        elif isinstance(data, list):
            for row in data:
                add(row.get('path') or row.get('relativePath') or row.get('file'),
                    row.get('sha256') or row.get('sha') or row.get('digest'))
        else:
            raise ValueError('unrecognised manifest shape')
    return files

def matches(path, patterns):
    return any(fnmatch.fnmatch(path, p) for p in patterns)

def get_key(obj, dotted):
    for part in dotted.split('.'):
        obj = obj[part] if isinstance(obj, dict) else obj[int(part)]
    return obj

def rule_path(root, name=''):
    if not root or not os.path.isdir(root):
        raise ValueError('rule directory unavailable')
    if name:
        relative_path(name)
    result = os.path.realpath(os.path.join(root, name))
    if os.path.commonpath([os.path.realpath(root), result]) != os.path.realpath(root):
        raise ValueError('rule path escapes root')
    return result

def check_rules(rules, candidate_dir):
    candidate_dir = os.path.realpath(candidate_dir) if candidate_dir else None
    results = []
    for r in rules:
        res = {'rule': r}
        try:
            kind = r['kind']
            if kind == 'exists':
                ok = os.path.isfile(rule_path(candidate_dir, r['path']))
                res.update(ok=ok, observed='present' if ok else 'absent')
            elif kind == 'json_len':
                with open(rule_path(candidate_dir, r['file']), encoding='utf-8') as f:
                    data = json.load(f)
                n = len(get_key(data, r['key']))
                res.update(ok=n >= r.get('min', 0) and ('max' not in r or n <= r['max']), observed=n)
            elif kind == 'text_absent' and 'file' in r:
                if any(key in r for key in ('dir', 'pattern_files', 'pattern')):
                    raise ValueError('file rule cannot mix recursive selectors')
                path = rule_path(candidate_dir, relative_path(r['file']))
                if not os.path.isfile(path):
                    raise ValueError('rule file unavailable')
                with open(path, 'rb') as f:
                    hits = [r['file']] if r['text'].encode() in f.read() else []
                res.update(ok=not hits, observed=hits, filesEvaluated=1, blockingReason=None)
            elif kind in ('glob_min_count', 'text_absent'):
                base = rule_path(candidate_dir, r.get('dir', ''))
                if not os.path.isdir(base):
                    raise ValueError('rule directory unavailable')
                n, hits = 0, []
                for root, dirs, names in os.walk(base, onerror=walk_error):
                    if any(os.path.islink(os.path.join(root, d)) for d in dirs):
                        raise ValueError('rule directory link not evaluated')
                    for name in names:
                        pattern = r['pattern'] if kind == 'glob_min_count' else r.get('pattern_files', '*')
                        if fnmatch.fnmatch(name, pattern):
                            path = rule_path(candidate_dir, os.path.relpath(os.path.join(root, name), candidate_dir))
                            n += 1
                            if kind == 'text_absent':
                                with open(path, 'rb') as f:
                                    if r['text'].encode() in f.read():
                                        hits.append(os.path.relpath(path, candidate_dir))
                if kind == 'glob_min_count':
                    res.update(ok=n >= r['min'], observed=n)
                else:
                    res.update(ok=n > 0 and not hits, observed=hits, filesEvaluated=n,
                               blockingReason='NO_MATCHING_READABLE_INPUT' if not n else None)
            elif kind == 'text_present':
                with open(rule_path(candidate_dir, r['file']), 'rb') as f:
                    ok = r['text'].encode() in f.read()
                res.update(ok=ok, observed='present' if ok else 'absent')
            else:
                res.update(ok=False, observed='UNKNOWN_RULE_KIND')
        except Exception as error:
            res.update(ok=False, observed='ERROR ' + type(error).__name__)
        results.append(res)
    return results

def approval(item, path, baseline, candidate, policy_dir):
    errors = []
    if not isinstance(item, dict):
        return ['BOUND_APPROVAL_REQUIRED'], None
    reason = item.get('reason')
    if not isinstance(reason, str) or len(reason.strip()) < 12 or PLACEHOLDER.search(reason):
        errors.append('CONCRETE_REASON_REQUIRED')
    if item.get('path') != path or item.get('baselineSha256') != baseline or 'candidateSha256' not in item or item['candidateSha256'] != candidate:
        errors.append('INPUT_BINDING_MISMATCH')
    evidence = item.get('evidence')
    if not isinstance(evidence, dict):
        errors.append('EVIDENCE_REQUIRED')
    else:
        kinds = ['Owner'] if candidate is None else ['commit', 'F', 'RA', 'Owner', 'producer', 'review']
        identity = evidence.get('id')
        if evidence.get('kind') not in kinds or not isinstance(identity, str) or len(identity.strip()) < 3 or PLACEHOLDER.search(identity):
            errors.append('EVIDENCE_IDENTITY_REQUIRED')
        if evidence.get('kind') == 'commit' and not re.fullmatch(r'[a-f0-9]{40}', identity or ''):
            errors.append('EXACT_COMMIT_REQUIRED')
        try:
            expected = evidence.get('sha256')
            if not isinstance(expected, str) or not HASH.fullmatch(expected):
                raise ValueError('invalid evidence digest')
            proof = os.path.join(policy_dir, evidence['path'])
            if not os.path.isfile(proof) or os.path.getsize(proof) == 0 or sha256_file(proof) != expected:
                raise ValueError('unverified evidence')
        except (OSError, ValueError, KeyError, TypeError):
            errors.append('EVIDENCE_BYTES_UNVERIFIED')
    verified = None if errors else {k: evidence[k] for k in ('kind', 'id', 'sha256')}
    return errors, verified

def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--baseline', required=True)
    ap.add_argument('--candidate', required=True)
    ap.add_argument('--baseline-strip', default='')
    ap.add_argument('--candidate-strip', default='')
    ap.add_argument('--policy', help='Approval v2 JSON with hash-bound evidence; old reason strings no longer grant approval')
    ap.add_argument('--candidate-dir')
    ap.add_argument('--public', action='store_true')
    ap.add_argument('--repo-dir')
    ap.add_argument('--strict-changed', action='store_true', help='Compatibility alias: unexplained changes always block')
    ap.add_argument('--out', required=True)
    a = ap.parse_args()
    rows = {k: [] for k in ('SAME', 'CHANGED_APPROVED', 'CHANGED_NEEDS_REASON', 'MISSING_EXCLUDED_BY_POLICY',
                            'MISSING_APPROVED', 'MISSING_BLOCKER', 'NEW')}
    base, cand, results, input_errors = {}, {}, [], []
    try:
        if a.policy:
            with open(a.policy, encoding='utf-8') as f:
                policy = json.load(f, object_pairs_hook=strict_object)
        else:
            policy = {}
        excluded = policy.get('excludedPatterns', []) + (policy.get('publicExcludedPatterns', []) if a.public else [])
        removals, changes = policy.get('approvedRemovals', {}), policy.get('approvedChanges', {})
        if not isinstance(removals, dict) or not isinstance(changes, dict) or not isinstance(excluded, list) or not all(isinstance(p, str) for p in excluded):
            raise ValueError('invalid policy')
        base, cand = load_side(a.baseline, a.baseline_strip), load_side(a.candidate, a.candidate_strip)
        for side, files in [('baseline', base), ('candidate', cand)]:
            if not files:
                input_errors.append({'side': side, 'blockingReason': 'EMPTY_COVERAGE'})
        if base and cand and not base.keys() & cand.keys():
            input_errors.append({'side': 'comparison', 'blockingReason': 'EMPTY_COVERAGE'})
        policy_dir = os.path.dirname(os.path.abspath(a.policy)) if a.policy else os.getcwd()
        for path, baseline in sorted(base.items()):
            candidate = cand.get(path)
            if candidate == baseline:
                rows['SAME'].append(path)
                continue
            item = changes.get(path) if candidate is not None else removals.get(path)
            errors, proof = approval(item, path, baseline, candidate, policy_dir)
            row = {'path': path, 'baseline': baseline, 'candidate': candidate, 'blockingReasons': errors}
            if errors:
                rows['CHANGED_NEEDS_REASON' if candidate is not None else 'MISSING_BLOCKER'].append(row)
            else:
                row.update(reason=item['reason'], evidence=proof)
                category = 'CHANGED_APPROVED' if candidate is not None else (
                    'MISSING_EXCLUDED_BY_POLICY' if matches(path, excluded) else 'MISSING_APPROVED')
                rows[category].append(row)
        rows['NEW'] = sorted(set(cand) - set(base))
        cdir = a.candidate_dir or (a.candidate if os.path.isdir(a.candidate) else None)
        results = check_rules(policy.get('rules', []), cdir)
        results += [dict(row, scope='repo') for row in check_rules(policy.get('repoRules', []), a.repo_dir)]
    except Exception as error:
        input_errors.append({'kind': type(error).__name__, 'blockingReason': 'INPUT_OR_POLICY_NOT_EVALUATED'})
    blockers = len(rows['MISSING_BLOCKER']) + len(rows['CHANGED_NEEDS_REASON']) + sum(not r['ok'] for r in results) + len(input_errors)
    folders = {}
    for row in rows['MISSING_BLOCKER']:
        key = '/'.join(row['path'].split('/')[:4])
        folders[key] = folders.get(key, 0) + 1
    report = {'schema': 'release-carry-forward-audit.v2', 'baseline': os.path.abspath(a.baseline),
              'candidate': os.path.abspath(a.candidate), 'counts': {k: len(v) for k, v in rows.items()} |
              {'baselineFiles': len(base), 'candidateFiles': len(cand), 'comparedFiles': len(base.keys() & cand.keys())}, 'invariants': results,
              'verdict': 'BLOCKED' if blockers else 'PASS', 'blockers': blockers, 'rows': rows,
              'inputErrors': input_errors, 'missingByFolder': dict(sorted(folders.items(), key=lambda kv: -kv[1])),
              'evidenceBoundary': 'Exact input and evidence bytes checked; semantic authorization requires reviewer verification. Repo-dir is not Git-clean or release acceptance.'}
    with open(a.out, 'w', encoding='utf-8') as f:
        json.dump(report, f, ensure_ascii=False, indent=1)
    print(json.dumps({k: report[k] for k in ('verdict', 'counts', 'blockers', 'missingByFolder', 'inputErrors')}, indent=1))
    return 1 if blockers else 0

if __name__ == '__main__':
    sys.exit(main())
