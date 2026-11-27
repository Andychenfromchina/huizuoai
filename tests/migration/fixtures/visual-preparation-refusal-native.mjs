import {readFileSync} from 'node:fs';

// Preserve the real 611/612 -> 669/670 -> 678/679 event structure;
// only fixture identities and the already-validated fixture plan are substituted.
export function visualPreparationRefusalEvents({task,operationId,attemptId,plan,durableJobId,pipelineId='seedance:fixture',sourceSha256,clockRefusal=false}) {
  const events=JSON.parse(readFileSync(new URL('./visual-preparation-refusal-native-20261114.json',import.meta.url))).events;
  if(clockRefusal)events.push(...JSON.parse(readFileSync(new URL('./visual-clock-refusal-native-20261114.json',import.meta.url))).events);
  const fullPlan={operationId,...structuredClone(plan)};
  for(const event of events){
    const data=event.data;
    if(data.requestTrace)data.requestTrace.sessionId=task.sessionId;
    if(event.type==='request/images')data.sessionId=task.sessionId;
    const rewrite=(name)=>JSON.stringify(name==='produce_video'?{selectionPlan:fullPlan}:{jobId:durableJobId,mode:'postprocess'});
    if(event.type==='tool/call')data.arguments=rewrite(data.name);
    if(event.type==='assistant/message')for(const block of data.message.content)block.arguments=rewrite(block.name);
    if(event.seq===670||event.seq===723){
      const result=JSON.parse(data.message.content[0].text);
      Object.assign(result,{pipeline:pipelineId,jobId:durableJobId,localJobId:task.taskId,selectionPlan:fullPlan});
      Object.assign(result.selection,{task:structuredClone(task),operationId,attemptId,sourceSha256});
      data.message.content[0].text=JSON.stringify(result);
    }
  }
  return events;
}
