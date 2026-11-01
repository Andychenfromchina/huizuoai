import test from 'node:test';
import assert from 'node:assert/strict';
import {createPublishOperationLifecycle} from '../../app/input/packages/dsh-platform-publish/lib/publish-operation-lifecycle.js';

for(const method of ['upload','completeBoundCompose'])for(const state of ['current','cancelled','revoked']) {
  test('HF19 original lifecycle '+method+' rechecks '+state+' authority after awaited UI work',async()=>{
    const lifecycle=createPublishOperationLifecycle(),abort=new AbortController();
    let revoked=false,writes=0,checks=0;
    const active=async()=>{checks++;if(revoked)throw Object.assign(Error('original authority revoked'),{code:'PLAN_REVOKED'});};
    const bound=lifecycle.bindAdapter({async [method](input){
      assert.equal(typeof input.assertActive,'function');
      await Promise.resolve(); // existing asynchronous UI/hover boundary
      if(state==='cancelled')abort.abort();
      if(state==='revoked')revoked=true;
      await input.assertActive();
      writes++;
      return {original:true};
    }});
    try{
      const operation=lifecycle.run(abort.signal,()=>bound[method]({platform:'wechat_channels'}),active);
      if(state==='current'){assert.deepEqual(await operation,{original:true});assert.equal(writes,1);assert.ok(checks>=3);}
      else {await assert.rejects(operation,e=>e.code===(state==='cancelled'?'PLATFORM_PUBLISH_CANCELLED':'PLAN_REVOKED'));assert.equal(writes,0);}
    }finally{await lifecycle.close();}
  });
}
