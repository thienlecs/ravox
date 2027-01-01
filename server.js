'use strict';
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const {randomInt, randomUUID, createHash} = require('node:crypto');
const {WebSocketServer, WebSocket} = require('ws');
const {attachRTC}=require('./server/rtc.cjs');
const {Delta}=require('./server/delta.cjs');
const {html,createEngine} = require('./server/engine.cjs');

const build = createHash('sha256').update(html).digest('hex').slice(0,12);
// Mark the hosted page so a busy first paint or a delayed health request
// cannot silently switch the user to PeerJS. The offline file stays unchanged.
const headEnd=html.indexOf('</head>');
// Everything a browser may ask for. Compressed once, away from the match clock; sent as is until then.
const files = new Map();
function addFile(url, body, type, tag) {
  const file = {body, type, etag:'"' + tag + '"', gz:null};
  files.set(url, file);
  zlib.gzip(body, (err,gz) => { if (!err && gz.length < body.length) file.gz = gz; });
}
function gamePage(lan) {
  const tag=(lan?'lan-':'rtc1-')+build;
  if (!files.has(tag)) {
    const marker=Buffer.from('<meta name="ravox-server" content="ws"'+(lan?' data-lan="1"':'')+'>');
    addFile(tag,Buffer.concat([html.subarray(0,headEnd),marker,html.subarray(headEnd)]),'text/html; charset=utf-8',tag);
  }
  return files.get(tag);
}
const musicDir = path.join(__dirname,'music');
for (const name of fs.existsSync(musicDir) ? fs.readdirSync(musicDir) : []) {
  if (!/^[a-z]+\.js$/.test(name)) continue;
  const body = fs.readFileSync(path.join(musicDir,name));
  addFile('/music/' + name, body, 'text/javascript; charset=utf-8', createHash('sha256').update(body).digest('hex').slice(0,12));
}
const step = 1000/60;
const alphabet = 'ABDEFHJKMNPRSTUVWXYZ23456789';
const allowed = new Set(['i','ping','cmd','rules_v1','mark','emote','op_ready','op_load','again','skin','view']);
function valid(d) {
  if (!allowed.has(d.m)) return false;
  if (d.m === 'i') return Array.isArray(d.d) && d.d.length === 26 &&
    d.d.every(x => Number.isFinite(x) && Math.abs(x) <= 2147483647) &&
    d.d[18] === 1 && Number.isInteger(d.d[0]) && d.d[0] > 0;
  return Object.values(d).every(x => typeof x === 'boolean' || Number.isFinite(x) ||
    (typeof x === 'string' && x.length <= 128 && !Object.hasOwn(Object.prototype,x)));
}

