import test from 'node:test';
import assert from 'node:assert/strict';
import {React,domFixture,sourceModules} from './membership-login-task-recovery-r1-fixture.mjs';

async function render(t,{elapsed=31_000,closed=false,content=false,messages=0,tools=0}={}){
 const dom=await domFixture(t);t.mock.method(Date,'now',()=>1_000_000);
 const actual=sourceModules({'@deepseek-ai/dsh-client-ui-primitives':{IconChevronDownOutlineRegular:()=>null}});
 const {TurnProcessNodeView}=actual('core/packages/client/ui-chat/src/client/chat/TurnProcessNodeView.tsx');
 const turn={status:closed?'closed':'open',start:{time:1_000_000-elapsed},
  ...(closed?{end:{time:1_000_000,data:{reason:{kind:'completed'}}}}:{})};
 const node={location:{kind:'turn',turn},data:{turn:1,messageCount:messages,toolCallCount:tools,subagentCount:0}};
 await dom.render(React.createElement(TurnProcessNodeView,{node,t:key=>key,
  turnProcess:{foldable:false,open:true,hasContent:content,setOpen(){}}}));
 return dom.container;
}
test('short text without visible progress shows slow-response status after 30 seconds',async t=>{
 const node=await render(t);assert.match(node.textContent,/message\.turnProcess\.slowResponse/);
});
for(const options of [{elapsed:29_000},{closed:true},{content:true},{messages:1},{tools:1}])
 test('slow hint preserves pending, completed and meaningful progress boundaries '+JSON.stringify(options),async t=>{
  const node=await render(t,options);assert.doesNotMatch(node.textContent,/message\.turnProcess\.slowResponse/);
 });
