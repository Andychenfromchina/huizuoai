import { spawn } from 'node:child_process';

/** Own only the new detached process group. Group absence is not an inherited-writer lease. */
export async function runMediaProcess(executable, args, { signal, cwd, timeoutMs = 120000, onLifecycle = () => {}, stdoutSink, stderrSink, stdoutLimit = 16 * 1024 * 1024, ready } = {}) {
  if (signal?.aborted) throw Object.assign(new Error('RENDER_CANCELLED'), { code: 'RENDER_CANCELLED' });
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) throw Object.assign(new Error('RENDER_TIMEOUT'), { code: 'RENDER_TIMEOUT' });
  const started = performance.now();
  return await new Promise(resolve => {
    const out = [], errHead = [], errTail = [], secondary = [];
    const logHalfLimit = 8 * 1024 * 1024;
    let stderrBytes = 0, headBytes = 0, tailBytes = 0;
    const readyAbort=new AbortController();
    let readyAbandoned=false,readyTimer, readyPending=false, readyDone=!ready, readyBytes=Buffer.alloc(0), readyObservation=null;
    let proc, timer, pollTimer, killTimer, drainTimer, stdoutBytes = 0, primary, settled = false;
    let directChildReaped = false, closed = false, exitCode = null, childSignal = null, groupAbsent = false, stopping = false;
    const report = value => { try { onLifecycle(value); } catch (error) { secondary.push({ stage: 'lifecycle', code: error?.code ?? 'LIFECYCLE_FAILED' }); } };
    const groupState = () => {
      if (!proc?.pid || groupAbsent) return 'ABSENT';
      try { process.kill(-proc.pid, 0); return 'PRESENT'; }
      catch (error) {
        if (error?.code === 'ESRCH') { groupAbsent = true; return 'ABSENT'; }
        secondary.push({ stage: 'group-probe', code: error?.code ?? 'PROBE_FAILED' }); return 'UNKNOWN';
      }
    };
    const signalGroup = kind => {
      if (!proc?.pid || groupAbsent) return;
      try { process.kill(-proc.pid, kind); }
      catch (error) {
        if (error?.code === 'ESRCH') groupAbsent = true;
        else secondary.push({ stage: kind, code: error?.code ?? 'SIGNAL_FAILED' });
      }
    };
    const workerFailed = () => directChildReaped && (exitCode !== null && exitCode !== 0 || childSignal !== null);
    const noteDrain = reason => { if (workerFailed()) secondary.push({stage:'writer-drain',code:reason}); else primary ??= reason; };
    const settle = () => {
      if (settled || readyPending && !readyAbandoned) return;
      if (ready && !readyDone && !primary) noteDrain('EDIT_WRITER_UNKNOWN');
      settled = true;
      clearTimeout(timer); clearTimeout(readyTimer); clearTimeout(killTimer); clearTimeout(drainTimer); clearInterval(pollTimer);
      signal?.removeEventListener('abort', abort);
      const group = groupState();
      const quiescence = !proc?.pid ? 'NOT_STARTED' : directChildReaped && closed && group === 'ABSENT' ? 'GROUP_STOPPED' : 'UNKNOWN';
      if (quiescence === 'UNKNOWN') noteDrain('RENDER_WRITER_DRAIN_UNKNOWN');
      // Diagnostic sinks receive the bounded head/tail once, after pipe collection.
      // The gap is explicit in process.json; structured stdout is never truncated.
      const stderrChunks = [...errHead, ...errTail];
      try { if (stderrSink) for (const chunk of stderrChunks) stderrSink(chunk); }
      catch (error) { primary ??= error?.code ?? 'EDIT_INGEST_CONTRACT_INVALID'; }
      const result = { argv: [executable, ...args], pid: proc?.pid ?? null, exitCode, signal: childSignal,
        ready: ready ? {completed:readyDone,timeoutMs:Math.min(timeoutMs,ready.timeoutMs??10000),bytes:readyBytes.toString('base64'),observation:readyObservation} : undefined,
        stdout: Buffer.concat(out).toString(), stdoutBytes, stderr: Buffer.concat(stderrChunks).toString(),
        stderrBytes, stderrHeadBytes: headBytes, stderrTruncatedBytes: stderrBytes - headBytes - tailBytes,
        ...(primary ? { error: primary } : {}),
        processControl: { schemaVersion: 1, directChildReaped, closeObserved: closed, processGroup: proc?.pid ?? null,
          groupState: group, quiescence, writerTree: proc?.pid ? 'NOT_PROVEN' : 'NOT_STARTED',
          terminationGraceMs: 2000, drainGraceMs: 3000, elapsedMs: performance.now() - started, secondary } };
      // A late close cannot turn the already recorded UNKNOWN into a successful cleanup proof.
      proc?.stdout?.destroy(); proc?.stderr?.destroy(); proc?.stdio?.[3]?.destroy(); proc?.unref();
      report({ phase: 'settled', processControl: result.processControl });
      resolve(result);
    };
    const finishDrain=()=>{readyAbandoned=true;readyAbort.abort();settle();};
    const poll = () => { if (!settled && directChildReaped && closed && groupState() === 'ABSENT') settle(); };
    const stop = reason => {
      if (settled) return;
      readyAbandoned=true;readyAbort.abort();
      if (reason) noteDrain(reason);
      if (stopping) return;
      stopping = true;
      signalGroup('SIGTERM');
      killTimer = setTimeout(() => { signalGroup('SIGKILL'); poll(); }, 2000);
      drainTimer = setTimeout(finishDrain, 5000);
      pollTimer = setInterval(poll, 25);
      poll();
    };
    const abort = () => stop('RENDER_CANCELLED');
    try {
      proc = spawn(executable, args, { cwd, shell: false, detached: true,
        env: { PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8' }, stdio: ready ? ['ignore','pipe','pipe','pipe'] : ['ignore','pipe','pipe'] });
    } catch (error) {
      primary = 'MEDIA_PROCESS_SPAWN_FAILED'; secondary.push({ stage: 'spawn', code: error?.code ?? 'SPAWN_FAILED' }); settle(); return;
    }
    report({ phase: 'spawned', pid: proc.pid ?? null, processGroup: proc.pid ?? null });
    if (ready) {
      readyTimer=setTimeout(()=>stop('EDIT_WRITER_UNKNOWN'),Math.min(timeoutMs,ready.timeoutMs??10000));
      proc.stdio[3].on('data',chunk=>{
        if(settled)return;
        if(readyBytes.length+chunk.length>1024){stop('EDIT_WRITER_CONTROL_INVALID');return;}
        readyBytes=Buffer.concat([readyBytes,chunk]);
        if(readyBytes.indexOf(10)!==-1 && readyBytes.indexOf(10)!==readyBytes.length-1)stop('EDIT_WRITER_CONTROL_INVALID');
      });
      proc.stdio[3].once('error',()=>stop('EDIT_WRITER_UNKNOWN'));
      proc.stdio[3].once('end',()=>{
        if(settled||readyAbandoned)return;
        if(!readyBytes.length || readyBytes.at(-1)!==10 || readyBytes.subarray(0,-1).includes(10)){stop('EDIT_WRITER_CONTROL_INVALID');return;}
        readyPending=true;
        Promise.resolve().then(()=>ready.accept(readyBytes,readyAbort.signal)).then(value=>{readyObservation=value;readyDone=true;clearTimeout(readyTimer);},error=>{stop(error?.code??'EDIT_WRITER_CONTROL_INVALID');}).finally(()=>{readyPending=false;poll();});
      });
    }

    proc.stdout.on('data', data => {
      if (settled || stopping && primary) return;
      stdoutBytes += data.length;
      if (stdoutBytes > stdoutLimit) { stop('RENDER_LOG_LIMIT'); return; }
      if (stdoutSink) {
        try { stdoutSink(data); } catch (error) { stop(error?.code ?? 'EDIT_INGEST_CONTRACT_INVALID'); }
      } else out.push(data);
    });
    proc.stderr.on('data', data => {
      if (settled) return;
      stderrBytes += data.length;
      const headLength = Math.min(data.length, logHalfLimit - headBytes);
      if (headLength) { errHead.push(data.subarray(0, headLength)); headBytes += headLength; }
      if (headLength < data.length) {
        const tail = data.subarray(headLength); errTail.push(tail); tailBytes += tail.length;
        while (tailBytes > logHalfLimit) {
          const discard = Math.min(errTail[0].length, tailBytes - logHalfLimit);
          if (discard === errTail[0].length) errTail.shift();
          else errTail[0] = errTail[0].subarray(discard);
          tailBytes -= discard;
        }
      }
    });
    proc.on('error', error => {
      if (settled) return;
      primary ??= 'MEDIA_PROCESS_SPAWN_FAILED'; secondary.push({ stage: 'process-error', code: error?.code ?? 'PROCESS_ERROR' });
      if (!proc.pid) settle(); else stop();
    });
    proc.once('exit', (code, childExitSignal) => {
      if (settled) return;
      directChildReaped = true; exitCode = code; childSignal = childExitSignal;
      if (groupState() !== 'ABSENT') stop('RENDER_WRITERS_ACTIVE');
      else if (!stopping) {
        // close normally follows exit after buffered pipe delivery; it too has a bound.
        stopping = true; drainTimer = setTimeout(finishDrain, 3000); pollTimer = setInterval(poll, 25);
      }
      poll();
    });
    proc.once('close', (code, childExitSignal) => {
      if (settled) return;
      closed = true;
      // A successful spawn's close follows reaping; spawn-error close is not a child identity.
      if (proc.pid) { directChildReaped = true; exitCode = code; childSignal = childExitSignal; }
      if (groupState() === 'ABSENT') settle(); else stop('RENDER_WRITERS_ACTIVE');
    });
    signal?.addEventListener('abort', abort, { once: true });
    timer = setTimeout(() => stop('RENDER_TIMEOUT'), timeoutMs);
    if (signal?.aborted) abort();
  });
}

