'use strict';
// Compatibility layer injected into Hub games/apps. They run sandboxed on an opaque origin (so they can never touch
// the user's account), and in that mode the browser blocks localStorage, sessionStorage, document.cookie and service
// workers — many games then crash on start. This shim gives them working versions: storage lives in memory, starts
// from the player's saved snapshot (injected by the server) and every change is sent to the Hub page, which saves it
// to the player's account. Service workers and Cache Storage report "unavailable" instead of throwing.
const SHIM = `(function(){
var S=window.__nxSave||{ls:{},ck:''};S.ls=S.ls||{};S.ck=S.ck||'';var own=Object.prototype.hasOwnProperty;var tm=0;
function sync(){clearTimeout(tm);tm=setTimeout(function(){try{parent.postMessage({nxHubSave:1,ls:S.ls,ck:S.ck},'*')}catch(e){}},700)}
function mk(store,persist){var api={getItem:function(k){k=String(k);return own.call(store,k)?store[k]:null},setItem:function(k,v){store[String(k)]=String(v);if(persist)sync()},removeItem:function(k){delete store[String(k)];if(persist)sync()},clear:function(){for(var k in store)delete store[k];if(persist)sync()},key:function(i){var ks=Object.keys(store);return i<ks.length?ks[i]:null}};
Object.defineProperty(api,'length',{get:function(){return Object.keys(store).length}});
return new Proxy(api,{get:function(t,p){if(p in t)return t[p];if(typeof p==='string'&&own.call(store,p))return store[p];return undefined},set:function(t,p,v){if(p in t)return true;store[String(p)]=String(v);if(persist)sync();return true},deleteProperty:function(t,p){delete store[p];if(persist)sync();return true},has:function(t,p){return p in t||own.call(store,p)},ownKeys:function(){return Object.keys(store)},getOwnPropertyDescriptor:function(t,p){if(own.call(store,p))return{value:store[p],enumerable:true,configurable:true,writable:true};return undefined}})}
function blocked(get){try{var x=get();if(x&&x.length!==undefined)void x.length;return false}catch(e){return true}}
if(blocked(function(){return window.localStorage}))try{Object.defineProperty(window,'localStorage',{value:mk(S.ls,true),configurable:true})}catch(e){}
if(blocked(function(){return window.sessionStorage}))try{Object.defineProperty(window,'sessionStorage',{value:mk({},false),configurable:true})}catch(e){}
if(blocked(function(){return document.cookie}))try{Object.defineProperty(document,'cookie',{configurable:true,get:function(){return S.ck},set:function(v){v=String(v);var kv=v.split(';')[0].trim();var n=kv.split('=')[0].trim();var rest=S.ck?S.ck.split('; ').filter(function(c){return c.split('=')[0]!==n}):[];if(!/max-age=0|expires=thu, 01 jan 1970/i.test(v))rest.push(kv);S.ck=rest.join('; ');sync()}})}catch(e){}
var no=function(){return Promise.reject(new DOMException('Not available here','SecurityError'))};
if(blocked(function(){return navigator.serviceWorker}))try{Object.defineProperty(navigator,'serviceWorker',{configurable:true,value:{register:no,getRegistration:function(){return Promise.resolve(undefined)},getRegistrations:function(){return Promise.resolve([])},ready:new Promise(function(){}),controller:null,addEventListener:function(){},removeEventListener:function(){},startMessages:function(){}}})}catch(e){}
if(blocked(function(){return window.caches}))try{Object.defineProperty(window,'caches',{configurable:true,value:{open:no,match:function(){return Promise.resolve(undefined)},has:function(){return Promise.resolve(false)},keys:function(){return Promise.resolve([])},delete:function(){return Promise.resolve(false)}}})}catch(e){}
var rq={},rn=0;var ev={};window.addEventListener('message',function(e){var d=e.data;if(d&&d.nxHubRes===1&&rq[d.req]){rq[d.req](d.data);delete rq[d.req]}if(d&&d.nxHubEvent===1&&ev[d.type])ev[d.type].slice().forEach(function(f){try{f(d.payload)}catch(x){console.error(x)}})});function ask(m){return new Promise(function(res){var id=++rn;rq[id]=res;m.req=id;try{parent.postMessage(m,'*')}catch(e){res(null)}setTimeout(function(){if(rq[id]){delete rq[id];res(null)}},8000)})}
window.Nebulix=window.Nebulix||{version:1,submitScore:function(score,label){return ask({nxHubApi:1,op:'score',score:Number(score)||0,label:String(label||'').slice(0,40)})},leaderboard:function(){return ask({nxHubApi:1,op:'board'})},me:function(){return ask({nxHubApi:1,op:'me'})},unlock:function(id,title,desc){return ask({nxHubApi:1,op:'unlock',id:String(id||'').slice(0,40),title:String(title||'').slice(0,60),desc:String(desc||'').slice(0,140)})},achievements:function(){return ask({nxHubApi:1,op:'achs'})},room:{join:function(name){return ask({nxHubApi:1,op:'room_join',room:String(name||'main').slice(0,32)})},send:function(data,to){try{parent.postMessage({nxHubApi:1,op:'room_send',data:data,to:to||null,req:0},'*')}catch(e){}},leave:function(){try{parent.postMessage({nxHubApi:1,op:'room_leave',req:0},'*')}catch(e){}},on:function(type,fn){(ev[type]=ev[type]||[]).push(fn);return function(){ev[type]=(ev[type]||[]).filter(function(x){return x!==fn})}}}};
})();`;
// 16.11: an on-screen gamepad for community games that only read the keyboard. Only on touch-first devices and only
// when the player opens it (a small 🎮 button), so games with their own touch controls are not affected. The d-pad
// sends arrow keys or WASD (switchable), A = Space, B = Enter, as real keyboard events with key, code and keyCode.
const VPAD = `(function(){try{
if(!window.matchMedia||!(matchMedia('(pointer: coarse)').matches||(navigator.maxTouchPoints>0&&!matchMedia('(hover: hover)').matches)))return;
var K={up:['ArrowUp','ArrowUp',38],down:['ArrowDown','ArrowDown',40],left:['ArrowLeft','ArrowLeft',37],right:['ArrowRight','ArrowRight',39],w:['w','KeyW',87],a:['a','KeyA',65],s:['s','KeyS',83],d:['d','KeyD',68],A:[' ','Space',32],B:['Enter','Enter',13]};
var es=/^es/i.test(navigator.language||''),wasd=false,open=false,held={};try{wasd=localStorage.getItem('nx.vpad.wasd')==='1'}catch(e){}
function target(){var a=document.activeElement;return a&&a!==document.body&&a!==document.documentElement?a:(document.querySelector('canvas')||document.body)}
function send(type,k){var e;try{e=new KeyboardEvent(type,{key:k[0],code:k[1],bubbles:true,cancelable:true})}catch(x){e=document.createEvent('Event');e.initEvent(type,true,true)}
try{Object.defineProperty(e,'keyCode',{get:function(){return k[2]}});Object.defineProperty(e,'which',{get:function(){return k[2]}});if(!e.key)Object.defineProperty(e,'key',{get:function(){return k[0]}})}catch(x){}target().dispatchEvent(e)}
function press(n,on){if(!!held[n]===on)return;held[n]=on;send(on?'keydown':'keyup',K[n])}
function dir(n){return wasd?{up:'w',down:'s',left:'a',right:'d'}[n]:n}
function releaseAll(){for(var n in held)if(held[n])press(n,false)}
var st=document.createElement('style');st.textContent='.nxvp-t,.nxvp-m{position:fixed;z-index:2147483646;border:1px solid rgba(255,255,255,.4);background:rgba(0,0,0,.5);color:#fff;font:600 13px/1 system-ui,sans-serif;display:flex;align-items:center;justify-content:center;touch-action:none;-webkit-user-select:none;user-select:none;padding:0}.nxvp-t{left:calc(8px + env(safe-area-inset-left,0px));top:8px;width:38px;height:38px;border-radius:50%;font-size:19px;opacity:.8}.nxvp-m{left:calc(52px + env(safe-area-inset-left,0px));top:8px;height:30px;padding:0 10px;border-radius:15px;display:none}.nxvp-on .nxvp-m{display:flex}.nxvp-d{position:fixed;z-index:2147483645;left:calc(18px + env(safe-area-inset-left,0px));bottom:calc(18px + env(safe-area-inset-bottom,0px));width:150px;height:150px;border-radius:50%;background:rgba(255,255,255,.1);border:2px solid rgba(255,255,255,.3);display:none;touch-action:none}.nxvp-d i{position:absolute;width:0;height:0;border:14px solid transparent;opacity:.7}.nxvp-d .u{left:61px;top:10px;border-bottom-color:#fff}.nxvp-d .dn{left:61px;bottom:10px;border-top-color:#fff}.nxvp-d .l{left:10px;top:61px;border-right-color:#fff}.nxvp-d .r{right:10px;top:61px;border-left-color:#fff}.nxvp-b{position:fixed;z-index:2147483645;width:68px;height:68px;border-radius:50%;background:rgba(255,255,255,.14);border:2px solid rgba(255,255,255,.4);color:#fff;font:800 22px/1 system-ui;display:none;align-items:center;justify-content:center;touch-action:none;-webkit-user-select:none;user-select:none}.nxvp-b.on,.nxvp-d.on{background:rgba(255,255,255,.32)}.nxvp-on .nxvp-d{display:block}.nxvp-on .nxvp-b{display:flex}';
document.head?document.head.appendChild(st):document.documentElement.appendChild(st);
var root=document.createElement('div');root.className='nxvp';
function el(tag,cls,txt){var e=document.createElement(tag);e.className=cls;if(txt)e.textContent=txt;root.appendChild(e);return e}
var tg=el('button','nxvp-t','🎮');tg.setAttribute('aria-label',es?'Mando táctil':'Touch gamepad');var md=el('button','nxvp-m');
function paintMode(){md.textContent=wasd?'WASD':(es?'Flechas':'Arrows')}paintMode();
var dp=el('div','nxvp-d');dp.innerHTML='<i class="u"></i><i class="dn"></i><i class="l"></i><i class="r"></i>';
var bA=el('button','nxvp-b','A');bA.style.right='calc(18px + env(safe-area-inset-right,0px))';bA.style.bottom='calc(28px + env(safe-area-inset-bottom,0px))';
var bB=el('button','nxvp-b','B');bB.style.right='calc(98px + env(safe-area-inset-right,0px))';bB.style.bottom='calc(70px + env(safe-area-inset-bottom,0px))';
tg.addEventListener('click',function(){open=!open;root.classList.toggle('nxvp-on',open);if(!open)releaseAll()});
md.addEventListener('click',function(){releaseAll();wasd=!wasd;try{localStorage.setItem('nx.vpad.wasd',wasd?'1':'0')}catch(e){}paintMode()});
var pid=null;function stick(e){var r=dp.getBoundingClientRect(),dx=e.clientX-(r.left+r.width/2),dy=e.clientY-(r.top+r.height/2),m=r.width*0.16;var want={up:dy<-m,down:dy>m,left:dx<-m,right:dx>m};['up','down','left','right'].forEach(function(n){press(dir(n),want[n])})}
dp.addEventListener('pointerdown',function(e){e.preventDefault();pid=e.pointerId;try{dp.setPointerCapture(pid)}catch(x){}dp.classList.add('on');stick(e)});
dp.addEventListener('pointermove',function(e){if(e.pointerId===pid)stick(e)});
function dend(e){if(e.pointerId!==pid)return;pid=null;dp.classList.remove('on');['up','down','left','right'].forEach(function(n){press(dir(n),false)})}
dp.addEventListener('pointerup',dend);dp.addEventListener('pointercancel',dend);
[[bA,'A'],[bB,'B']].forEach(function(p){var b=p[0],n=p[1];b.addEventListener('pointerdown',function(e){e.preventDefault();try{b.setPointerCapture(e.pointerId)}catch(x){}b.classList.add('on');press(n,true)});function up(){b.classList.remove('on');press(n,false)}b.addEventListener('pointerup',up);b.addEventListener('pointercancel',up);b.addEventListener('contextmenu',function(e){e.preventDefault()})});
function mount(){(document.body||document.documentElement).appendChild(root)}if(document.body)mount();else document.addEventListener('DOMContentLoaded',mount);
}catch(e){}})();`;

// returns the HTML with the shim (and the player's snapshot) as the very first script of the page
// (games also get the on-screen gamepad: opts.pad)
function inject(html, save, opts) {
  const snap = JSON.stringify(save || { ls: {}, ck: '' }).replace(/</g, '\\u003c');
  const tag = `<script>window.__nxSave=${snap};${SHIM}</script>` + (opts && opts.pad ? `<script>${VPAD}</script>` : '');
  const s = html.toString('utf8');
  const m = s.match(/<head[^>]*>/i);
  if (m) return Buffer.from(s.slice(0, m.index + m[0].length) + tag + s.slice(m.index + m[0].length));
  const d = s.match(/<!doctype[^>]*>/i);
  if (d) return Buffer.from(s.slice(0, d.index + d[0].length) + tag + s.slice(d.index + d[0].length));
  return Buffer.from(tag + s);
}
module.exports = { inject, SHIM, VPAD };
