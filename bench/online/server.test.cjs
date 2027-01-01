'use strict';
const {test}=require('node:test');
const {once}=require('node:events');
const assert=require('node:assert/strict');
const {setTimeout:delay}=require('node:timers/promises');
const {WebSocket}=require('ws');
const {createServer}=require('../../server.js');
const {createEngine}=require('../../server/engine.cjs');
const {probe}=require('../../server/probe.cjs');

async function serve(t,options={}) {
  const server=createServer({region:'test',maxRooms:2,...options});
  t.after(()=>server.shutdown());
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  return 'http://127.0.0.1:'+server.address().port;
}
async function client(url,code,snap=60,extra={}) {
  const ws=new WebSocket(url+'/ws',{origin:url});
  const events=[],packets=[];
  ws.on('message',(b,bin)=>bin?packets.push(b.readUInt32LE(1)):events.push(JSON.parse(b)));
  const send=d=>ws.send(JSON.stringify(d));
  async function until(predicate){
    for(let i=0;i<200;i++) {
      const msg=events.find(predicate);
      if(msg) return msg;
      await delay(10);
    }
    throw Error('No match: '+events.map(e=>e.m).join(','));
  }
  await once(ws,'open');
  send({m:code?'join':'create',code,name:'Tester',skin:1,...extra});
  const welcome=await until(e=>e.m==='welcome'||e.m==='reject'||e.m==='resumed');
  if(welcome.id) send({m:'rules_v1',arena:13,snap});
  return {ws,send,until,events,packets,...welcome};
}

