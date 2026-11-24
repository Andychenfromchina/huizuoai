import test from 'node:test';
import assert from 'node:assert/strict';
const host=await import('../../packages/settings/video-settings/lib/typert.host.js');
const remote=await import('../../packages/settings/video-settings/lib/typert.remote-client.js');
const descriptors=[host.TYPERT.invocations,remote.default.descriptors];
const base={ok:true,ownerKey:'a'.repeat(64),ownerEpoch:'epoch'};
const item={schema_version:'huizuo-needs-action.v1',itemId:'item-1',kind:'PARTIAL',taskId:'task',workId:'work',version:1,title:'原视频',
  reason:{reasonId:'PARTIAL_DELIVERY_COVER',text:'部分交付：视频可播放，封面未能打开。',nextAction:'查看文件'},
  action:{kind:'OPEN_CARD',label:'查看文件',args:{workId:'work',version:1}},createdAt:'2026-11-04T00:00:00.000Z',updatedAt:'2026-11-04T00:00:00.000Z'};
const log={at:'2026-11-04T00:00:00.000Z',taskId:'task',stage:'card',version:1,trigger:'SWEEP',
  evidence:[{kind:'work_version',ref:'work',ok:true}],result:'PARTIAL',reasonId:'PARTIAL_DELIVERY_COVER',mode:'auto'};

test('R71 delivery-check requests and results use the same additive wire on both faces',()=>{
  for(const rows of descriptors){
    const method=rows.find(row=>row.method==='works'),input=method.parameters[0].codec.create(),output=method.result.create();
    for(const request of [
      {action:'deliveryCheck.getMode',ownerEpoch:'epoch'},
      {action:'deliveryCheck.setMode',ownerEpoch:'epoch',mode:'observe'},
      {action:'deliveryCheck.sweep',ownerEpoch:'epoch'},
      {action:'deliveryCheck.logs',ownerEpoch:'epoch',taskId:'task'},
    ])assert.deepEqual(input.parse(request),request);
    assert.equal(input.safeParse({action:'deliveryCheck.setMode',ownerEpoch:'epoch',mode:'sometimes'}).success,false);
    for(const response of [
      {...base,action:'deliveryCheck.getMode',mode:'auto'},
      {...base,action:'deliveryCheck.setMode',mode:'observe'},
      {...base,action:'deliveryCheck.list',mode:'auto',items:[item]},
      {...base,action:'deliveryCheck.logs',items:[log]},
      {...base,action:'list',items:[],nextCursor:null},
      {...base,action:'list',items:[],nextCursor:null,needsAction:[item],deliveryMode:'auto'},
    ])assert.deepEqual(output.parse(response),response);
    for(const action of ['deliveryCheck.getMode','deliveryCheck.setMode','deliveryCheck.list','deliveryCheck.sweep','deliveryCheck.logs']){
      const failure={ok:false,action,error:{code:'DELIVERY_CHECK_FAILED',message:'Operation unavailable.',retryable:false}};
      assert.deepEqual(output.parse(failure),failure);
    }
    assert.equal(output.safeParse({...base,action:'list',items:[],nextCursor:null,deliveryMode:'sometimes'}).success,false);
    assert.equal(output.safeParse({...base,action:'list',items:[],nextCursor:null,needsAction:[{...item,kind:'UNKNOWN'}]}).success,false);
    assert.equal(output.safeParse({...base,action:'deliveryCheck.getMode',mode:'sometimes'}).success,false);
    assert.equal(output.safeParse({...base,action:'deliveryCheck.logs',items:[{...log,trigger:'RENDER_UNKNOWN'}]}).success,false);
  }
});
