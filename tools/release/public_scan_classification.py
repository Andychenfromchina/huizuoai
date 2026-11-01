"""Owner D1/D2/D3b exact classifications, not a configurable waiver mechanism.

Unknown paths, changed whole bytes, markers outside these fixed contexts and every
other mandatory rule remain findings. Native parser/wheel gaps have no entry.
"""
import base64
import hashlib
import json
import re
import ssl
from pathlib import Path

# Fixed public provenance data, not a caller-supplied allow list or normalized-hash gate.
_native_bytes = (Path(__file__).resolve().parents[2] / 'provenance/public-scan-classifications.json').read_bytes()
if hashlib.sha256(_native_bytes).hexdigest() != 'a97a0d66d1581bb6a84c6fa3cf561851effc15bb26169821567c9114e7e7b306':
    raise ValueError('fixed native classification data changed')
UPSTREAM_NATIVE = {row['path']: row for row in json.loads(_native_bytes)['rows']}

ASR = 'baishang-entry/app/input/packages/dsh-asr-runtime-darwin-arm64/'
CA_BUNDLES = {
    ASR + 'python/lib/python3.9/site-packages/pip/_vendor/certifi/cacert.pem':
        ('2089fc5a25836401faee99f722460b01b393999746a0fb817943666d6ecc0458', 291366, 147, 'certifi-2025.10.05-pip-vendor'),
    ASR + 'vendor/certifi/cacert.pem':
        ('bbc7e9c01d7551bb8a159b5dedd989b8ee3ce105aff522b68eb1b01bf854cab0', 234354, 118, 'certifi-2026.06.17'),
}
JOSE = 'baishang-entry/core/node_modules/.pnpm/jose@6.2.3/node_modules/jose/dist/webapi/key/import.js'
JOSE_SHA = 'b4e122bd70624cdbca8ca2e002e85540ac6f20e2c5c72c2b4b93e8e8ba4f2f5d'
NODE = 'runtime/node/bin/node'
NODE_SHA = 'ac8fcb90c2c2b1f1118a0759950905fa7996e7f74a615d1c815835accfd881f6'
NODE_CONTRACTS = {
    (NODE_SHA, 111958720): 'D3B_EXACT_PRESIGN_NODE_OPENSSL_DIRECTORIES',
    ('353835932c33122c2f9388302811fef3a436d34c455a73d9d97bcb7b8a4386f2', 111941824):
        'D3B_EXACT_K3_SIGNED_NODE_OPENSSL_DIRECTORIES',
    ('9224078cd68ef2b7fe74b40eb1664f106e23dfd25dc488e1bdf94e3bb7884c8c', 111941824):
        'D3B_EXACT_K3_BUILD89_SIGNED_NODE_OPENSSL_DIRECTORIES',
    ('c7ec1c36eb553d42940e761c0961741e4c4482198dfea1ba7e9ba23a4ed6c60f', 111941824):
        'D3B_EXACT_K3_R6_SIGNED_NODE_OPENSSL_DIRECTORIES',
    ('6f0ae229efa25949376880ba32f3783e204a894b229ae58484e2ea19eac39ca9', 111941824):
        'D3B_EXACT_K3_BUILD90_SIGNED_NODE_OPENSSL_DIRECTORIES',
    ('a7112b0be7af435b122ff71a839c32be3879daf16a8813489dfd1d45b275f266', 111941824):
        'D3B_EXACT_K3_BUILD90_LOGIN_REPAIR_SIGNED_NODE_OPENSSL_DIRECTORIES',
}
NODE_WINDOWS = (
    (89735679, 89735775, '02ef7b134e61d680c00f85a668d5b4d9a7f2d6e4577ddd561cbd7d19e4f88fee'),
    (89735851, 89735933, '8bd9772c1d805e199b8c59b8ff71d8f8e923ece8c2f73c42a551baea86acdfcd'),
)
OWNER_DECISION_SHA = 'a031ef79550900ded6f8a0da7b5aa79538c32f0428f3ff3790d428e22b65969a'
UPSTREAM_OWNER_DECISION_SHA = 'e6716620f5e713b5a51dff40b2f9849b94e083f673cfaf7f3b84f829db3f7a37'
CERTIFICATE = re.compile(rb'-----BEGIN CERTIFICATE-----\s*([A-Za-z0-9+/=\s]+?)-----END CERTIFICATE-----')


