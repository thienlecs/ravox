'use strict';

// WS owns the session. Use a single unordered channel for replaceable data only.
let Peer;
if (process.env.RAVOX_RTC !== '0') {
  try { Peer=require('@roamhq/wrtc').RTCPeerConnection }
  catch (e) { console.warn('WebRTC unavailable. Using WebSocket.',e.message) }
}

function attachRTC(ws,handle) {
  if (!Peer) return;
  const pc=new Peer({iceServers:[]});
  const dc=pc.createDataChannel('ravox-fast',{negotiated:true,id:5,ordered:false,maxRetransmits:0});
  const local=ws._socket.localAddress.replace(/^::ffff:/,'');
  let closed=false,answered=false,active=false,offerSent=false,lastSeen=0;
  let deadline=setTimeout(stop,7000);
  function stop(){
    if(closed)return;
    closed=true;
    clearTimeout(deadline);
    ws.rtc=null;
    dc.onmessage=dc.onclose=dc.onerror=pc.onicecandidate=pc.onconnectionstatechange=null;
    try { dc.close();pc.close() } catch {}
    if(ws.readyState===1)ws.send('{"m":"rtc_off"}');
  }
  ws.rtc={
    stop,
    answer(sdp){
      if(answered || !offerSent || typeof sdp!=='string' || sdp.length>1900)return stop();
      answered=true;
      // The browser checks the advertised socket. Learn its address from incoming ICE checks.
      if(/a=(candidate:|remote-candidates:|ice-lite)/i.test(sdp)) return stop();
      pc.setRemoteDescription({type:'answer',sdp}).catch(stop);
    },
    send(data){
      if(!active || closed || dc.readyState!=='open')return false;
      if(performance.now()-lastSeen>2200){stop();return false}
      if(dc.bufferedAmount>8192)return false;
      try {dc.send(data);return true} catch {stop();return false}
    }
  };
  dc.onclose=dc.onerror=stop;
  pc.onconnectionstatechange=()=>{if(pc.connectionState==='failed')stop()};
  dc.onmessage=event=>{
    if(closed || typeof event.data!=='string' || event.data.length>1024)return;
    let d;
    try{d=JSON.parse(event.data)}catch{return}
    if(d?.m==='rtc_ping' && Number.isFinite(d.ts)){
      try {dc.send(JSON.stringify({m:'rtc_pong',ts:d.ts}))}catch{stop()}
    } else if(d?.m==='i') handle(d);
    else return;
    if(!closed){
      clearTimeout(deadline);
      lastSeen=performance.now();
      active=true;
    }
  };
  pc.onicecandidate=e=>{
    if(closed || offerSent)return;
    if(!e.candidate)return stop();
    const c=e.candidate.candidate;
    const fields=c.split(' ');
    if(fields[2].toLowerCase()!=='udp'||fields[4]!==local)return;
    // Never advertise unrelated interfaces (for example a VPN when hosting on Wi-Fi).
    offerSent=true;
    const sdp=pc.localDescription.sdp.replace(/^a=candidate:.*\r?\n/gm,'')
      .replace(/^c=IN IP[46] [^\r\n]+/m,'c=IN IP4 0.0.0.0')
      .replace(/^m=application \d+ /m,'m=application 9 ');
    if(ws.readyState===1)ws.send(JSON.stringify({m:'rtc_offer',sdp,c}));
  };
  pc.createOffer().then(s=>{if(!closed)return pc.setLocalDescription(s)}).catch(stop);
}
module.exports={attachRTC};
