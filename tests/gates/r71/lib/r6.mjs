// R71 gates: the R6 judge of one refusal ("每个拒绝都说明原因"). The field names are the Host's existing error shape
// (pipelines.mjs attention(): code, message, field, expected, hint, retryable, execution.state); chat A's
// R71-REASONS-ADDENDUM may add the member reason, which the judge then also requires (see contracts.mjs).
const CODE=/^[A-Z][A-Z0-9_]{2,99}$/;
// Generic texts R6 forbids: they say that something failed but not why.
// A specific subject ("就绪检查未能完成…READINESS_TIMEOUT") is not generic; a bare outcome is.
export const GENERIC=[/操作未完成/u,/^(?:任务|操作|请求)?未能完成[。.！!]?$/u,/发生(?:了)?(?:未知)?错误/u,/出错了/u,/^请稍后(?:再)?试/u,/unknown error/i,/something went wrong/i,/^error$/i];

/** @returns {string[]} what is missing from the refusal; [] when it explains itself. */
export function explainGaps(error,{inputError=false}={}){
  const gaps=[];
  if(!error||typeof error!=='object')return ['no error object'];
  if(!CODE.test(error.code??''))gaps.push(`code ${JSON.stringify(error.code)}`);
  const message=String(error.message??'');
  if(message.trim().length<6)gaps.push(`message too short: ${JSON.stringify(message)}`);
  if(message.trim()===error.code)gaps.push('message is only the code');
  for(const g of GENERIC)if(g.test(message))gaps.push(`generic message: ${message}`);
  if(typeof error.retryable!=='boolean')gaps.push('retryable is not stated');
  if(!['NOT_STARTED','STARTED','UNKNOWN','SETTLED','COMPLETED'].includes(error.execution?.state))gaps.push(`execution.state ${JSON.stringify(error.execution?.state)}`);
  if(inputError){
    if(error.execution?.state!=='NOT_STARTED')gaps.push(`an input error must be NOT_STARTED, got ${JSON.stringify(error.execution?.state)}`);
    if(error.retryable!==true)gaps.push('an input error must be retryable in the same task');
    if(typeof error.field!=='string'||!error.field)gaps.push('field is not named');
    if(error.expected===undefined||error.expected==='')gaps.push('expected value is not stated');
  }
  return gaps;
}
