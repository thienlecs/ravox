'use strict';
const {WebSocket}=require('ws');

// Measure a persistent connection (excluding the handshake), without creating a room.
function probe(raw, samples=20) {
  const url=new URL(raw);
  if (url.protocol==='http:') url.protocol='ws:';
  if (url.protocol==='https:') url.protocol='wss:';
  url.pathname='/ws';
  return new Promise((resolve,reject)=>{
    const ws=new WebSocket(url,{handshakeTimeout:4000});
    const rtts=[];
    let sent,timer;
    const deadline=setTimeout(()=>fail(Error('Probe timed out')),9000);
    function finish() { clearTimeout(deadline);clearTimeout(timer);ws.terminate() }
    function fail(err) { finish();reject(err) }
    function ping() {sent=performance.now();ws.send('{"m":"probe"}')}
    ws.on('error',fail);
    ws.once('open',ping);
    ws.once('close',()=>{if(rtts.length<samples) fail(Error('Disconnected'))});
    ws.on('message',bytes=>{
      const elapsed=performance.now()-sent;
      let msg;
      try { msg=JSON.parse(bytes) } catch { return fail(Error('Invalid reply')) }
      if(msg?.m!=='probe') return fail(Error('Expected a RAVOX probe reply'));
      rtts.push(elapsed);
      if (rtts.length<samples) { timer=setTimeout(ping,80);return; }
      finish();
      const jitter=rtts.slice(1).reduce((sum,x,i)=>sum+Math.abs(x-rtts[i]),0)/(samples-1);
      rtts.sort((a,b)=>a-b);
      const pct=p=>+rtts[Math.ceil(samples*p)-1].toFixed(2);
      resolve({host:url.host,region:msg.region,build:msg.build,samples,
        medianMs:pct(.5),p95Ms:pct(.95),jitterMs:+jitter.toFixed(2),tickHz:msg.tickHz});
    });
  });
}
module.exports={probe};
if (require.main===module) {
  const urls=process.argv.slice(2);
  if (!urls.length) urls.push('http://127.0.0.1:8787');
  Promise.all(urls.map(async url=>{
    try{return await probe(url)}
    catch(e){process.exitCode=1;return {host:url,error:e.message}}
  })).then(rows=>console.table(rows));
}
