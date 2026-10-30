#!/usr/bin/env python3
"""Admit actual K3 inputs, rebind exact consumers/archives, then compile normally.

No signing, download, installation, Git write or Resources assembly. Failed
applications retain their journal and outputs; they are never silently retried.
"""
import argparse
import datetime
from contextlib import ExitStack
from copy import deepcopy
import gzip
import hashlib
from importlib import import_module
import io
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import tarfile
import tempfile
import time

from restore_artifacts import file_identity, tree_identity, inspect_archive
download = import_module('download-artifacts')
ROOT = Path(__file__).resolve().parent.parent
BASE = 'app/input/packages/'
TOOLS = {'auto-editor': BASE+'dsh-auto-editor-runtime-darwin-arm64/bin/auto-editor',
         'imagemagick': BASE+'dsh-imagemagick-runtime-darwin-arm64/bin/magick',
         'decoder': BASE+'dsh-media-runtime-darwin-arm64/bin/huizuo-image-decode'}
TS = 'core/packages/settings/video-settings/src/audio-tail-clock.ts'
PY_AE = BASE+'dsh-local-media-drawing/auto_editor_planner.py'
PY_IM = BASE+'dsh-local-media-drawing/edited_cover.py'
RECEIPT_TESTS = {'auto-editor':'tests/migration/auto-editor-receipt.test.mjs',
                 'imagemagick':'tests/migration/edited-cover-receipt.test.mjs'}
PROOF = 'provenance/signed-native-inputs.json'
ASSETS = 'provenance/r69-input-assets.json'
INVENTORY = 'provenance/static-assets.json'
CHECKER = 'tools/repository-check.mjs'
GENERATED = ['core/packages/settings/video-settings/src/types.'+s for s in ['js','js.map','d.ts','d.ts.map']]
TOMBSTONES = [BASE+'dsh-ark-generation/lib/'+s for s in ['budget-summary-service.js','campaign.js','generation-cost-policy.mjs']]+['app/seedance-native-confirmation.mjs']
PROTECTED = ['tests/migration/public-package-hygiene.test.mjs','tests/migration/release-carry-forward.test.mjs',
             'tools/release/carry_forward.py','tools/release/public_scan_classification.py']


def require(value, message):
    if not value:
        raise ValueError(message)


def encoded(value):
    return (json.dumps(value, ensure_ascii=False, indent=2)+'\n').encode()


def pin(body, path, mode=0o644):
    return dict(path=path, bytes=len(body), sha256=hashlib.sha256(body).hexdigest(), mode=format(mode, '04o'))


def once(text, before, after):
    require(text.count(before) == 1, 'ambiguous or changed source consumer')
    return text.replace(before, after)


def rewrite_consumers(contents, files):
    result = dict(contents)
    for name, py in [('auto-editor', PY_AE), ('imagemagick', PY_IM)]:
        old, new = files[name]['before'], files[name]['after']
        result[TS] = once(result[TS], "runtime.bytes==="+str(old['bytes'])+"&&runtime.sha256==='"+old['sha256']+"'",
                          "runtime.bytes==="+str(new['bytes'])+"&&runtime.sha256==='"+new['sha256']+"'")
        old_text = ('"sha256": "{sha256}", "bytes": {bytes}' if name == 'auto-editor' else '"bytes":{bytes},"sha256":"{sha256}"')
        result[py] = once(result[py], old_text.format(**old), old_text.format(**new))
        # Keep the independent expected input and the retired-input negatives
        # together with the consumers, before the original normal compile.
        path = RECEIPT_TESTS[name]
        values = {}
        for key in ['runtimeBaseline', 'retiredRuntimeBaselines']:
            matches = re.findall(r'^const '+key+r' = (.+);$', result[path], re.M)
            require(len(matches) == 1, 'ambiguous receipt baseline')
            values[key] = json.loads(matches[0])
        old_pin, new_pin = [{k:value[k] for k in ['bytes','sha256']} for value in [old,new]]
        history = values['retiredRuntimeBaselines']
        require(values['runtimeBaseline'] == old_pin and isinstance(history,list)
                and all(isinstance(r,dict) and set(r)=={'bytes','sha256'}
                        and type(r['bytes']) is int and r['bytes']>0
                        and isinstance(r['sha256'],str) and re.fullmatch('[a-f0-9]{64}',r['sha256']) for r in history)
                and old_pin not in history and new_pin not in history and old_pin != new_pin,
                'changed receipt baseline or retired input')
        for key,value in [('runtimeBaseline',new_pin),('retiredRuntimeBaselines',history+[old_pin])]:
            result[path] = re.sub(r'^const '+key+r' = .+;$',
                lambda match: 'const '+key+' = '+json.dumps(value,separators=(',',':'))+';',result[path],flags=re.M)
    return result


