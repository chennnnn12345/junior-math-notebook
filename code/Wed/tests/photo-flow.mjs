import { chromium } from '../../test-browser.mjs';
import { tmpdir } from 'node:os';
import fs from 'node:fs/promises';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const out=await fs.mkdtemp(path.join(tmpdir(),'photo-qa-'));
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=','base64');
const sha=createHash('sha256').update(png).digest('hex');
const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'..');
const server=createServer(async(req,res)=>{try{const name=decodeURIComponent(new URL(req.url,'http://localhost').pathname);const file=path.resolve(root,'.'+(name==='/'?'/index.html':name));if(!file.startsWith(root+path.sep))throw new Error('Invalid path');const data=await fs.readFile(file);res.setHeader('Content-Type',file.endsWith('.js')?'text/javascript; charset=utf-8':file.endsWith('.css')?'text/css; charset=utf-8':'text/html; charset=utf-8');res.end(data);}catch(e){res.statusCode=404;res.end('Not found');}});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
const base='http://127.0.0.1:'+server.address().port;
const browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
const errors=[];
async function pageFor(context){const p=await context.newPage();p.on('pageerror',e=>errors.push(e.message));await p.goto(base+'/#/relay');return p;}
async function upload(p,label,file){const wait=p.waitForEvent('filechooser');await p.getByRole('button',{name:label,exact:true}).click();await(await wait).setFiles(file);}
async function eventually(p,text){await p.getByText(text,{exact:false}).first().waitFor();}
try {
 const c1=await browser.newContext({acceptDownloads:true,viewport:{width:1440,height:1000}});
 const p1=await pageFor(c1);
 await eventually(p1,'接收服务待接入');
 assert.equal(await p1.getByRole('button',{name:'接收并保存',exact:true}).isDisabled(),true);
 await upload(p1,'选择本地照片',{name:'我的错题.png',mimeType:'image/png',buffer:png});
 await eventually(p1,'此次为本地导入');
 assert.equal(await p1.evaluate(async()=> (await PhotoVault.list('demo-local')).length),1);
 await p1.reload();await eventually(p1,'我的错题.png');
 await p1.screenshot({path:out+'/照片接收与备份.png',fullPage:true});
 const downloadPromise=p1.waitForEvent('download');
 await p1.getByRole('button',{name:'导出原图备份',exact:true}).click();
 const download=await downloadPromise;await download.saveAs(out+'/roundtrip-backup.json');
 const pack=JSON.parse(await fs.readFile(out+'/roundtrip-backup.json','utf8'));
 assert.equal(pack.photos.length,1);assert.equal(pack.photos[0].sha256,sha);
 assert.equal(Buffer.from(pack.photos[0].dataUrl.split(',')[1],'base64').equals(png),true);
 const c2=await browser.newContext({acceptDownloads:true});const p2=await pageFor(c2);
 await upload(p2,'从备份恢复',out+'/roundtrip-backup.json');await eventually(p2,'新增 1 张');
 await upload(p2,'从备份恢复',out+'/roundtrip-backup.json');await eventually(p2,'跳过 1 张重复照片');
 const bad=structuredClone(pack);bad.photos.push({...pack.photos[0],sha256:'0'.repeat(64)});
 await upload(p2,'从备份恢复',{name:'corrupted.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify(bad))});
 await eventually(p2,'校验失败');
 assert.equal(await p2.evaluate(async()=> (await PhotoVault.list('demo-local')).length),1);
 // No partial writes when a later entry is invalid, including in a fresh store.
 const c3=await browser.newContext();const p3=await pageFor(c3);
 const result=await p3.evaluate(async input=>{
  try{await PhotoVault.restore(new Blob([input]),'atomic-user');return 'unexpected';}
  catch(e){return {count:(await PhotoVault.list('atomic-user')).length,message:e.message};}
 },JSON.stringify(bad));assert.equal(result.count,0);
 // Live adapter proves durable local data exists before acknowledge, then simulates outages.
 const c4=await browser.newContext({viewport:{width:1440,height:1000}});
 await c4.addInitScript(({b64,sha})=>{
  window.ackCalls=0;window.claimMode='valid';window.ackMode='offline';
  window.PhotoTransferAdapter={userId:'server-user',
   claim:async()=>({ownerId:window.claimMode==='wrong-owner'?'someone-else':'server-user',transferId:'transfer-1',sha256:window.claimMode==='bad-hash'?'0'.repeat(64):sha,byteLength:atob(b64).length,fileName:'手机错题.png',blob:new Blob([Uint8Array.from(atob(b64),c=>c.charCodeAt(0))],{type:'image/png'})}),
   acknowledge:async receipt=>{window.ackCalls++;const all=await PhotoVault.list('server-user');if(all.length!==1||all[0].sha256!==receipt.sha256)throw new Error('Acknowledged before persistence');await PhotoVault.verify(all[0]);if(window.ackMode==='offline')throw new Error('连接中断：原图已存本机，确认待重试。');return {status:window.ackMode==='waiting'?'waiting-processing':'deleted'};}
  };
 },{b64:png.toString('base64'),sha});
 const p4=await pageFor(c4);await eventually(p4,'已连接接收服务');
 async function claim(mode){await p4.evaluate(mode=>window.claimMode=mode,mode);await p4.locator('#relayCode').fill('482915');await p4.getByRole('button',{name:'接收并保存',exact:true}).click();}
 await claim('bad-hash');await eventually(p4,'校验值不一致');assert.equal(await p4.evaluate(()=>window.ackCalls),0);
 await claim('wrong-owner');await eventually(p4,'账号不匹配');assert.equal(await p4.evaluate(()=>window.ackCalls),0);
 await claim('valid');await eventually(p4,'确认待重试');assert.equal(await p4.evaluate(()=>window.ackCalls),1);
 await p4.reload();await eventually(p4,'删除确认待重试');
 await p4.evaluate(()=>window.ackMode='waiting');await p4.getByRole('button',{name:'重试确认',exact:true}).click();await eventually(p4,'等待服务器处理');
 await p4.evaluate(()=>window.ackMode='deleted');await p4.getByRole('button',{name:'重试确认',exact:true}).click();await eventually(p4,'临时副本已删除');
 assert.equal(await p4.evaluate(async()=> (await PhotoVault.list('server-user')).length),1);
 await p4.screenshot({path:out+'/服务器确认状态.png',fullPage:true});
 // A forced transaction failure must never call acknowledge.
 await p4.evaluate(()=>{window.PhotoVault.save=async()=>{throw new Error('本地空间不足，照片未保存。');};window.ackCalls=0;});
 await claim('valid');await eventually(p4,'本地空间不足');assert.equal(await p4.evaluate(()=>window.ackCalls),0);
 // Restoring originals never resurrects transfer deletion permissions.
 assert.equal(await p2.evaluate(async()=> (await PhotoVault.list('demo-local'))[0].receipts.length),0);
 const c5=await browser.newContext();const p5=await c5.newPage();p5.on('pageerror',e=>errors.push(e.message));
 await p5.goto(new URL('../index.html',import.meta.url).href+'#/relay');await eventually(p5,'接收服务待接入');
 await upload(p5,'选择本地照片',{name:'直接打开测试.png',mimeType:'image/png',buffer:png});await eventually(p5,'此次为本地导入');
 await p5.reload();await eventually(p5,'直接打开测试.png');
 await p1.getByText('我的错题.png',{exact:true}).first().click();await eventually(p1,'识别服务未连接');
 assert.equal(await p1.locator('.photo-original').evaluate(img=>img.complete&&img.naturalWidth>0),true);
 assert.deepEqual(errors,[]);
 console.log('PASS: real IndexedDB persistence, refresh, byte-exact backup/restore, duplicate skip, corrupt backup rejection, atomic restore, owner isolation, checksum failure, local save failure, offline acknowledgement, pending processing and idempotent retry.');
} finally {await browser.close();await new Promise(resolve=>server.close(resolve));}
