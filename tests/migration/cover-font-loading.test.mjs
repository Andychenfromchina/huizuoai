import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import ts from '../../core/node_modules/typescript/lib/typescript.js';

const source=readFileSync(new URL('../../core/packages/client/ui-settings-video/src/client/CoverDraftPreview.tsx',import.meta.url),'utf8');
const compiled=ts.transpileModule(source+'\nexport {DraftCover};',{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022}}).outputText;
const jsx=(type,props)=>({type,props});
function load(){const effects=[],exports={};vm.runInNewContext(compiled,{exports,require(name){
  if(name==='react')return {useId:()=>':id:',useMemo:f=>f(),useState:()=>[undefined,()=>{}],useEffect:f=>effects.push(f)};
  if(name==='react/jsx-runtime')return {jsx,jsxs:jsx,Fragment:'fragment'};
  return {default:{},Button:'button',Checkbox:'checkbox'};
},document:{createElement:()=>({getContext:()=>null})},Image:class{}});return {exports,effects};}
const text={fontId:'user-font',fontSizePx:32,sizeMode:'manual',x:.5,y:.5,align:'center',maxLines:2,lineSpacingPx:0,stroke:{enabled:false,widthPx:0}};
const style={canvas:{width:1080,height:1440},background:{cropPolicy:'classic',fit:'cover',zoom:1,focusX:.5,focusY:.5,autoBrightness:false,brightness:1,gradient:{enabled:false}},
  safeInset:.1,textMaxWidth:.8,overflow:'warn',title:text,subtitle:{...text,enabled:false}};
const props={style,content:{title:'Example'},fonts:[],portraitSrc:'portrait',source:{width:1497,height:1996},guides:false,label:'sample',context:null,t:k=>k};
function flatten(node){return !node||typeof node!=='object'?[node]:[node,...[node.props?.children].flat(Infinity).flatMap(flatten)];}
test('unloaded or failed font catalog is not reported as an unavailable selected font',()=>{
  const {exports}=load();
  for(const [fontStatus,message] of [['unknown','resourcesNotLoaded'],['loading','resourcesLoading'],['error','resourcesError']]){
    const nodes=flatten(exports.DraftCover({...props,fontStatus}));
    assert.ok(nodes.includes(message));assert.ok(!nodes.includes('missingFont'));
    assert.ok(!nodes.some(n=>n?.type==='text'));
  }
});
test('ready catalog preserves a missing-font warning and uses an available exact font without changing selection',()=>{
  const {exports}=load(),before=JSON.stringify(style);
  assert.ok(flatten(exports.DraftCover({...props,fontStatus:'ready'})).includes('missingFont'));
  const nodes=flatten(exports.DraftCover({...props,fontStatus:'ready',fonts:[{fontId:'user-font',family:'Chosen family',style:'Regular',available:true}]}));
  assert.ok(!nodes.includes('missingFont'));assert.ok(nodes.some(n=>n?.type==='text'));
  assert.equal(JSON.stringify(style),before);
});
test('opening the cover sample requests the existing font read only while unknown and allowed',()=>{
  for(const fontStatus of ['unknown','loading','ready','error'])for(const busy of [false,true]){
    const {exports,effects}=load();let calls=0;
    exports.CoverDraftPreview({current:style,adjacent:undefined,content:props.content,fonts:[],fontStatus,loadFonts:async()=>{calls++;},portraitSrc:'portrait',t:k=>k,currentOrientation:'vertical',guides:false,onGuidesChange(){},busy});
    for(const effect of effects)effect();
    assert.equal(calls,fontStatus==='unknown'&&!busy?1:0);
  }
});
