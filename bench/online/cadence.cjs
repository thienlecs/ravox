'use strict';
const {createEngine,html}=require('../../server/engine.cjs');
const assert=require('node:assert/strict');
const counts=[0,0,0,0], last=[0,0,0,0], holes=[0,0,0,0];
const server=createEngine();
server.initRoom('TEST',{
  sendJson(){},closePeer(){},
  sendBin(peer,buf){
    const i=Number(peer.slice(1)), n=buf.readUInt32LE(1);
    if(last[i]) holes[i]+=n-last[i]-1;
    last[i]=n; counts[i]++;
  }
});
for(let i=0;i<4;i++){
  server.addClient('p'+i,'FOX'+i,i,!i);
  server.onClientMessage('p'+i,{m:'rules_v1',arena:13,snap:i===3?30:60});
}
for(const cmd of [{act:'set_map',mapChoice:'warehouse'},{act:'set_mode',mode:'2v2'},{act:'start_match'}])
  server.onClientMessage('p0',{m:'cmd',...cmd});
assert.equal(server.getInfo().screen,'playing');
for(let i=0;i<600;i++)server.stepTick(1/60);
console.log({build:require('node:crypto').createHash('sha256').update(html).digest('hex').slice(0,8),counts,holes});
if(!process.argv.includes('--baseline')){
  assert.deepEqual(counts,[600,600,600,300]);
  assert.deepEqual(holes,[0,0,0,0]);
}