def decoder_binding(proof):
    value = dict(schemaVersion=1, path='bin/huizuo-image-decode', bytes=proof['files']['decoder']['bytes'],
                 sha256=proof['files']['decoder']['sha256'], source='build/image-decode.c',
                 sourceSha256=proof['decoderSource']['sha256'], minimumMacOS='13.0',
                 decoder='Apple ImageIO full primary image', signing=dict(requestId=proof['requestId'],
                 sourceCommit=proof['sourceCommit'], receiptSha256=proof['k3']['receipt']['sha256']))
    return ('// Generated by tools/build-image-decoder.mjs.\nexport const imageDecoderBinding = Object.freeze('
            +json.dumps(value, indent=2)+');\n').encode()


def archive_bytes(files, prefix):
    raw = io.BytesIO()
    with gzip.GzipFile(fileobj=raw, mode='wb', filename='', mtime=0) as compressed:
        with tarfile.open(fileobj=compressed, mode='w') as archive:
            for name, (body, mode) in sorted(files.items()):
                row = tarfile.TarInfo(prefix+'/'+name)
                row.size, row.mode, row.mtime = len(body), mode, 0
                archive.addfile(row, io.BytesIO(body))
    return raw.getvalue()


def prepare(root, admitted, stack):
    """Pure preparation over held ordinary inputs; caller must first admit K3."""
    held, before, changes, new_archives, histories = [], {}, {}, {}, {}
    def read(relative, limit=64*1024*1024):
        path = root/relative
        info = path.lstat()
        require(path.resolve(strict=True)==path and stat.S_ISREG(info.st_mode) and info.st_nlink==1 and 0 < info.st_size <= limit, 'input size/type/alias')
        fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW)
        with os.fdopen(fd,'rb') as first:
            require(file_identity(os.fstat(first.fileno()))==file_identity(info),'input changed before read')
            body=first.read(limit+1)
            require(len(body)==info.st_size and file_identity(os.fstat(first.fileno()))==file_identity(info),'input changed while reading')
        ref = pin(body, str(path), stat.S_IMODE(info.st_mode))
        handle, original = download.checked_input(path, ref, stack, stat.S_IMODE(info.st_mode))
        require(file_identity(info) == file_identity(original), 'input changed before hold')
        held.append((path, handle, original));before[relative] = (body, stat.S_IMODE(info.st_mode))
        return body
    check_admission_holds(admitted)
    lock = json.loads(read('artifacts.lock.json', 8*1024*1024))
    assets = json.loads(read(ASSETS, 8*1024*1024))
    original_assets=deepcopy(assets['assets'])
    inventory=json.loads(read(INVENTORY,8*1024*1024))
    require(set(admitted['files']) == set(TOOLS) and admitted['sourceRoot'] == str(root), 'wrong admission scope')
    proof = {k: deepcopy(admitted[k]) for k in ['schemaVersion','requestId','sourceCommit','signer','minimumMacOS','decoderSource','k3']}
    proof.update(status='SIGNED_NATIVE_INPUTS_REBOUND_NOT_RELEASE', files={})
    for name, relative in TOOLS.items():
        row = admitted['files'][name]
        require(row['before']['path'] == relative, 'wrong source input')
        old = read(relative)
        require(pin(old, relative, 0o755) == row['before'], 'source native differs from K3 before')
        source = Path(row['after']['path'])
        handle, original = download.checked_input(source, row['after'], stack, 0o755)
        body = handle.read(row['after']['bytes']+1);handle.seek(0)
        require(len(body)==row['after']['bytes'],'signed input grew during read');download.check_held(source,handle,original)
        held.append((source, handle, original))
        destination = ('build-inputs/signed-native/huizuo-image-decode-'+row['after']['sha256']) if name == 'decoder' else relative
        proof['files'][name] = pin(body, destination, 0o755)
        changes[destination] = (body, 0o755)
    require(pin(read(admitted['decoderSource']['path']), admitted['decoderSource']['path']) == admitted['decoderSource'], 'decoder C source differs')
    rewritten = rewrite_consumers({p: read(p).decode('utf-8') for p in [TS,PY_AE,PY_IM,*RECEIPT_TESTS.values()]}, admitted['files'])
    changes.update({p: (text.encode(), 0o644) for p, text in rewritten.items()})
    for name in ['auto-editor','imagemagick']:
        matching = [r for r in lock['artifacts'] if r['id'] == name]
        require(len(matching) == 1, 'ambiguous archive input')
        old_pin = matching[0];previous = deepcopy(old_pin)
        package = str(Path(TOOLS[name]).parent.parent);prefix = old_pin['archiveRoot']
        raw = read(old_pin['localSource'])
        require(len(raw) == old_pin['archiveBytes'] and hashlib.sha256(raw).hexdigest() == old_pin['archiveSha256'], 'old archive changed')
        with tarfile.open(fileobj=io.BytesIO(raw), mode='r:gz') as archive:
            inspect_archive(archive, old_pin, set(), {})
        files = {}
        with tarfile.open(fileobj=io.BytesIO(raw), mode='r:gz') as archive:
            for member in archive:
                if member.isdir():
                    continue
                require(member.isfile() and member.name.startswith(prefix+'/'), 'nonordinary tool package input')
                relative = member.name[len(prefix)+1:];actual = read(package+'/'+relative)
                require(actual == archive.extractfile(member).read() and before[package+'/'+relative][1] == member.mode, 'canonical package/archive mismatch')
                files[relative] = (actual, member.mode)
        manifest_path = package+'/runtime-manifest.json'
        manifest = json.loads(files['runtime-manifest.json'][0]);binary = manifest['binary']
        old = admitted['files'][name]['before'];new = proof['files'][name]
        require(binary['bytes'] == old['bytes'] and binary['sha256'] == old['sha256'], 'manifest binary differs')
        history = 'build/signed-input-history/'+hashlib.sha256(files['runtime-manifest.json'][0]).hexdigest()+'.json'
        require(history not in files or files[history] == files['runtime-manifest.json'], 'history collision')
        files[history] = files['runtime-manifest.json'];changes[package+'/'+history] = files[history]
        histories[manifest_path] = package+'/'+history
        manifest['previousBinary'] = deepcopy(binary)
        binary.update(bytes=new['bytes'], sha256=new['sha256'], signature='K3_DEVELOPER_ID_VERIFIED_NOT_APP_ACCEPTANCE')
        manifest['signedInputRevision'] = dict(requestId=proof['requestId'], receipt=proof['k3']['receipt'],
                                             previousManifest=history, inputStage=proof['status'])
        package_json = json.loads(files['package.json'][0]);old_version = package_json['version']
        package_json['version'] = old_version.split('+')[0]+'+k3.'+new['sha256'][:16]
        updates = {binary['path']: changes[TOOLS[name]], 'runtime-manifest.json': (encoded(manifest),0o644),
                   'package.json': (encoded(package_json),0o644)}
        files.update(updates);changes.update({package+'/'+p: v for p,v in updates.items()})
        current_tree = tree_identity([(p, hashlib.sha256(v[0]).hexdigest()) for p,v in files.items()])
        body = archive_bytes(files, prefix)
        cache = prefix+'-'+package_json['version']+'.tar.gz';local = 'build-inputs/three-tools/'+cache
        require(not os.path.lexists(root/local), 'new archive already exists; preserve and stop')
        old_pin.update(treeSha256=current_tree, entries=len(files), bytes=sum(len(v[0]) for v in files.values()),
                       archiveBytes=len(body), archiveSha256=hashlib.sha256(body).hexdigest(), cacheFile=cache,
                       localSource=local, previousSourceInput=previous, inputStage=proof['status'], minimumMacOS='13.0',
                       previousPackageVersion=old_version, signedInputReceipt=proof['k3']['receipt'])
        with tarfile.open(fileobj=io.BytesIO(body), mode='r:gz') as archive:
            inspect_archive(archive, old_pin, set(), {})
        changes[local] = (body,0o644);new_archives[name] = old_pin
    # Keep the default archive exclusion, but make the two exact new source
    # inputs visible to the ordinary Git delivery path without a force add.
    ignore=read('.gitignore')
    additions=[]
    for artifact in new_archives.values():
        local=artifact['localSource']
        require(re.fullmatch(r'build-inputs/three-tools/[a-z0-9][a-z0-9.+-]*\.tar\.gz',local),'unsafe archive ignore entry')
        line=('!/'+local).encode()
        if line not in ignore.splitlines():additions.append(line)
    if additions:
        changes['.gitignore']=(ignore+(b''if ignore.endswith(b'\n')else b'\n')+b'\n'.join(additions)+b'\n',before['.gitignore'][1])
    if os.path.lexists(root/PROOF):
        previous_proof = read(PROOF, 1024*1024)
        history = 'provenance/signed-native-inputs-'+hashlib.sha256(previous_proof).hexdigest()+'.json'
        changes[history] = (previous_proof,0o644);proof['previousRevision'] = pin(previous_proof,history)
    proof_bytes = encoded(proof);changes[PROOF] = (proof_bytes,0o644)
    lock['signedNativeInputs'] = pin(proof_bytes,PROOF)
    changes['artifacts.lock.json'] = (encoded(lock),0o644)
    decoder_path = str(Path(TOOLS['decoder']).parent.parent)+'/image-decoder-binding.mjs'
    read(decoder_path);expected_binding = decoder_binding(proof)
    # Preserve historical input records. Old archives refer to their original
    # exact manifest, now retained as a versioned ordinary source file.
    for row in assets['assets']:
        if row['path'].startswith('build-inputs/three-tools/'):
            for evidence in row['source']['evidenceFiles']:
                if evidence['path'] in histories:
                    evidence['path'] = histories[evidence['path']]
    for name, relative in TOOLS.items():
        rows = [r for r in assets['assets'] if r['path'] == relative]
        require(len(rows) == 1, 'missing exact classification row')
        row = rows[0];previous = deepcopy(row);new = proof['files'][name]
        row.update(bytes=new['bytes'],sha256=new['sha256'],previousInput=previous)
        evidence = row['source']['evidenceFiles']
        if name != 'decoder':
            current = new_archives[name]
            row['source']['archive'] = {k:current[k] for k in ['localSource','archiveBytes','archiveSha256','archiveRoot','treeSha256','entries','bytes']}
        for ref in evidence:
            if ref['path'] in changes:
                ref.update({k:v for k,v in pin(changes[ref['path']][0],ref['path']).items() if k!='mode'})
            elif ref['path'] == decoder_path:
                ref.update({k:v for k,v in pin(expected_binding,decoder_path).items() if k!='mode'})
            else:
                actual = read(ref['path'])
                require(len(actual)==ref['bytes'] and hashlib.sha256(actual).hexdigest()==ref['sha256'],'classification evidence drift')
        row['source']['signedInputReceipt'] = proof['k3']['receipt']
        if name != 'decoder':
            archive = deepcopy(row);archive.pop('previousInput',None);archive.update(pin(changes[current['localSource']][0],current['localSource']));archive['format']='tar-gzip';archive['source']['member']=None
            assets['assets'].append(archive)
        else:
            portable = deepcopy(row);portable.pop('previousInput',None);portable.update(new);assets['assets'].append(portable)
    assets['previousClassification'] = json.loads(before[ASSETS][0])
    assets['inputStage'] = proof['status'];assets_body = encoded(assets);changes[ASSETS] = (assets_body,0o644)
    old_source=pin(before[ASSETS][0],ASSETS);old_source.pop('mode')
    new_source=dict(kind='reviewed-build89-input',**pin(assets_body,ASSETS));new_source.pop('mode')
    indexed={r['path']:r for r in inventory['assets'] if r.get('source',{}).get('kind')=='reviewed-build89-input'}
    require(set(indexed)=={r['path']for r in original_assets},'classification inventory scope differs')
    for row in original_assets:
        current=indexed[row['path']]
        require(all(current[k]==row[k]for k in ['bytes','sha256','format','mode']) and current['source']==dict(kind='reviewed-build89-input',**old_source),'classification inventory binding differs')
    for row in assets['assets']:
        current=indexed.get(row['path'])
        if current is None:current={};inventory['assets'].append(current)
        current.update({k:row[k]for k in ['path','bytes','sha256','format','mode']});current['source']=dict(new_source)
    inventory['previousRevision']={k:v for k,v in pin(before[INVENTORY][0],INVENTORY).items()if k not in ['path','mode']}
    changes[INVENTORY]=(encoded(inventory),0o644)
    checker = read(CHECKER).decode()
    pattern = r'const r69InputSource = (\{[^\n]+\});'
    matches = list(re.finditer(pattern,checker));require(len(matches)==1,'classification pin declaration changed')
    current = json.loads(matches[0][1]);old_assets = before[ASSETS][0]
    require(current == {k:v for k,v in pin(old_assets,ASSETS).items() if k!='mode'},'old classification pin mismatch')
    updated = {k:v for k,v in pin(assets_body,ASSETS).items() if k!='mode'}
    checker = checker[:matches[0].start(1)]+json.dumps(updated,separators=(',',':'))+checker[matches[0].end(1):]
    changes[CHECKER] = (checker.encode(),0o644)
    for p in GENERATED+PROTECTED:
        read(p)
    require(all(not os.path.lexists(root/p) for p in TOMBSTONES),'tombstone reappeared')
    for relative,(body,mode) in changes.items():
        require(not Path(relative).is_absolute() and '..' not in Path(relative).parts,'unsafe output')
        target=root/relative;parent=target.parent
        while not parent.exists(): parent=parent.parent
        require(parent.resolve()==parent,'output parent alias')
        if os.path.lexists(target):
            if relative not in before: read(relative)
            require(before[relative][1]==mode,'output mode mismatch')
            if relative.startswith(('build-inputs/','provenance/signed-native-inputs-')) or '/signed-input-history/' in relative:
                require(before[relative][0]==body,'immutable input collision')
    for path,handle,original in held: download.check_held(path,handle,original)
    check_admission_holds(admitted)
    return dict(changes=changes,before=before,held=held,proof=proof,expectedBinding=expected_binding,admitted=admitted)


