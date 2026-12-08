#!/usr/bin/env node

import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

function directExec(workspace, text, messageId, turn, time) {
  return {
    callId: `call-${turn}`,
    rootCallId: `root-${turn}`,
    agent: {
      session: {
        header: { cwd: workspace },
        events: [
          { type: "turn/start", data: { turn } },
          {
            type: "user/message",
            time,
            data: {
              id: messageId,
              role: "user",
              source: { kind: "user", rpcId: `rpc-${turn}`, clientTimeZone: "Asia/Shanghai" },
              content: [{ type: "text", text }]
            }
          }
        ]
      }
    }
  };
}

const input = JSON.parse(process.argv[2]);
const toolsModule = await import(pathToFileURL(input.tools_path).href);
const executorModule = await import(pathToFileURL(input.executor_path).href);
const authority = await toolsModule.createRightsAuthorityStore(input.authority_path);
try {
  const registered = [];
  toolsModule.registerGenerationTools(
    { tools: { register(tool) { registered.push(tool); } } },
    {},
    input.workspace,
    async () => ({}),
    authority
  );
  const rightsTool = registered.find((tool) => tool.name === toolsModule.ARK_RIGHTS_CONFIRM_TOOL);
  const paidTool = registered.find((tool) => tool.name === toolsModule.ARK_PAID_AUTHORIZE_TOOL);
  if (!rightsTool || !paidTool) throw new Error("Host rights confirmation or paid authorization tool is unavailable");

  const rightsText = executorModule.rightsAttestationAuthorizationText(
    input.task_id, input.version, input.character_name
  );
  const rightsReceipt = await rightsTool.execute(
    {
      taskId: input.task_id,
      version: input.version,
      characterName: input.character_name,
      rightsPath: input.rights_path
    },
    directExec(
      input.workspace, rightsText, input.rights_message_id,
      input.rights_turn, input.rights_time_ms
    )
  );

  const jobBytesBefore = await readFile(input.job_absolute_path);
  const job = JSON.parse(jobBytesBefore);
  job.rights_attestation.sha256 = rightsReceipt.rights_sha256;
  await writeFile(input.job_absolute_path, `${JSON.stringify(job, null, 2)}\n`, { mode: 0o600 });
  const jobDigest = executorModule.canonicalDigest(job);
  const profile = executorModule.governedProfile(
    job.settings.model, job.settings.duration_seconds
  );
  const paidText = executorModule.paidApprovalAuthorizationText(job, jobDigest, profile);
  const paidReceipt = await paidTool.execute(
    { jobPath: input.job_path, approvalPath: input.approval_path },
    directExec(
      input.workspace, paidText, input.paid_message_id,
      input.paid_turn, input.paid_time_ms
    )
  );
  process.stdout.write(`${JSON.stringify({
    rights_text: rightsText,
    paid_text: paidText,
    job_digest: jobDigest,
    rights_receipt: rightsReceipt,
    paid_receipt: paidReceipt,
    authority_schema_version: authority.schemaVersion
  })}\n`);
} finally {
  authority.close();
}