test('probe, health and static files',async t=>{
  const url=await serve(t);
  assert.equal((await probe(url,4)).region,'test');
  const res=await fetch(url,{method:'HEAD'});
  assert.ok(+res.headers.get('content-length')>1000000);
  assert.equal((await fetch(url+'/server.js')).status,404);
  assert.equal((await (await fetch(url+'/api/health')).json()).rooms,0);
  assert.equal((await client(url,'ZZZZ')).k,'stRoomNotFound');
});
test('LAN uses distinct three-character codes, accepts lowercase and rejects malformed joins',async t=>{
  const url=await serve(t,{lan:true});
  const a=await client(url), other=await client(url);
  assert.match(a.code,/^[A-Z2-9]{3}$/);
  assert.notEqual(other.code,a.code);
  assert.equal((await client(url,a.code.toLowerCase())).code,a.code);
  for (const bad of [a.code.slice(0,2),a.code+'X',a.code+'!'])
    assert.equal((await client(url,bad)).k,'stRoomNotFound');
  assert.equal((await (await fetch(url+'/api/health')).json()).lan,true);
});
test('LAN clock reduces steady delay, protects against loss and jitter, and recovers',()=>{
  const src=require('../../server/engine.cjs').html.toString();
  let now=0;
  const clock=require('node:vm').runInNewContext('({'+src.slice(src.indexOf('  onSnapshotClock('),src.indexOf('  getTurnFields()'))+'})',
    {performance:{now:()=>now},Feel:{hitStopTimer:0,slowMoTimer:0}});
  for(const fast of [true,false]){
    Object.assign(clock,{transport:'ws',hostConn:{fast},pingMs:6});
    function run(lan){
      clock.lan=lan;
      let steady,loss,jitter;
      for(let i=0;i<600;i++){
        if(i===150||i===151)continue;
        const t=Math.round(i*1000/60);
        now=t+(i>=240&&i<360?[0,6,1,7][i%4]:0);
        clock.onSnapshotClock(t,i===0,i===152?2:0);
        if(i===120)steady=clock.interpDelayMs;
        if(i===160)loss=clock.interpDelayMs;
        if(i===320)jitter=clock.interpDelayMs;
      }
      return {steady,loss,jitter,recovered:clock.interpDelayMs};
    }
    const normal=run(false),lan=run(true);
    assert.ok(lan.steady>=1000/60 && lan.steady<20 && lan.steady<normal.steady);
    assert.ok(lan.loss>30 && lan.jitter>28 && Math.abs(lan.recovered-lan.steady)<1);
  }
});
test('rooms, mixed rates, guest rights, promotion, cleanup',async t=>{
  const url=await serve(t),a=await client(url),b=await client(url,a.code,30);
  assert.equal(a.code.length,4);
  const other=await client(url);
  assert.notEqual(other.code,a.code);
  b.send({m:'cmd',act:'start_match'});
  b.send({m:'ping',ts:7});
  await b.until(e=>e.m==='pong'&&e.ts===7);
  assert.ok(!b.events.some(e=>e.m==='start'));
  a.send({m:'cmd',act:'start_match'});
  await b.until(e=>e.m==='start');
  assert.equal((await client(url,a.code)).k,'stRejectPlaying');
  await delay(1200);
  assert.ok(a.packets.length>45);
  assert.ok(Math.abs(a.packets.length-2*b.packets.length)<=2);
  for(const c of [a,b]) c.packets.forEach((n,i)=>assert.equal(n,i+1));
  assert.equal(other.packets.length,0);
  a.ws.close();
  await b.until(e=>e.m==='lobby'&&e.leaderId===b.id);
  b.ws.close();other.ws.close();
  for(let i=0;i<50;i++){
    const status=await (await fetch(url+'/api/health')).json();
    if(!status.rooms)return;
    await delay(20);
  }
  assert.fail('Room leak');
});
test('three player FFA continues under a new leader',async t=>{
  const url=await serve(t),a=await client(url),b=await client(url,a.code),c=await client(url,a.code);
  a.send({m:'cmd',act:'start_match'});
  await c.until(e=>e.m==='start');
  a.ws.close();
  await b.until(e=>e.m==='leader'&&e.leaderId===b.id);
  const before=c.packets.length;
  await delay(300);
  assert.ok(c.packets.length>before+5);
  assert.equal(c.events.at(-1).m==='lobby',false);
});
test('headless simulation, bots and round transitions',()=>{
  const api=createEngine();
  api.initRoom('TEST',{sendBin(){},sendJson(){},closePeer(){}});
  api.addClient('one','One',0,true);
  api.onClientMessage('one',{m:'rules_v1',arena:13});
  for(let i=0;i<3;i++)api.onClientMessage('one',{m:'cmd',act:'add_bot',diff:'normal'});
  api.onClientMessage('one',{m:'cmd',act:'start_match'});
  for(let i=0;i<1800;i++)api.stepTick(1/60);
  assert.equal(api.getInfo().total,4);
});
test('delta round trips across loss, size changes, missing bases and stale ACKs',()=>{
  const {Delta,patch}=require('../../server/delta.cjs');
  const src=require('../../server/engine.cjs').html.toString();
  const restore=require('node:vm').runInThisContext('('+src.slice(src.indexOf('function restoreDelta('),src.indexOf('function receiveServerSnapshot('))+')');
  const tx=new Delta(),bases=new Map(),acks=[];
  const base=Buffer.alloc(16384,7);
  base.writeUInt32LE(11,1);
  const changed=Buffer.from(base);
  changed[3100]=123;
  const encoded=patch(base,changed);
  assert.ok(encoded.length<200);
  assert.equal(restore(encoded,bases),null);
  assert.deepEqual(Buffer.from(restore(encoded,new Map([[11,base]]))),changed);
  assert.equal(restore(encoded.subarray(0,encoded.length-1),new Map([[11,base]])),null);
  let patches=0,missing=0;
  for(let i=1;i<=720;i++){
    const raw=Buffer.alloc(210+(i%80),2);
    raw.writeUInt32LE(i,1);
    raw.writeUInt32LE(i*17,5);
    raw[100+i%50]=27;
    if(i%45===0)raw.fill(199,20);
    while(acks.length && acks[0].due<=i)tx.ack(acks.shift().id);
    const wire=tx.pack(raw,i%30===1);
    if(i%13===2){missing++;continue}
    if(wire[0]===4){
      const full=wire.subarray(1);
      assert.deepEqual(full,raw);
      bases.set(i,full);
      if(bases.size>3)bases.delete(bases.keys().next().value);
      acks.push({id:i,due:i+(i%5===0?15:4)});
    }else if(wire[0]===3){
      assert.deepEqual(Buffer.from(restore(wire,bases)),raw);
      patches++;
    }else assert.deepEqual(wire,raw);
  }
  assert.ok(patches>250 && missing>50);
  tx.reset();
  assert.equal(tx.base,null);
});
test('2v2 fixed-step delivery',()=>require('./cadence.cjs'));

test('seat reserved, clock frozen, same leader and match after reconnect, expiry cleans up',async t=>{
  const url=await serve(t,{lan:true,reconnectMs:1000});
  const a=await client(url,'',60,{reconnect:1}), b=await client(url,a.code);
  const {ticket}=await a.until(x=>x.m==='ticket');
  a.send({m:'cmd',act:'rules',rule:'duel'});
  a.send({m:'cmd',act:'start_match'});
  const start=await b.until(x=>x.m==='start');
  await delay(180);
  a.ws.terminate();
  await b.until(x=>x.m==='wait'&&x.ms>0);
  const paused=b.packets.length;
  const resume={m:'resume',id:a.id,ticket};
  assert.equal((await client(url,a.code,60,{...resume,ticket:'wrong'})).m,'reject');
  await delay(80);
  assert.equal(b.packets.length,paused);
  const back=await client(url,a.code,60,resume);
  assert.equal(back.id,a.id);
  assert.equal(back.leaderId,a.id);
  assert.equal(back.matchId,start.matchId);
  assert.equal(back.rule,'duel');
  await b.until(x=>x.m==='wait'&&!x.ms);
  await delay(120);
  assert.ok(back.packets.length>0 && b.packets.length>paused);
  back.ws.terminate();
  await b.until(x=>x.m==='lobby'&&x.leaderId===b.id);
  assert.equal((await client(url,a.code,60,resume)).m,'reject');
  b.ws.close();
});