def check_admission_holds(admitted, external_only=False):
    require(admitted.get('held'), 'missing original admission identities')
    root=Path(admitted['sourceRoot'])
    for row in admitted['held']:
        path=Path(row['path'])
        if external_only and path.is_relative_to(root):
            continue
        s=path.lstat()
        value=':'.join(str(x) for x in [s.st_dev,s.st_ino,s.st_size,s.st_mode,s.st_mtime_ns,s.st_ctime_ns,s.st_nlink])
        require(path.resolve(strict=True)==path and value==row['identity'],'admission input identity changed')


def apply_sources(root, plan, evidence):
    require(shutil.disk_usage(root).free>=40*1024**3,'free space below 40GiB')
    require(not evidence.exists() and evidence.parent.resolve()==evidence.parent,'receipt directory exists or aliases')
    for path,handle,original in plan['held']: download.check_held(path,handle,original)
    check_admission_holds(plan['admitted'])
    evidence.mkdir()
    (evidence/'WRITE-PLAN.json').write_bytes(encoded([pin(body,p,mode) for p,(body,mode) in plan['changes'].items()]))
    for relative,(body,mode) in plan['before'].items():
        if relative in plan['changes'] or relative.endswith('image-decoder-binding.mjs') or relative==TOOLS['decoder']:
            backup=evidence/'before'/relative;backup.parent.mkdir(parents=True,exist_ok=True);backup.write_bytes(body)
    with (evidence/'WRITE-JOURNAL.jsonl').open('x') as journal:
        for relative,(body,mode) in plan['changes'].items():
            if relative in plan['before'] and plan['before'][relative]==(body,mode): continue
            target=root/relative;target.parent.mkdir(parents=True,exist_ok=True)
            require(target.parent.resolve()==target.parent,'output parent changed to alias')
            if relative in plan['before']:
                held=next(r for r in plan['held'] if r[0]==target);download.check_held(*held)
                fd,temp=tempfile.mkstemp(prefix='.signed-rebind-',dir=target.parent)
                with os.fdopen(fd,'wb') as out: os.fchmod(out.fileno(),mode);out.write(body);out.flush();os.fsync(out.fileno())
                download.check_held(*held)
                os.replace(temp,target)
            else:
                with target.open('xb') as out: os.fchmod(out.fileno(),mode);out.write(body);out.flush();os.fsync(out.fileno())
            observation=pin(target.read_bytes(),relative,stat.S_IMODE(target.lstat().st_mode))
            journal.write(json.dumps(observation)+'\n');journal.flush();os.fsync(journal.fileno())
            require(observation==pin(body,relative,mode),'written source mismatch; preserve partial journal')
    check_admission_holds(plan['admitted'],external_only=True)