def certificate_bundle(body, count):
    """Parse all PEM and native DER, require an exact CA-store DER round trip.

    This validates public certificate structure/loading, not certificate signatures,
    chain trust, revocation or network reachability.
    """
    try:
        if len(body) > 1024 * 1024:
            return False
        ders, end = [], 0
        for match in CERTIFICATE.finditer(body):
            outside = body[end:match.start()]
            if any(line.strip() and (not line.lstrip().startswith(b'#') or b'-----' in line)
                   for line in outside.splitlines()):
                return False
            ders.append(base64.b64decode(re.sub(rb'\s+', b'', match.group(1)), validate=True))
            end = match.end()
        if any(line.strip() and (not line.lstrip().startswith(b'#') or b'-----' in line)
               for line in body[end:].splitlines()):
            return False
        if len(ders) != count or len(set(ders)) != count:
            return False
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        context.load_verify_locations(cadata=body.decode('ascii'))
        # Native X.509 serialization also rejects trailing bytes inside decoded DER.
        return sorted(context.get_ca_certs(binary_form=True)) == sorted(ders)
    except (ValueError, UnicodeError, ssl.SSLError):
        return False


class Evidence:
    """Capture only bounded approved contexts while the original scanner streams."""
    def __init__(self, name):
        self.name = name
        self.windows = []
        if name in CA_BUNDLES:
            self.windows = [(0, CA_BUNDLES[name][1])]
        elif name == JOSE:
            self.windows = [(864, 954)]
        elif name == NODE:
            self.windows = [(a, b) for a, b, _ in NODE_WINDOWS]
        elif name in UPSTREAM_NATIVE:
            self.windows = [(w['start'], w['end']) for w in UPSTREAM_NATIVE[name]['windows']]
        self.parts = [bytearray() for _ in self.windows]
        self.offset = 0

    def feed(self, body):
        start, end = self.offset, self.offset + len(body)
        for data, (a, b) in zip(self.parts, self.windows):
            lo, hi = max(start, a), min(end, b)
            if lo < hi:
                data.extend(body[lo-start:hi-start])
        self.offset = end

    def classify(self, sha, rules):
        kind = contract = None
        if self.name in CA_BUNDLES:
            expected, size, count, version = CA_BUNDLES[self.name]
            if sha == expected and self.offset == size and certificate_bundle(bytes(self.parts[0]), count):
                kind, contract = 'SECRET_FILE', 'D1_EXACT_PUBLIC_CA_' + version
        elif (self.name == JOSE and sha == JOSE_SHA and self.offset == 2371
              and rules.key_count == 1 and rules.key_offsets == [916]
              and hashlib.sha256(self.parts[0]).hexdigest() == 'fa8a1b92296fef4c8250ab4450faa90ad7ff1ee529635f5e6d12846b4f888155'):
            kind, contract = 'PRIVATE_KEY', 'D2_EXACT_JOSE_PKCS8_VALIDATION_GUARD'
        elif (self.name == NODE and (sha, self.offset) in NODE_CONTRACTS
              and rules.home_count == 2 and rules.home_users == {'admin'}
              and all(hashlib.sha256(data).hexdigest() == expected
                      for data, (_, _, expected) in zip(self.parts, NODE_WINDOWS))):
            kind, contract = 'HOME_PATH', NODE_CONTRACTS[(sha, self.offset)]
        elif self.name in UPSTREAM_NATIVE:
            row = UPSTREAM_NATIVE[self.name]
            if row['kind'] == 'HOME_PATH':
                matches = (rules.home_count == row['count'] and rules.home_users == set(row['users'])
                           and rules.home_offsets == [w['offset'] for w in row['windows']])
            elif row['kind'] == 'PRIVATE_KEY':
                matches = (rules.key_count == row['count']
                           and rules.key_offsets == [w['offset'] for w in row['windows']])
            else:
                matches = False
            if (sha == row['sha256'] and self.offset == row['bytes']
                and matches
                and all(hashlib.sha256(data).hexdigest() == window['sha256']
                        for data, window in zip(self.parts, row['windows']))):
                kind, contract = row['kind'], row['contract']
        if kind:
            return {'kind': kind, 'path': self.name, 'sha256': sha, 'contract': contract,
                    'ownerDecisionSha256': UPSTREAM_NATIVE[self.name].get('ownerDecisionSha256', UPSTREAM_OWNER_DECISION_SHA) if self.name in UPSTREAM_NATIVE else OWNER_DECISION_SHA}
        return None

