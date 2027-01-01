'use strict';
const vm = require('node:vm');
const path = require('node:path');
const fs = require('node:fs');

// Only the trusted game script is compiled. Audio, markup and PeerJS stay in the browser.
// RAVOX_GAME picks another build, such as beta/ravox-night-hunt.html (Night Hunt).
const root = path.join(__dirname, '..');
// The GitHub Pages distribution uses index.html for the same game.
const game = process.env.RAVOX_GAME || (fs.existsSync(path.join(root,'ravox.html')) ? 'ravox.html' : 'index.html');
const html = fs.readFileSync(path.join(root,game));
const start = html.indexOf('<script>') + 8;
const end = html.indexOf('</script>', start);
if (start < 8 || end < start) throw Error('Missing RAVOX script');
let lineOffset = 0;
for (let i=0;i<start;i++) if (html[i]===10) lineOffset++;
const engine = new vm.Script(html.toString('utf8', start, end), {filename: game, lineOffset});

// A few menu controls are bound unconditionally during bootstrap.
const noop = () => {};
function createEngine() {
  const elements = new Map();
  const element = () => ({
    style: {setProperty:noop}, dataset:{}, classList:{add:noop,remove:noop,toggle:noop,contains:()=>false},
    value:'', textContent:'', children:[], options:[{},{},{}], addEventListener:noop, setAttribute:noop,
    querySelectorAll:()=>[], querySelector:()=>null, appendChild:noop, append:noop,
    getContext:()=>({scale:noop}), focus:noop, blur:noop
  });
  const document = {
    body:element(), documentElement:element(), createElement:element, addEventListener:noop,
    querySelectorAll:()=>[], querySelector:()=>null,
    getElementById(id) {
      if (!elements.has(id)) elements.set(id,element());
      return elements.get(id);
    }
  };
  const env = { __RAVOX_HEADLESS_SERVER__:true, document, location:{search:''}, navigator:{},
    console, performance, URL, URLSearchParams, Buffer, addEventListener:noop,
    innerWidth:1280, innerHeight:720, devicePixelRatio:1, requestAnimationFrame:noop, clearTimeout:noop, setTimeout:noop };
  env.window = env;
  engine.runInNewContext(env);
  return env.__RAVOX_SERVER_API__;
}
module.exports = {html,createEngine};