def prepare_resume(root, admitted, seal_path, expected_sha, admission_path, admission_sha, stack):
    """Continue only a sealed failed core build after all source writes/decoder adoption."""
    require(re.fullmatch(r'[a-f0-9]{64}',expected_sha),'invalid partial seal SHA')
    require(seal_path.is_absolute() and not seal_path.is_relative_to(root),'partial evidence must be external')
    held=[];before={};changes={}
    def read(path, ref, mode=None):
        require(0<=ref['bytes']<=64*1024*1024,'partial input too large')
        handle,original=download.checked_input(path,ref,stack,mode)
        held.append((path,handle,original));body=handle.read();download.check_held(path,handle,original);return body
    size=seal_path.lstat().st_size
    require(0<size<=2*1024*1024,'partial seal too large')
    seal_body=read(seal_path,dict(bytes=size,sha256=expected_sha),0o444)
    seal=json.loads(seal_body)
    require(seal['status']=='SEALED_PARTIAL_BLOCKER_EVIDENCE_NOT_SOURCE_ACCEPTANCE','wrong partial phase')
    base=seal_path.parent;normal=base/'normal-rebind'
    members={r['path']:r for r in seal['members']}
    require(len(members)==len(seal['members']),'ambiguous partial members')
    def member(relative):
        p=base/relative;require(str(p)in members,'missing sealed phase evidence')
        return read(p,members[str(p)],0o444)
    original=json.loads(member('process/normal-rebind/PROCESS.json'))
    argv=original['argv']
    require(original['cwd']==str(root) and original['exitCode']!=0
        and argv[1:]==['-B','tools/rebind-signed-tools.py','--admission',str(admission_path),
                      '--sha256',admission_sha,'--receipt-dir',str(normal)],'wrong original admission or partial phase')
    require(admitted['sourceRoot']==str(root),'wrong continuation source')
    first=json.loads(member('normal-rebind/0.PROCESS.json'))
    failed=json.loads(member('normal-rebind/1.PROCESS.json'))
    require(first['cwd']==failed['cwd']==str(root) and first['pid']>0 and failed['pid']>0
        and first['exitCode']==0 and isinstance(failed['exitCode'],int) and failed['exitCode']!=0
        and first['argv'][1:]==['tools/build-image-decoder.mjs','--signed-input']
        and failed['argv']==[str(root/'core/node_modules/.bin/pnpm'),'--dir','core','run','build'],'wrong completed/failed phase')
    record=root/'core/.dsh-build/client-build-environment.json'
    require(seal['missingClientRecord']==str(record) and not os.path.lexists(record)
        and not any(os.path.lexists(normal/p)for p in ['2.STARTED.json','2.PROCESS.json','SOURCE-AND-NORMAL-OUTPUTS.json']),'partial phase already advanced')
    rows=json.loads(member('normal-rebind/WRITE-PLAN.json'))
    journal=[json.loads(line)for line in member('normal-rebind/WRITE-JOURNAL.jsonl').splitlines()]
    require(rows and rows==journal and len({r['path']for r in rows})==len(rows),'incomplete or ambiguous write journal')
    for ref in rows:
        relative=ref['path'];p=root/relative
        require(not Path(relative).is_absolute() and '..'not in Path(relative).parts,'unsafe partial output')
        mode=int(ref['mode'],8);changes[relative]=(read(p,ref,mode),mode)
    require(PROOF in changes and 'artifacts.lock.json'in changes,'missing rebound proof')
    proof=json.loads(changes[PROOF][0]);lock=json.loads(changes['artifacts.lock.json'][0])
    require(proof['status']=='SIGNED_NATIVE_INPUTS_REBOUND_NOT_RELEASE'
        and all(proof[k]==admitted[k]for k in ['requestId','sourceCommit','signer','minimumMacOS','decoderSource','k3'])
        and lock['signedNativeInputs']==pin(changes[PROOF][0],PROOF),'rebound proof differs from original admission')
    require(set(proof['files'])==set(TOOLS),'portable input scope differs')
    for name,relative in TOOLS.items():
        after=admitted['files'][name]['after'];read(root/relative,after,0o755)
        portable=proof['files'][name]
        expected_path='build-inputs/signed-native/huizuo-image-decode-'+after['sha256']if name=='decoder'else relative
        require(portable['path']==expected_path and all(portable[k]==after[k]for k in ['bytes','sha256','mode']),'portable input differs')
        read(root/portable['path'],portable,0o755)
    expected=decoder_binding(proof)
    binding=root/(str(Path(TOOLS['decoder']).parent.parent)+'/image-decoder-binding.mjs')
    read(binding,pin(expected,str(binding)),0o644)
    protected=json.loads(member('PARTIAL-CLOSING-R2.json'))['protected']
    protected_by_path={r['path']:r for r in protected}
    require(len(protected_by_path)==len(protected) and set(protected_by_path)=={str(root/p)for p in GENERATED+PROTECTED},'protected partial scope differs')
    for relative in GENERATED+PROTECTED:
        ref=protected_by_path[str(root/relative)]
        mode=ref['mode'];before[relative]=(read(root/relative,ref,mode),mode)
    require(all(not os.path.lexists(root/p)for p in TOMBSTONES),'tombstone reappeared')
    claim=record.parent/('signed-native-continuation-'+expected_sha+'.json')
    require(claim.parent.resolve()==claim.parent and claim.parent.is_dir(),'continuation state parent aliases or is missing')
    require(not os.path.lexists(claim),'partial continuation already consumed')
    check_admission_holds(admitted)
    for p,h,s in held:download.check_held(p,h,s)
    return dict(changes=changes,before=before,held=held,proof=proof,expectedBinding=expected,admitted=admitted,
                firstCommand=1,claim=claim,resume=dict(partialSeal=pin(seal_body,str(seal_path),0o444),
                admission=dict(path=str(admission_path),sha256=admission_sha),requestId=admitted['requestId'],
                sourceCommit=admitted['sourceCommit'],completedSourceWrites=len(rows),sourceWritesReplayed=0,
                decoderAdoptionReplayed=0,remainingCommands=['core run build','normalize-generated-paths --build-record']))


