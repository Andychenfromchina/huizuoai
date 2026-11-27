import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const root=fileURLToPath(new URL('../../',import.meta.url));
const media=join(root,'app/input/packages/dsh-local-media-drawing');
const require=createRequire(new URL('../../packages/client/file-upload/package.json',import.meta.url));
const ts=require('typescript');
const source=readFileSync(join(root,'packages/settings/video-settings/src/engine.ts'),'utf8');
const start=source.indexOf('  // Same word-boundary'),end=source.indexOf('  const style = getStyle',start);
assert.ok(start>=0&&end>start);
const code=ts.transpileModule('export function make(){'+source.slice(start,end)+'return subtitlePieces}',{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText;
const exports={};new Function('exports',code)(exports);
const jsPieces=exports.make();
const python=process.env.BAISHANG_PYTHON??'python3';
function pyPieces(texts,gaps,capacity){
 const script="import sys,json;sys.path.insert(0,sys.argv[1]);sys.addaudithook(lambda event,args: (_ for _ in ()).throw(RuntimeError('UNAUDITED_SPAWN:'+event)) if event in ('subprocess.Popen','os.fork','os.forkpty','os.posix_spawn','os.exec','os.system') else None);from render_subtitle_png import _subtitle_pieces;args=json.loads(sys.argv[2]);print(json.dumps(_subtitle_pieces(args['texts'],args['gaps'],args['capacity'])))";
 const result=spawnSync(python,['-B','-c',script,media,JSON.stringify({texts,gaps,capacity})],{encoding:'utf8'});
 assert.equal(result.status,0,result.stderr);return JSON.parse(result.stdout);
}
const linkers=new Set([...'跟和與与及並并而而且然後然后之後因为因為所以按照根據根据把被從从到對对讓让將将']);
for(const [name,texts,capacity,expected,gaps=texts.map(()=>0)] of [
 ['connector-after-automation',[...'跟传统的自动化剪机跟发布系统区别在哪里呢'],12,['跟传统的自动化剪机','跟发布系统区别在哪里呢']],
 ['connector-after-script',[...'它只是一套脚本按照你发给它的素材'],12,['它只是一套脚本','按照你发给它的素材']],
 ['authored-long-sentence',[...'第一句是市场年增长百分之二百八十七'],12,['第一句是市场年增长','百分之二百八十七']],
 ['pause-does-not-create-orphan',['它','是','會','思','考','的'],12,['它是會思考的'],[0,200,1000,0,0,540]],
]){
 test(`${name}: semantic boundaries match Python and TypeScript`,()=>{
  const js=jsPieces(texts,gaps,capacity),py=pyPieces(texts,gaps,capacity);
  assert.deepEqual(js,py);
  const cues=js.map(([a,b])=>texts.slice(a,b).join(''));
  assert.deepEqual(cues,expected);
  assert.equal(cues.join(''),texts.join(''));
  assert.ok(cues.every(text=>[...text].length<=capacity),JSON.stringify(cues));
  for(const [index,text] of cues.entries()){
   const last=[...text].at(-1);
   assert.ok(!linkers.has(last),`cue ${index} ends with linker: ${text}; all=${JSON.stringify(cues)}`);
  }
 });
}
