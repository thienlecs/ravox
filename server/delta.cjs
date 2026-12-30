'use strict';
// 1 / 2: original snapshot. 3: patch against a confirmed full packet.
// 4: full packet to cache. A lost patch never invalidates the following one.
function patch(base,raw) {
  const out=Buffer.allocUnsafe(raw.length);
  if(raw.length<12)return raw;
  out[0]=3;
  out.writeUInt32LE(base.readUInt32LE(1),1);
  out.writeUInt16LE(raw.length,5);
  let offset=0,w=7;
  while(offset<raw.length) {
    let i=offset;
    while(i<raw.length && base[i]===raw[i] && i-offset<255)i++;
    if(i===raw.length)break;
    let end=i;
    // Two matching bytes cost no more than starting a second run.
    while(end<raw.length && end-i<255 &&
          !(base[end]===raw[end] && base[end+1]===raw[end+1] && base[end+2]===raw[end+2]))end++;
    if(w+2+end-i>=raw.length)return raw;
    out[w++]=i-offset;
    out[w++]=end-i;
    raw.copy(out,w,i,end);
    w+=end-i;
    offset=end;
  }
  return out.subarray(0,w);
}
class Delta {
  constructor(){this.reset()}
  reset(){this.base=null;this.pending=null;this.prior=null;this.next=0}
  ack(seq){
    if(this.pending && this.pending.readUInt32LE(1)===seq){
      this.base=this.pending; this.pending=this.prior=null;
    }else if(this.prior && this.prior.readUInt32LE(1)===seq){
      this.base=this.prior; this.prior=null;
    }
  }
  pack(raw,refresh){
    // Periodic roster strings shift every player field. Keep those keyframes
    // intact, then choose an ordinary packet as the reference for subsequent ticks.
    if(refresh)return raw;
    const seq=raw.readUInt32LE(1);
    if(!this.next || seq>=this.next){
      // The client caches three references. Allow an ACK to cross the next
      // 12-tick boundary without referring to a base the client may evict.
      if(this.prior)this.base=null;
      // On very long round trips space the next offer out instead of
      // continuously replacing both references before either ACK arrives.
      this.next=seq+(this.prior?24:12);
      this.prior=this.pending;
      this.pending=raw;
      return Buffer.concat([Buffer.from([4]),raw]);
    }
    return this.base ? patch(this.base,raw) : raw;
  }
}
module.exports={Delta,patch};