test('Endless opening draft survives reconnect and applies individual picks before wave one',async t=>{
  const url=await serve(t),a=await client(url),b=await client(url,a.code,60,{reconnect:1});
  const {ticket}=await b.until(x=>x.m==='ticket');
  a.send({m:'cmd',act:'operation',n:7});
  a.send({m:'cmd',act:'start_match'});
  const offer=await a.until(x=>x.m==='ops'&&x.w===0&&x.draft);
  assert.deepEqual(offer.draft[b.id],['revolver','shotgun','smg','burst','pistol','sniper']);
  a.send({m:'op_ready',w:0,pick:'smg'});
  a.send({m:'op_ready',w:0,pick:'pistol'});
  a.send({m:'op_ready',w:0,pick:'axe'});
  await b.until(x=>x.m==='ops'&&x.ready===1);
  b.ws.terminate();
  await a.until(x=>x.m==='wait'&&x.ms>0);
  const back=await client(url,a.code,60,{m:'resume',ticket,id:b.id});
  assert.equal(back.ops.w,0);
  assert.ok(back.ops.draft[b.id]&&!back.ops.draft[a.id]);
  back.send({m:'op_ready',w:0,pick:'sniper'});
  back.send({m:'op_ready',w:0,pick:'katana'});
  const live=await a.until(x=>x.m==='ops'&&x.w===1);
  assert.ok(!live.draft);
  a.send({m:'op_load'});
  back.ws.close();a.ws.close();
});

test('Operations seat retains its objectives, deliberate leave bypasses hold',async t=>{
  const url=await serve(t);
  const a=await client(url),b=await client(url,a.code,60,{reconnect:1});
  const {ticket}=await b.until(x=>x.m==='ticket');
  a.send({m:'cmd',act:'operation',n:1});
  a.send({m:'cmd',act:'living',enabled:false});
  a.send({m:'cmd',act:'start_match'});
  assert.equal((await a.until(x=>x.m==='start')).arena,13);
  const job=await a.until(x=>x.m==='ops');
  b.ws.terminate();
  await a.until(x=>x.m==='wait'&&x.ms>0);
  const back=await client(url,a.code,60,{m:'resume',ticket,id:b.id});
  assert.equal(back.op,1);
  assert.equal(back.arena,13);
  assert.equal(back.ops.g,job.g);
  await a.until(x=>x.m==='wait'&&!x.ms);
  back.send({m:'leave'});
  await once(back.ws,'close');
  const before=a.packets.length;
  await delay(150);
  assert.ok(a.packets.length>before);
  assert.equal(a.events.filter(x=>x.m==='wait'&&x.ms>0).length,1);
  a.ws.close();
});

test('two simultaneous Tactical disconnects hold the same clock until the last player returns',async t=>{
  const url=await serve(t), a=await client(url);
  const others=await Promise.all([1,2,3].map(()=>client(url,a.code,60,{reconnect:1})));
  const seats=await Promise.all(others.slice(0,2).map(async p=>({
    m:'resume',id:p.id,ticket:(await p.until(x=>x.m==='ticket')).ticket
  })));
  a.send({m:'cmd',act:'rules',rule:'tactical'});
  a.send({m:'cmd',act:'start_match'});
  await a.until(x=>x.m==='start');
  others[0].ws.terminate();others[1].ws.terminate();
  await a.until(()=>a.events.filter(x=>x.m==='wait'&&x.ms>0).length>=2);
  const n=a.packets.length;
  const first=await client(url,a.code,60,seats[0]);
  await first.until(x=>x.m==='wait'&&x.ms>0);
  await delay(80);
  assert.equal(a.packets.length,n);
  const last=await client(url,a.code,60,seats[1]);
  await first.until(x=>x.m==='wait'&&!x.ms);
  await delay(130);
  assert.equal(last.rule,'tactical');
  assert.equal(last.arena,13);
  assert.equal(last.matchId,first.matchId);
  assert.ok(a.packets.length>n&&first.packets.length&&last.packets.length);
});
