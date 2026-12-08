import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import dgram from 'node:dgram';
import {Resolver} from 'node:dns/promises';
import {once} from 'node:events';
import {mkdtemp,readFile,rm,writeFile,realpath,rename} from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {installProxyFromEnvironment,proxyRouteFor} from '@deepseek-ai/dsh-http-proxy';
import {downloadMedia,mediaResultUrl,secureMediaFetch,verifyDownload} from '../lib/download-media.js';

test('direct and proxy collection uses the original TLS identity and the same task and file proof',async t=>{
  const root=await realpath(await mkdtemp(join(tmpdir(),'media-connect-')));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const name='media.fixture.test', publicIp='93.184.216.34', key=join(root,'key.pem'), cert=join(root,'cert.pem');
  const cnf=join(root,'openssl.cnf');
  await writeFile(cnf,'[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=ext\n[dn]\nCN='+name+'\n[ext]\nsubjectAltName=DNS:'+name+'\nbasicConstraints=critical,CA:TRUE\n');
  execFileSync('openssl',['req','-new','-x509','-newkey','rsa:2048','-nodes','-days','1','-config',cnf,'-keyout',key,'-out',cert],{stdio:'ignore'});
  const ca=await readFile(cert), bytes=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAOgDfqcAAAAASUVORK5CYII=','base64');
  const received=[],connects=[],questions=[];
  const origin=https.createServer({key:await readFile(key),cert:ca},(req,res)=>{
    received.push({host:req.headers.host,sni:req.socket.servername,path:req.url,credentials:req.headers.authorization});
    res.writeHead(200,{'content-type':'image/png','content-length':bytes.length});res.end(bytes);
  });
  origin.listen(0,'127.0.0.1');await once(origin,'listening');t.after(()=>{origin.closeAllConnections();origin.close()});
  const port=origin.address().port,url='https://'+name+':'+port+'/result';
  const proxy=http.createServer();const sockets=[];
  proxy.on('connect',(req,client,head)=>{
    sockets.push(client);connects.push(req.url);
    if(req.url!==publicIp+':'+port){client.end('HTTP/1.1 403 Forbidden\r\n\r\n');return;}
    // The fixture maps the one public address to our loopback TLS origin. Nothing leaves localhost.
    const upstream=net.connect(port,'127.0.0.1',()=>{client.write('HTTP/1.1 200 Connection established\r\n\r\n');if(head.length)upstream.write(head);client.pipe(upstream).pipe(client);});
    sockets.push(upstream);upstream.on('error',()=>client.destroy());client.on('error',()=>upstream.destroy());
  });
  proxy.listen(0,'127.0.0.1');await once(proxy,'listening');t.after(()=>{for(const s of sockets)s.destroy();proxy.close()});
  const dns=dgram.createSocket('udp4'),resolver=new Resolver({timeout:1000,tries:1});
  dns.on('message',(msg,peer)=>{
    const type=msg.readUInt16BE(msg.length-4);questions.push(type);
    const answer=Buffer.from(msg);answer.writeUInt16BE(0x8180,2);answer.writeUInt16BE(type===1?1:0,6);
    const address=Buffer.from(publicIp.split('.').map(Number));
    const resource=type===1?Buffer.concat([Buffer.from('c00c000100010000003c0004','hex'),address]):Buffer.alloc(0);
    dns.send(Buffer.concat([answer,resource]),peer.port,peer.address);
  });
  dns.bind(0,'127.0.0.1');await once(dns,'listening');resolver.setServers(['127.0.0.1:'+dns.address().port]);t.after(()=>dns.close());
  const task='existing-original-task';
  const transport=(proxied,opts={})=>({
    lookup:async()=>[{address:opts.localAddress??(proxied?'198.18.0.73':publicIp),family:4}],
    resolve4:opts.resolve4??resolver.resolve4.bind(resolver),resolve6:opts.resolve6??resolver.resolve6.bind(resolver),
    request(original,options,onResponse){
      if(!proxied){
        const checked=options.lookup;options={...options,lookup(host,o,cb){checked(host,o,(err,ip,family)=>{
          if(err)return cb(err);
          assert.equal(o.all?ip[0].address:ip,publicIp);
          cb(null,o.all?[{address:'127.0.0.1',family:4}]:'127.0.0.1',family);
        });}};
      }
      return https.request(original,{...options,ca},onResponse);
    }
  });
  async function collect(proxied){
    const outputDir=await realpath(await mkdtemp(join(root,'output-'))),checkpoints=[];
    const rawUrl=mediaResultUrl({id:task,status:'succeeded',content:{last_frame_url:url}},task,'last_frame');
    const signal=AbortSignal.timeout(10000);
    const item=await downloadMedia({rawUrl,outputDir,fileName:'result.bin',maxBytes:2048,kind:'last_frame',signal,
      assertCurrent(){},retries:0,collection:{taskId:task,resourceId:'last_frame',checkpoint(p){checkpoints.push(p);}},
      fetchImpl:(address,options)=>secureMediaFetch(address,options,transport(proxied))});
    await verifyDownload(item,()=>{},signal);
    assert.deepEqual(await readFile(item.temp),bytes);
    assert.equal(item.sha256,createHash('sha256').update(bytes).digest('hex'));assert.equal(item.progress.taskId,task);
    assert.equal(item.mime_type,'image/png');assert.ok(checkpoints.length);
    // Bytes alone cannot authorize a replaced file at the same pathname.
    await rename(item.temp,item.temp+'.held');await writeFile(item.temp,bytes);
    await assert.rejects(verifyDownload(item,()=>{},signal),{code:'PART_IDENTITY_CHANGED'});
    return item.sha256;
  }
  const direct=await collect(false);assert.deepEqual(connects,[]);assert.deepEqual(questions,[]);
  const guard={assertCurrent(){},signal:AbortSignal.timeout(3500)};
  await assert.rejects(secureMediaFetch(url,guard,transport(false,{localAddress:'198.18.0.73'})),{reason:'DNS_NON_PUBLIC'});
  assert.deepEqual(questions,[]);
  const dispose=await installProxyFromEnvironment({get(k){return k==='HTTPS_PROXY'?{value:'http://127.0.0.1:'+proxy.address().port}:undefined;}});
  try{
    assert.equal(proxyRouteFor(new URL(url)).proxied,true);
    assert.equal(await collect(true),direct);
    assert.deepEqual(connects,[publicIp+':'+port]);
    assert.ok(questions.includes(1)&&questions.includes(28));
    assert.deepEqual(received,[{host:name+':'+port,sni:name,path:'/result',credentials:undefined},{host:name+':'+port,sni:name,path:'/result',credentials:undefined}]);
    const control={assertCurrent(){},signal:AbortSignal.timeout(3500)};
    await assert.rejects(secureMediaFetch(url,control,transport(true,{localAddress:'10.0.0.1'})),{reason:'DNS_NON_PUBLIC'});
    await assert.rejects(secureMediaFetch(url,control,transport(true,{resolve4:async()=>['10.0.0.1'],resolve6:async()=>[]})),{reason:'DNS_NON_PUBLIC'});
    assert.equal(connects.length,1);
    await assert.rejects(secureMediaFetch('https://127.0.0.1/private',control,transport(true)),{reason:'LITERAL_NON_PUBLIC'});
    await assert.rejects(secureMediaFetch(url.replace(name,'wrong.fixture.test'),control,transport(true)),{code:'ERR_TLS_CERT_ALTNAME_INVALID'});
    assert.equal(received.length,2);
    t.diagnostic(JSON.stringify({task,sha256:direct,originGets:received.length,tunnels:connects,remoteQueryTypes:questions,remoteSites:0,create:0}));
  }finally{await dispose();}
});