function createServer({region='PC', maxRooms=8, origins=[], reconnectMs=25000, lan=false}={}) {
  const page=gamePage(lan);
  const codeLength=lan?3:4;
  const rooms = new Map();
  const wss = new WebSocketServer({noServer:true,maxPayload:2048,perMessageDeflate:false});
  let ticks=0, lastMeasure=performance.now(), tickHz=0, behind=0, skipped=0;
  const server = http.createServer((req,res) => {
    const url = req.url.split('?')[0];
    if (!['GET','HEAD'].includes(req.method)) return res.writeHead(405).end();
    if (url === '/api/health') {
      res.writeHead(200,{'Content-Type':'application/json','Cache-Control':'no-store'});
      return res.end(JSON.stringify({ok:true,engine:'ravox-ws',build,region,lan,rooms:rooms.size,tickHz,behind,skipped}));
    }
    const file = url==='/' || url==='/ravox.html' ? page : files.get(url);
    if (!file) return res.writeHead(404).end();
    if (req.headers['if-none-match'] === file.etag) return res.writeHead(304).end();
    const packed = file.gz && /\bgzip\b/.test(req.headers['accept-encoding'] || '');
    const body = packed ? file.gz : file.body;
    res.writeHead(200,{'Content-Type':file.type,'Content-Length':body.length,...(packed && {'Content-Encoding':'gzip'}),
      'Cache-Control':'no-cache',Vary:'Accept-Encoding',ETag:file.etag});
    res.end(body);
  });
  server.on('upgrade',(req,socket,head) => {
    const origin=req.headers.origin;
    const localOrigin=['http://','https://'].some(p => origin === p + req.headers.host);
    if (req.url !== '/ws' || wss.clients.size >= maxRooms*4+8 ||
      (origin && !localOrigin && !origins.includes(origin))) return socket.destroy();
    wss.handleUpgrade(req,socket,head,ws=>wss.emit('connection',ws));
  });

  function makeRoom() {
    let code;
    do { code=Array.from({length:codeLength},()=>alphabet[randomInt(alphabet.length)]).join(''); }
    while(rooms.has(code));
    const peers=new Map(), api=createEngine();
    function send(id,data,dispensable,refresh=false) {
      const ws=peers.get(id);
      if (!ws || ws.readyState!==WebSocket.OPEN) return;
      if (Buffer.isBuffer(data) && ws.delta) data=ws.delta.pack(data,refresh);
      if (dispensable && !ws.awaitMatch && ws.rtc?.send(data)) return;
      if (ws.bufferedAmount>256*1024) return ws.terminate();
      if (dispensable && ws.bufferedAmount>8192) { skipped++; return; }
      ws.send(data);
    }
    api.initRoom(code,{
      startMatch(matchId){
        for(const ws of peers.values()){
          ws.delta?.reset();
          ws.awaitMatch=matchId;
        }
      },
      sendJson:send,sendBin:(id,b,refresh)=>send(id,b,true,refresh),closePeer:id=>peers.get(id)?.close()
    });
    const room={api,code,peers,holds:new Map()};
    rooms.set(code,room);
    return room;
  }
  // Freeze the room only while an authenticated seat is missing. Wall time
  // still advances for the reservation, never for bullets, objectives or KOs.
  function syncHold(room) {
    const next=[...room.holds.values()].sort((a,b)=>a.until-b.until)[0];
    room.api.linkState(next?.id, next ? Math.max(1,next.until-performance.now()) : 0);
  }
  function release(room,id,ws) {
    if(room.peers.get(id)!==ws)return;
    clearTimeout(room.holds.get(id)?.timer);
    room.holds.delete(id);
    room.peers.delete(id);
    if(!room.peers.size){rooms.delete(room.code);return}
    try {
      room.api.removeClient(id);
      if(room.api.getInfo().screen!=='playing'){
        // A competitive match was cancelled. Never strand offline seats in the lobby.
        for(const h of room.holds.values()){
          clearTimeout(h.timer);
          room.peers.delete(h.id);
          room.api.removeClient(h.id);
        }
        room.holds.clear();
        if(!room.peers.size)rooms.delete(room.code);
      }
      room.api.linkState && syncHold(room);
    } catch(err){abortRoom(room,err)}
  }
  function abortRoom(room,err) {
    console.error('Room stopped', err);
    if (!room) return;
    rooms.delete(room.code);
    for (const peer of room.peers.values()) peer.close(1011);
    room.peers.clear();
    for(const h of room.holds.values())clearTimeout(h.timer);
    room.holds.clear();
  }

  wss.on('connection',ws=>{
    let id=randomUUID().slice(0,12);
    let room,alive=true,since=performance.now(),count=0,controls=0;
    const deadline=setTimeout(()=>ws.close(1008),10000);
    function reject(k,code) {
      ws.send(JSON.stringify({m:'reject',k,p:{code}}));
      ws.close(1008);
    }
    ws.on('error',()=>ws.terminate());
    ws.on('pong',()=>{alive=true});
    ws.checkAlive=()=>{ if(!alive) ws.terminate(); else {alive=false;ws.ping()} };
    ws.on('message',(data,binary)=>{
      if (ws.readyState!==WebSocket.OPEN) return;
      const now=performance.now();
      if (now-since>=1000) { count=controls=0; since=now; }
      if (binary || ++count>240) return ws.close(1008);
      let d;
      try { d=JSON.parse(data.toString()) } catch { return ws.close(1007) }
      if (room && d?.m==='delta_ack') { ws.delta?.ack(d.sq); return; }
      if (!d || typeof d.m!=='string' || (d.m!=='i' && ++controls>40)) return ws.close(1008);
      try {
        if (!room) {
          if (d.m==='probe') {
            ws.send(JSON.stringify({m:'probe',region,build,tickHz}));
            return;
          }
          const create=d.m==='create',resume=d.m==='resume';
          if (!resume && ((!create && d.m!=='join') || typeof d.name!=='string')) return ws.close(1008);
          const entered=String(d.code||'').trim().toUpperCase();
          if(lan && !create && !/^[A-Z0-9]{3}$/.test(entered))return reject('stRoomNotFound',entered.slice(0,6));
          const code=entered.replace(/[^A-Z0-9]/g,'').slice(0,6);
          if (create && rooms.size>=maxRooms) return reject('stRejectFull',code);
          room=create?makeRoom():rooms.get(code);
          if (!room) return reject('stRoomNotFound',code);
          clearTimeout(deadline);
          if(resume){
            const previous=room.peers.get(d.id),hold=room.holds.get(d.id);
            if(!previous?.ticket || previous.ticket!==d.ticket || room.api.getInfo().screen!=='playing' ||
               (hold && performance.now()>=hold.until))return reject('stSrvDisconnected',code);
            id=d.id;
            ws.ticket=previous.ticket;
            clearTimeout(hold?.timer);
            room.holds.delete(id);
            room.peers.set(id,ws);
            previous.terminate();
            room.api.resumeClient(id);
            syncHold(room);
          }else{
            room.peers.set(id,ws);
            if(!room.api.addClient(id,d.name.slice(0,12),d.skin,create,d.wear)){
              room.peers.delete(id);
              return ws.close(1008);
            }
            if(d.reconnect===1 && room.api.resumeClient){
              ws.ticket=randomUUID();
              ws.send(JSON.stringify({m:'ticket',ticket:ws.ticket}));
            }
          }
          if(d.delta===1 && process.env.RAVOX_DELTA!=='0')ws.delta=new Delta();
          if(d.rtc===1) {
            try {
              attachRTC(ws,input=>{
                const time=performance.now();
                if(time-since>=1000){ count=controls=0;since=time; }
                if(ws.readyState===1 && room.peers.get(id)===ws && !room.holds.size && ++count<=240 && valid(input)) {
                  try {room.api.onClientMessage(id,input)} catch(err){abortRoom(room,err)}
                }
              });
            } catch { ws.rtc?.stop(); }
          }
          // Announce capabilities before a leader can start the match (old clients reply to welcome).
          if (Number.isInteger(d.arena)) room.api.onClientMessage(id,{
            m:'rules_v1',arena:d.arena,snap:d.snap===60?60:30
          });
          return;
        }
        if(room.peers.get(id)!==ws)return;
        if(d.m==='leave'){ws.ticket=null;return ws.close(1000)}
        if(d.m==='stream_ready' && d.matchId===ws.awaitMatch){ws.awaitMatch=null;return}
        if(d.m==='rtc_answer')return ws.rtc?.answer(d.sdp);
        if(d.m==='rtc_off')return ws.rtc?.stop();
        if ((!room.holds.size||d.m==='ping'||d.m==='rules_v1') && valid(d)) room.api.onClientMessage(id,d);
      } catch(err) { abortRoom(room,err); ws.close(1011); }
    });
    ws.on('close',status=>{
      clearTimeout(deadline);
      ws.rtc?.stop();
      if(!room||room.peers.get(id)!==ws)return;
      if(ws.ticket && status!==1008 && room.api.getInfo().screen==='playing' && !stopping){
        const timer=setTimeout(()=>release(room,id,ws),reconnectMs);
        timer.unref();
        room.holds.set(id,{id,until:performance.now()+reconnectMs,timer});
        syncHold(room);
      }else release(room,id,ws);
    });
  });

  // Pace the shared clock against absolute deadlines. Bound catch-up after machine sleep.
  let next, timer, heartbeat;
  function pump() {
    const now=performance.now();
    let due=Math.floor((now-next)/step)+1;
    if (due>0) {
      next+=due*step;
      if (due>4) { behind+=due-4; due=4; }
      for (let i=0;i<due;i++) {
        for (const room of rooms.values()) {
          try { if(!room.holds.size)room.api.stepTick(1/60) } catch(err) { abortRoom(room,err) }
        }
      }
      ticks+=due;
      if(now-lastMeasure>=1000) {
        tickHz=Math.round(10000*ticks/(now-lastMeasure))/10;
        lastMeasure=now;
        ticks=0;
      }
    }
    timer=setTimeout(pump,Math.max(1,next-performance.now()));
  }
  server.on('listening',()=>{
    lastMeasure=performance.now();
    next=lastMeasure+step;
    pump();
    heartbeat=setInterval(()=>{
      for(const ws of wss.clients) if(ws.readyState===WebSocket.OPEN) ws.checkAlive();
    },3000);
  });
  server.on('close',()=>{clearTimeout(timer);clearInterval(heartbeat)});
  let stopping=false;
  server.shutdown=()=>{
    stopping=true;
    for(const room of rooms.values())for(const h of room.holds.values())clearTimeout(h.timer);
    for(const ws of wss.clients) ws.terminate();
    wss.close();
    server.close();
    server.closeAllConnections();
  };
  return server;
}

