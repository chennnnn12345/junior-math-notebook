import {spawn, spawnSync} from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import {chromium} from '../test-browser.mjs';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
const root=path.dirname(fileURLToPath(import.meta.url));
const directory=await fs.mkdtemp(path.join(root,'math-transfer-test-'));
const python=process.env.PYTHON || 'python';
const withOcr = process.argv.includes('--ocr');
const runtime = withOcr ? path.resolve(root, '../.venv-ocr/Scripts/python.exe') : python;
const modelArgs = withOcr ? ['--ocr-models', path.join(root, '.ocr-cache/manual')] : [];
const child=spawn(runtime,['-u',path.join(root,'server.py'),'--port','0','--data-dir',directory,...modelArgs],{windowsHide:true});
let diagnostic = '';
child.stderr.on('data', chunk => { diagnostic = (diagnostic + chunk).slice(-2500); });
const exited = new Promise(resolve => child.once('exit', resolve));
let browser;
try{
 const url=await new Promise((resolve,reject)=>{let text='';const timer=setTimeout(()=>reject(new Error('Server startup timeout')),10000);child.stdout.on('data',b=>{text+=b;const m=text.match(/http:\/\/127\.0\.0\.1:\d+/);if(m){clearTimeout(timer);resolve(m[0]);}});child.once('error',reject);child.once('exit',code=>reject(new Error('Server exited '+code)));});
 browser=await chromium.launch({executablePath:'C:/Program Files/Google/Chrome/Application/chrome.exe',headless:true});
 const page=await browser.newPage({viewport:{width:1440,height:1000}});const errors=[];page.on('pageerror',e=>errors.push(e.message));
 // Opening a chapter populates the side sheet. Its hidden contents must not
 // stretch the map when the two columns merge back into one.
 for (const route of ['/mastery', '/teacher/mastery']) {
   await page.goto(url+'/#'+route);
   const panel = page.locator('.mind-panel');
   const subject = panel.locator('.subject');
   const layout = () => panel.evaluate(async el => {
     await Promise.all(el.getAnimations({subtree:true}).map(animation => animation.finished));
     const box = el.querySelector('.subject').getBoundingClientRect();
     return {height: el.offsetHeight, x: Math.round(box.x + box.width/2), y: Math.round(box.y + box.height/2)};
   });
   await subject.waitFor();
   const start = await layout();
   await subject.click();
   await panel.locator('.subject[aria-expanded=true]').waitFor();
   await panel.locator('.chapter[data-branch="1"]').click();
   await panel.locator('.mind-leaf').first().waitFor();
   await layout();
   await subject.click();
   await panel.locator('.subject[aria-expanded=false]').waitFor();
   assert.deepEqual(await layout(), start, route + ' should return to its original center and height');
 }
 await page.goto(url+'/#/relay');await page.getByRole('button',{name:'服务端上传测试',exact:true}).waitFor();
 const chooser=page.waitForEvent('filechooser');await page.getByRole('button',{name:'服务端上传测试',exact:true}).click();
 const file = withOcr ? path.resolve(root, 'fixtures/math-sample.png') :
   {name:'server-test.png',mimeType:'image/png',buffer:Buffer.from(await page.evaluate(() => {
     const canvas = document.createElement('canvas');
     canvas.width = 200;
     canvas.height = 140;
     const drawing = canvas.getContext('2d');
     drawing.fillStyle = '#fff';
     drawing.fillRect(0, 0, 200, 140);
     drawing.fillStyle = '#222';
     drawing.fillText('Uploaded source', 12, 35);
     drawing.strokeRect(90, 62, 58, 38);
     return canvas.toDataURL('image/png').split(',')[1];
   }), 'base64')};
 await(await chooser).setFiles(file);
 const notice=page.locator('.photo-feedback.success');await notice.waitFor();const code=(await notice.textContent()).match(/\d{6}/)[0];
 assert.equal((await fs.readdir(directory)).filter(f=>f.endsWith('.blob')).length,1);
 await page.locator('#relayCode').fill(code);await page.getByRole('button',{name:'接收并保存',exact:true}).click();
 if (withOcr) {
   await page.getByText('math-sample.png',{exact:true}).click();
   await page.locator('#photoOcr .photo-ocr-text').filter({hasText:'ABC'}).waitFor({timeout:240000});
   await page.getByRole('img', {name:'题目附图 1'}).waitFor();
   await page.route('**/api/photos/*/ocr', route => route.abort());
   await page.reload();
   await page.locator('#photoOcr .photo-ocr-text').filter({hasText:'ABC'}).waitFor();
   await page.getByRole('img', {name:'题目附图 1'}).waitFor();
   await page.getByRole('button',{name:'返回照片库'}).click();
 }
 await page.getByText(/^本机已校验 · 临时副本已删除/).waitFor();
 assert.equal((await fs.readdir(directory)).filter(f=>f.endsWith('.blob')).length,0);
 await page.reload();await page.getByText(withOcr ? 'math-sample.png' : 'server-test.png',{exact:true}).waitFor();
 assert.equal(await page.evaluate(async()=> (await PhotoVault.list(PhotoTransferAdapter.userId)).length),1);
 if (!withOcr) {
   const sample = String.raw`$(-2)^{2}+2^{2}=(\quad)$ A 0 B 2 C 4 D 8
分解因式： $ 4a^{2}-1= $() A $ (2a-1)(2a+1) $ B $ (a-2)(a+2) $ C $ (a-4)(a+1) $ D $ (4a-1)(a+1) $
$$\frac{x^2}{2}$$
$\unsupportedCommand$ <img src=x>`;
   const secondStem = '已知圆的半径为 5，求圆的周长。';
   const firstBlocks = [
     {type:'text',bbox:[10,20,112,42],text:sample},
     {type:'image',bbox:[80,50,160,110]}, {type:'image',bbox:[0,0,200,140]}
   ];
   const secondBlock = {type:'text',bbox:[10,115,112,140],text:secondStem};
   await page.route('**/api/photos/*/ocr', route => route.fulfill({json:{
     status:'succeeded', transferState:'deleted',
     result:{text:sample + '\n\n' + secondStem, hasFigure:true, width:200, height:140,
       questionRecognition:'ai', blocks:[...firstBlocks, secondBlock], questions:[
         {number:1,title:'乘方与因式分解',text:sample,hasFigure:true,blocks:firstBlocks,
           rawText:sample + '\n解：4-4=0\n答：A\n教师批改：看清符号',
           answer:'A',steps:'4-4=0',teacherFeedback:'看清符号'},
         {number:2,title:'计算圆的周长',text:secondStem,hasFigure:false,blocks:[secondBlock]}
       ]}
   }}));
   const vocabulary = [
     {code:'KP-2.1.01', name:'相交线与平行线', topic:'图形的性质'},
     {code:'KP-1.1.06', name:'因式分解', topic:'数与式'}
   ];
   const analyses = new Map();
   await page.route('**/api/photos/*/analysis', route => {
     const pathname = new URL(route.request().url()).pathname;
     let analysis = analyses.get(pathname) || null;
     const input = route.request().postDataJSON();
     if (input) {
       const primary = input.action === 'edit' ? input.primary : 'KP-2.1.01';
       analysis = {primary, related:[], needsReview:true, answer:input.answer ?? analysis?.answer ?? '',
         steps:input.steps ?? analysis?.steps, teacherFeedback:input.teacherFeedback ?? analysis?.teacherFeedback,
         difficulty:2, correction:'用平行线的角关系核对答案。'};
       analyses.set(pathname, analysis);
     }
     const recommendations = analysis ? [{
       id:'zj-2025-02', year:2025, number:2, title:'平行线被截后的角度'
     }, {id:'zj-2026-19', year:2026, number:19, title:'显示屏支架的全等证明'}] : [];
     return route.fulfill({json:{enabled:true, vocabulary, analysis, recommendations}});
   });
   await page.goto(url + '/#/mistakes');
   await page.reload();
   await page.getByRole('heading', {name:'计算圆的周长', exact:true}).click();
   const secondDetail = page.url();
   assert.match(secondDetail, /-2$/);
   await page.locator('.photo-ocr-text').filter({hasText:secondStem}).waitFor();
   assert.equal(await page.getByRole('img', {name:'题目附图 1'}).count(), 0);
   const secondPrint = await page.evaluate(() => PhotoPage.printContent(location.hash.split('/').pop()));
   assert.equal(secondPrint.text, secondStem);
   assert.equal(secondPrint.figures.length, 0);
   await page.getByRole('link', {name:'乘方与因式分解', exact:true}).click();
   const text = page.locator('.photo-ocr-text');
   await text.locator('mfrac').waitFor();
   await page.getByRole('img', {name:'题目附图 1'}).waitFor();
   assert.equal(await text.locator('math').count(), 7);
   assert.equal(await text.locator('msup').count(), 4);
   assert.match(await text.innerText(), /A 0 B 2 C 4 D 8/);
   assert.match(await text.innerText(), /分解因式/);
   assert.match(await text.innerText(), /\\unsupportedCommand/);
   assert.equal(await text.locator('img').count(), 0);
   assert.doesNotMatch(await text.innerText(), /看清符号|4-4=0/);
   assert.match(await page.locator('.photo-ocr-raw').textContent(), /教师批改：看清符号/);
   await page.getByLabel('我的作答（选填）').waitFor();
   assert.equal(await page.getByLabel('我的作答（选填）').inputValue(), 'A');
   assert.equal(await page.locator('textarea[name=steps]').inputValue(), '4-4=0');
   assert.equal(await page.locator('textarea[name=teacherFeedback]').inputValue(), '看清符号');
   await page.getByLabel('我的作答（选填）').fill('B');
   await page.getByRole('button', {name:'AI 分析', exact:true}).click();
   await page.getByText('分析已完成。', {exact:true}).waitFor();
   await page.getByRole('heading', {name:'错题详情'}).waitFor();
   await page.getByRole('heading', {name:'AI 分析'}).waitFor();
   assert.equal(await page.locator('.photo-student-answer').innerText(), 'B');
   await page.getByRole('button', {name:'加入打印单'}).click();
   await page.getByRole('button', {name:'移出打印单'}).waitFor();
   const detailUrl = page.url();
   await page.goto(url + '/#/mistake/m2');
   await page.getByRole('button', {name:'加入打印单'}).click();
   await page.goto(url + '/#/print');
   await page.getByLabel('包含变式练习').check();
   const opened = page.waitForEvent('popup');
   await page.getByRole('button', {name:'生成并打开打印页'}).click();
   const printPage = await opened;
   await printPage.waitForFunction(() => document.querySelector('.toolbar button')?.disabled === false);
   assert.match(await printPage.locator('.question').first().textContent(), /分解因式/);
   assert.doesNotMatch(await printPage.locator('.question').first().textContent(), /看清符号|4-4=0/);
   assert.match(await printPage.locator('.solutions').textContent(), /看清符号/);
   assert.equal(await printPage.locator('.question').first().locator('mfrac').count(), 1);
   const printedImages = await printPage.locator('main img').evaluateAll(images =>
     images.map(image => [image.naturalWidth, image.naturalHeight]));
   assert.deepEqual(printedImages, [[104, 80]]);
   assert.equal(await printPage.getByText('server-test.png', {exact:false}).count(), 0);
   assert.equal(await printPage.getByText('D. 1', {exact:true}).count(), 1);
   assert.match(await printPage.locator('.solutions').textContent(), /用平行线的角关系核对答案/);
   await printPage.emulateMedia({media:'print'});
   assert.equal(await printPage.locator('.toolbar').isVisible(), false);
   await printPage.close();
   await page.getByLabel('附答案、原作答与解析').uncheck();
   const exerciseOpened = page.waitForEvent('popup');
   await page.getByRole('button', {name:'生成并打开打印页'}).click();
   const exercisePage = await exerciseOpened;
   await exercisePage.getByRole('heading', {name:'变式练习'}).waitFor();
   assert.equal(await exercisePage.locator('.solutions').count(), 0);
   assert.equal(await exercisePage.getByText('D. 1', {exact:true}).count(), 1);
   await exercisePage.close();
   await page.goto(detailUrl);
   assert.equal(await page.locator('.photo-source').getAttribute('open'), null);
   await page.getByText('查看原图', {exact:true}).click();
   await page.getByRole('img', {name:'错题原始照片'}).waitFor();
   await page.getByText('查看原图', {exact:true}).click();
   await page.getByText('修改标签', {exact:true}).click();
   assert.equal(await page.getByLabel('主知识点', {exact:true}).inputValue(), 'KP-2.1.01');
   await page.getByLabel('主知识点', {exact:true}).selectOption('KP-1.1.06');
   await page.getByRole('button', {name:'保存标签'}).click();
   await page.getByText('标签已保存。', {exact:true}).waitFor();
   const recommendation = page.getByRole('link', {name:/平行线被截后的角度/});
   assert.equal(await recommendation.getAttribute('href'), '#/exams/zj-2025-02');
   await recommendation.click();
   await page.waitForURL('**/#/exams/zj-2025-02');
   await page.goBack();
   assert.equal(await page.getByLabel('主知识点', {exact:true}).inputValue(), 'KP-1.1.06');
   const classified = page.url();
   await page.getByRole('button', {name:'开始真题训练'}).click();
   await page.getByRole('heading', {name:'平行线被截后的角度'}).waitFor();
   await page.getByRole('link', {name:'下一题'}).click();
   await page.getByRole('heading', {name:'显示屏支架的全等证明'}).waitFor();
   await page.getByRole('link', {name:'返回错题'}).click();
   await page.waitForURL(classified);
   await page.goto(url + '/#/mistakes');
   await page.reload();
   const row = page.locator('.mitem').filter({hasText:'乘方与因式分解'});
   await row.getByText('因式分解', {exact:true}).waitFor();
   await page.goto(classified);
   const removals = [];
   page.on('request', request => {
     if (request.url().endsWith('/api/mistakes/remove')) removals.push(request.postDataJSON());
   });
   page.once('dialog', dialog => dialog.dismiss());
   await page.getByRole('button', {name:'删除错题'}).click();
   assert.equal(removals.length, 0);
   await page.route('**/api/mistakes/remove', route => route.abort(), {times:1});
   page.once('dialog', dialog => dialog.accept());
   await page.getByRole('button', {name:'删除错题'}).click();
   await page.getByText('未收到删除确认，请检查电脑服务后重试。', {exact:true}).waitFor();
   assert.equal(page.url(), classified);
   assert.equal(await page.evaluate(async () => (await PhotoVault.list(PhotoTransferAdapter.userId)).length), 1);
   page.once('dialog', dialog => dialog.accept());
   await page.getByRole('button', {name:'删除错题'}).click();
   await page.waitForURL('**/#/mistakes');
   assert.equal(removals.at(-1).wholePhoto, false);
   await page.getByRole('heading', {name:'乘方与因式分解', exact:true}).waitFor({state:'hidden'});
   await page.getByRole('heading', {name:'计算圆的周长', exact:true}).click();
   await page.waitForURL(secondDetail);
   await page.locator('.photo-ocr-text').filter({hasText:secondStem}).waitFor();
   await page.getByText('手动选择标签', {exact:true}).waitFor();
   page.once('dialog', dialog => dialog.accept());
   await page.getByRole('button', {name:'删除错题'}).click();
   await page.waitForURL('**/#/mistakes');
   assert.equal(removals.at(-1).wholePhoto, true);
   assert.equal(removals.at(-1).mistakeId, removals[0].mistakeId + '-2');
   await page.reload();
   assert.equal(await page.evaluate(async () => {
     await window.photoBackendReady;
     return (await PhotoVault.list(PhotoTransferAdapter.userId)).length;
   }), 0);

   for (const [route, selector] of [['mistake/m1', '.vrow'], ['train/m1', '.qmeta'], ['teacher/review', '.qcheck']]) {
     await page.goto(url + '/#/' + route);
     await page.locator(selector).first().waitFor();
     assert.doesNotMatch(await page.locator('.page').innerText(), /R9-|Q\d{6}/);
     if (route === 'mistake/m1') {
       assert.deepEqual(await page.locator('.vrow .idx').allTextContents(), ['1', '2']);
       assert.deepEqual(await page.locator('.vrow .tag').allTextContents(), ['填空', '填空']);
     }
   }
   await page.goto(url + '/#/mistake/m3');
   await page.getByRole('button', {name:'加入打印单'}).click();
   page.once('dialog', dialog => dialog.accept());
   await page.getByRole('button', {name:'删除错题'}).click();
   await page.waitForURL('**/#/mistakes');
   await page.goto(url + '/#/review');
   await page.getByRole('button', {name:'开始复习（4）'}).waitFor();
   await page.reload();
   await page.goto(url + '/#/mistake/m3');
   await page.getByText('题目不存在', {exact:true}).waitFor();
 }
 assert.deepEqual(errors,[]);
 console.log('PASS: browser -> real server upload -> claim -> IndexedDB -> acknowledgement -> actual temp-file deletion -> reload.');
}catch(error){
 console.error('Backend exit code:', child.exitCode, diagnostic);
 throw error;
}finally{
 if(browser)await browser.close();
 if(child.pid && child.exitCode === null && child.signalCode === null) {
   // On Windows the venv launcher owns a separate Python process.
   if (!withOcr || spawnSync('taskkill.exe',['/PID',String(child.pid),'/T','/F'],{windowsHide:true}).status !== 0) {
     child.kill();
   }
 }
 await exited;
 const target=path.resolve(directory);assert.equal(path.dirname(target),root);assert.ok(path.basename(target).startsWith('math-transfer-test-'));
 await fs.rm(target,{recursive:true,force:true,maxRetries:10,retryDelay:150});
}