def begin_resume(root, plan, evidence):
    require(shutil.disk_usage(root).free>=40*1024**3,'free space below 40GiB')
    normal_environment()
    require(not os.path.lexists(evidence) and evidence.parent.resolve()==evidence.parent,'receipt directory exists or aliases')
    for p,h,s in plan['held']:download.check_held(p,h,s)
    check_admission_holds(plan['admitted'])
    require(not os.path.lexists(plan['claim']),'partial continuation already consumed')
    # Exclusive persistent claim survives even a failed start; no implicit retry.
    with plan['claim'].open('xb')as output:
        output.write(encoded(dict(**plan['resume'],receiptDirectory=str(evidence),
                     startedAt=datetime.datetime.now(datetime.timezone.utc).isoformat())))
        output.flush();os.fsync(output.fileno())
    evidence.mkdir()
    (evidence/'RESUME.json').write_bytes(encoded(plan['resume']))


def normal_environment():
    env=dict(os.environ)
    require(not any(env.get(k) for k in ['NODE_OPTIONS','NODE_PATH','PYTHONHOME','PYTHONPATH']), 'unexpected execution environment')
    require(not any(v for k,v in env.items() if k.startswith(('DSH_CLIENT','DSH_BUILD_CLIENT_PROFILE','HUIZUO_TEST_'))),'unexpected build profile or test override')
    env.update(GIT_OPTIONAL_LOCKS='0',PYTHONDONTWRITEBYTECODE='1',verify_deps_before_run='',npm_config_offline='true',COREPACK_ENABLE_NETWORK='0')
    return env