if(require.main===module) {
  const lan=process.argv.includes('--lan');
  const vpn=process.argv.includes('--radmin');
  const interfaces=Object.entries(os.networkInterfaces());
  const vpnIP=interfaces.find(([name])=>/radmin/i.test(name))?.[1].find(x=>x.family==='IPv4')?.address;
  if(vpn && !vpnIP) { console.error('Radmin VPN chua san sang.'); process.exit(1); }
  const addresses=interfaces.flatMap(([,list])=>list).filter(x=>
    x.family==='IPv4' && !x.internal && /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(x.address));
  const host=vpn ? vpnIP : (lan ? addresses[0]?.address : process.env.HOST) || '127.0.0.1';
  const server=createServer({lan,region:process.env.REGION || 'PC',
    origins:(process.env.ALLOW_ORIGINS || '').split(',').filter(Boolean)});
  server.on('error',err=>{console.error(err.message);process.exitCode=1});
  server.listen(Number(process.env.PORT || 8787),host,()=>{
    const link='http://'+host+':'+server.address().port+'/';
    console.log('RAVOX ' + build + '  |  60 Hz\n' + link);
    if(lan && host==='127.0.0.1') console.log('Khong tim thay IP LAN. Chi choi duoc tren may nay.');
    else if(vpn) console.log('Mo dia chi tren may nay va cac may cung mang Radmin VPN. Chi moi ban tin cay.');
    else if(lan) console.log('Mo dia chi tren moi may cung mang. Tao phong va chia se ma 3 ky tu.');
    console.log('Giu cua so nay mo. Ctrl+C de dung.');
  });
  process.once('SIGINT',()=>server.shutdown());
  process.once('SIGTERM',()=>server.shutdown());
}
module.exports={createServer};
