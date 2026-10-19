import { VideoProviderError } from './provider-config.js';

const headers = { 'content-type':'application/json; charset=utf-8', 'cache-control':'no-store', 'x-content-type-options':'nosniff' };
const reply = (res,status,body,extra={}) => { res.writeHead(status,{...headers,...extra}); res.end(JSON.stringify(body)); };
const deny = (res,code,status=403) => reply(res,status,{ok:false,error:{code,message:'视频配置请求被拒绝'}});

export function createVideoProviderRoute(store) {
  return async (req,res) => {
    const host=req.headers.host, peer=req.socket?.remoteAddress;
    let hostname;
    try { hostname=new URL('http://'+host).hostname; } catch {}
    if (typeof host!=='string' || !['localhost','127.0.0.1'].includes(hostname) ||
        typeof peer!=='string' || !(peer==='::1'||/^127(?:\.\d{1,3}){3}$/.test(peer)||/^::ffff:127(?:\.\d{1,3}){3}$/i.test(peer))) return deny(res,'LOOPBACK_ONLY');
    if (String(req.headers['sec-fetch-site']??'').toLowerCase()==='cross-site') return deny(res,'CROSS_SITE');
    try {
      const captured=store.capture();
      if (req.method==='GET' || req.method==='HEAD') {
        const catalog=await store.read(captured);
        res.writeHead(200,headers); res.end(req.method==='HEAD'?undefined:JSON.stringify({ok:true,...catalog})); return;
      }
      if (req.method!=='POST') return reply(res,405,{ok:false,error:{code:'METHOD_NOT_ALLOWED',message:'不支持该请求方式'}},{allow:'GET, HEAD, POST'});
      if (req.headers.origin!=='http://'+host) return deny(res,'SAME_ORIGIN_REQUIRED');
      if (!/^application\/json(?:\s*;|$)/i.test(String(req.headers['content-type']??''))) return deny(res,'CONTENT_TYPE',415);
      const chunks=[]; let size=0;
      for await (const chunk of req) {
        const bytes=Buffer.isBuffer(chunk)?chunk:Buffer.from(chunk); size+=bytes.length;
        if (size>16*1024) return deny(res,'BODY_TOO_LARGE',413);
        chunks.push(bytes);
      }
      let body;
      try { body=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks))); }
      catch { return deny(res,'INVALID_JSON',400); }
      captured.assertCurrent();
      let result;
      if (body?.action==='activate'&&Object.keys(body).sort().join(',')==='action,expectedRevision,operationId')
        result=await store.activate({operationId:body.operationId,expectedRevision:body.expectedRevision},captured);
      else if (body?.action==='read-operation'&&Object.keys(body).sort().join(',')==='action,operationId')
        result=await store.readOperation(body.operationId,captured);
      else result=await store.mutate(body,captured);
      captured.assertCurrent();reply(res,200,{ok:true,...result});
    } catch(error) {
      const known=error instanceof VideoProviderError;
      reply(res,known?error.status:500,{ok:false,error:{code:known?error.code:'VIDEO_CONFIG_UNAVAILABLE',message:'视频配置暂时不可用，请刷新后重试'}});
    }
  };
}