def normal_command(command, evidence, index):
    free=shutil.disk_usage(ROOT).free;require(free>=40*1024**3,'free space below 40GiB')
    env=normal_environment()
    at=datetime.datetime.now(datetime.timezone.utc).isoformat();tick=time.monotonic()
    with (evidence/(str(index)+'.stdout')).open('xb') as out,(evidence/(str(index)+'.stderr')).open('xb') as err:
        child=subprocess.Popen(command,cwd=ROOT,env=env,stdin=subprocess.DEVNULL,stdout=out,stderr=err)
        record=dict(argv=command,cwd=str(ROOT),pid=child.pid,startedAt=at,freeBytesBefore=free)
        (evidence/(str(index)+'.STARTED.json')).write_bytes(encoded(record))
        code=child.wait()
    record.update(exitCode=code,naturalSignal=-code if code<0 else None,controllerTermination=None,
                  endedAt=datetime.datetime.now(datetime.timezone.utc).isoformat(),durationMs=round((time.monotonic()-tick)*1000))
    for stream in ['stdout','stderr']:
        path=evidence/(str(index)+'.'+stream);record[stream]=pin(path.read_bytes(),str(path))
    (evidence/(str(index)+'.PROCESS.json')).write_bytes(encoded(record))
    require(code==0,'normal child failed; preserve evidence and partial outputs')


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--admission',required=True,type=Path)
    parser.add_argument('--sha256',required=True)
    parser.add_argument('--receipt-dir',required=True,type=Path)
    parser.add_argument('--resume-from',type=Path,help='exact original frozen failed-partial SEAL.json')
    parser.add_argument('--resume-sha256',help='ROOT-bound original partial seal SHA256')
    args=parser.parse_args()
    require(bool(args.resume_from)==bool(args.resume_sha256),'both original partial arguments required')
    env=normal_environment()
    # Fixed executable path from the normal Node environment; no test-mode flag.
    node=shutil.which('node');require(node is not None,'Node unavailable')
    admission=subprocess.run([node,str(ROOT/'tools/rebind-signed-inputs.mjs'),'--admit-rebound'if args.resume_from else '--admit',str(args.admission),args.sha256],cwd=ROOT,env=env,check=True,stdout=subprocess.PIPE)
    value=json.loads(admission.stdout)
    # Readonly environment/admission refusals precede the write-capacity gate.
    # apply_sources, begin_resume and every product child recheck it independently.
    require(shutil.disk_usage(ROOT).free>=40*1024**3,'free space below 40GiB')
    with ExitStack() as stack:
        if args.resume_from:
            plan=prepare_resume(ROOT,value,args.resume_from,args.resume_sha256,args.admission,args.sha256,stack)
            begin_resume(ROOT,plan,args.receipt_dir)
        else:
            plan=prepare(ROOT,value,stack)
            apply_sources(ROOT,plan,args.receipt_dir)
    # Reuse the normal producer and compiler; do not patch emitted JS/maps.
    commands=[[node,'tools/build-image-decoder.mjs','--signed-input'],
              [str(ROOT/'core/node_modules/.bin/pnpm'),'--dir','core','run','build'],
              [node,'tools/normalize-generated-paths.mjs','--build-record']]
    for i,command in enumerate(commands):
        if i<plan.get('firstCommand',0):continue
        normal_command(command,args.receipt_dir,i)
    require((ROOT/(str(Path(TOOLS['decoder']).parent.parent)+'/image-decoder-binding.mjs')).read_bytes()==plan['expectedBinding'],'decoder binding emission differs')
    for relative in ['core/packages/settings/video-settings/lib/types/audio-tail-clock.js','app/input/packages/dsh-delivery-results/lib/audio-tail-clock.js','core/packages/settings/video-settings/lib/index.js']:
        body=(ROOT/relative).read_bytes()
        require(all(v['after']['sha256'].encode() in body for k,v in value['files'].items() if k!='decoder'),'normal compiled consumer pin missing')
    for relative in GENERATED+PROTECTED: require((ROOT/relative).read_bytes()==plan['before'][relative][0],'preserved input changed')
    for relative,(body,mode) in plan['changes'].items():
        actual=ROOT/relative
        require(actual.read_bytes()==body and stat.S_IMODE(actual.lstat().st_mode)==mode,'rebound source changed during compilation')
    mutated={ROOT/p for p in plan['changes']}|{ROOT/TOOLS['decoder'],ROOT/(str(Path(TOOLS['decoder']).parent.parent)+'/image-decoder-binding.mjs')}
    for path,_,original in plan['held']:
        if path not in mutated:require(file_identity(path.lstat())==file_identity(original),'preserved input identity changed during compilation')
    check_admission_holds(value,external_only=True)
    require(all(not os.path.lexists(ROOT/p) for p in TOMBSTONES),'tombstone reappeared')
    (args.receipt_dir/'SOURCE-AND-NORMAL-OUTPUTS.json').write_bytes(encoded(dict(status='REBIND_COMPILED_PENDING_FREEZE_T6_CI',requestId=value['requestId'],sourceCommit=value['sourceCommit'],signing='NOT_RUN',appAssembly='NOT_RUN',install='NOT_RUN')))


if __name__=='__main__':
    main()
