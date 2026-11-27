// R71 gates: the names the gates rely on from the other chats' contracts. PROVISIONAL until those contracts land
// (4 Nov 12:00) and are aligned (R71-ALIGNMENT.md). A gate reads names only from here, so aligning a name is a one-line
// change, never a test rewrite. Each entry says whose contract fixes it. An environment variable can override any entry
// for a candidate under review: R71_CONTRACT_<KEY>=<value> (dots in the key become underscores, upper case).
const PROVISIONAL={
  // C — R71-RESUME-CONTRACT (R1.2): the refusal of a start whose readiness check could not finish.
  'readiness.unverifiedCode':'TASK_READINESS_UNVERIFIED',
  // C — R71-RESUME-CONTRACT §1.3: after the person's plain 「继续」 the model repeats the task's tool; the resolver picks
  // the task. 'ORIGINAL' = the original call's arguments (C's own tests); any JSON object = those arguments.
  'resume.tool':'produce_video',
  'resume.args':'ORIGINAL',
  // D — R71-DELIVERY-QUEUE-CONTRACT (R2/R4): the delivery-check queue module, its startup sweep and its mode setting.
  'delivery.module':'app/input/packages/dsh-delivery-results/lib/delivery-check-queue.js',
  'delivery.create':'createDeliveryCheckQueue',
  'delivery.modes':'off,observe,auto',
  'delivery.boundMs':'60000',
  // E — plan validator contract r71-e4.1 §2: the one shared module; checkSelectionPlan(plan, binding) and
  // checkDialoguePlan(dialogue, binding, words|null, ranges); planSchemaDrift(schema, {host}).
  'plan.module':'packages/settings/video-settings/src/selection-plan-contract.js',
  'plan.validate':'checkSelectionPlan',
};
export function contract(key){
  const env=process.env['R71_CONTRACT_'+key.replace(/\./g,'_').toUpperCase()];
  if(env!==undefined)return env;
  if(!(key in PROVISIONAL))throw new Error(`no R71 contract entry ${key}`);
  return PROVISIONAL[key];
}
export const contractJson=key=>JSON.parse(contract(key));
// The arguments of the model's call after 「继续」: the original call's own arguments, or the contract's fixed object.
export const resumeArgs=original=>contract('resume.args')==='ORIGINAL'?structuredClone(original):contractJson('resume.args');
