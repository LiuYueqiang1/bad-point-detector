// Run with PLAYWRIGHT_MODULE and EDGE_EXECUTABLE pointing to an available browser runtime.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { pathToFileURL } = require('node:url');
const { randomUUID } = require('node:crypto');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const root = path.join(__dirname, '..');
const url = process.env.COMPARE_TEST_URL || pathToFileURL(path.join(root, 'raw-compare.html')).href;
const side = (page, id) => page.locator('[data-side="' + id + '"]');
const input = (page, id) => side(page,id).locator('input[type=file]');
const sample = (name,w,h,frames,base,format='u16le',header=0,tail=0) => {
  const step = format==='u8'?1:2;
  const buffer = Buffer.alloc(header+w*h*frames*step+tail,0xee);
  for(let f=0;f<frames;f++) for(let i=0;i<w*h;i++) {
    const v = base+f*10+(i%50), offset=header+(f*w*h+i)*step;
    if(format==='u8') buffer.writeUInt8(v,offset);
    else if(format==='u16le') buffer.writeUInt16LE(v,offset);
    else buffer.writeUInt16BE(v,offset);
  }
  return {name,mimeType:'application/octet-stream',buffer};
};
async function ready(page, frame=1) {
  await page.waitForFunction(frame=>!document.getElementById('savePair').disabled && Number(document.getElementById('frameNumber').value)===frame,frame);
}
async function setValue(page, locator, value) {
  await locator.fill(String(value));
  await locator.dispatchEvent('change');
}
async function main() {
  const browser = await chromium.launch({executablePath:process.env.EDGE_EXECUTABLE,headless:true});
  try {
    const page = await browser.newPage({acceptDownloads:true,viewport:{width:1440,height:1000}});
    const errors=[],requests=[];
    page.on('pageerror',e=>errors.push(e.message));
    page.on('request',r=>requests.push(r.url()));
    await page.goto(url);
    await page.evaluate(()=>{document.getElementById('width').value=4;document.getElementById('height').value=3;});
    await page.locator('#applyGeometry').click();
    await side(page,'B').locator('[data-format]').selectOption('u16be');
    await setValue(page,side(page,'A').locator('[data-header]'),2);
    await input(page,'A').setInputFiles([
      sample('frame10.raw',4,3,1,200,'u16le',2,1),
      sample('frame2.raw',4,3,1,100,'u16le',2,1)
    ]);
    // Drop B rather than using the file dialog, to exercise drag-and-drop independently.
    const b=sample('after.bin',4,3,3,100,'u16be');
    const dataTransfer=await page.evaluateHandle(({bytes,name})=>{
      const dt=new DataTransfer();dt.items.add(new File([new Uint8Array(bytes)],name));return dt;
    },{bytes:Array.from(b.buffer),name:b.name});
    await side(page,'B').locator('.drop').dispatchEvent('drop',{dataTransfer});
    await dataTransfer.dispose();
    await ready(page);
    assert.match(await page.locator('#message').textContent(),/帧数不同/);
    assert.match(await side(page,'A').locator('[data-meta]').textContent(),/frame2\.raw/);
    assert.equal((await side(page,'A').locator('.file-list li').first().textContent()).startsWith('frame2.raw'),true);
    assert.equal(await page.locator('#frameTotal').textContent(),'/ 2');
    assert.equal(await side(page,'B').locator('[data-param=brightness]').isDisabled(),true);
    const pixels=async()=>page.locator('canvas').evaluateAll(nodes=>nodes.map(n=>Array.from(n.getContext('2d').getImageData(0,0,1,1).data)));
    let result=await pixels();assert.deepEqual(result[0],result[1]);
    await side(page,'A').locator('summary').first().click();
    await side(page,'A').locator('[data-param=brightness]').fill('20');
    await page.waitForFunction(()=>document.querySelector('canvas').getContext('2d').getImageData(0,0,1,1).data[0]===20);
    result=await pixels();assert.equal(result[0][0],20,JSON.stringify({error:await page.locator('#error').textContent(),stats:await side(page,'A').locator('[data-stats]').textContent(),brightness:await side(page,'A').locator('[data-param=brightness]').inputValue(),pixels:result,lut:await page.evaluate(()=>Array.from(RawCore.table(65535,100,111,1,20).slice(100,103)))}));assert.deepEqual(result[0],result[1]);
    await page.locator('#linked').uncheck();
    assert.equal(await side(page,'B').locator('[data-param=brightness]').isDisabled(),false);
    result=await pixels();assert.equal(result[0][0],20);assert.equal(result[1][0],0);
    await page.locator('#linked').check();
    await setValue(page,side(page,'B').locator('[data-start]'),2);
    await ready(page);
    assert.match(await side(page,'B').locator('[data-meta]').textContent(),/源帧 2/);
    await page.locator('#next').click();await ready(page,2);
    assert.match(await side(page,'A').locator('[data-meta]').textContent(),/frame10\.raw/);
    assert.match(await side(page,'B').locator('[data-meta]').textContent(),/源帧 3/);
    await page.locator('#fps').selectOption('50');
    await page.locator('#play').click();
    await page.waitForFunction(()=>document.getElementById('play').textContent==='播放');
    await ready(page,2);
    const [download]=await Promise.all([page.waitForEvent('download'),page.locator('#savePair').click()]);
    const png=await fs.readFile(await download.path());
    assert.equal(png.readUInt32BE(16),8);assert.equal(png.readUInt32BE(20),43);
    assert.equal(download.suggestedFilename(),'compare-A2-B3.png');
    await setValue(page,side(page,'B').locator('[data-start]'),999);
    assert.equal(await page.locator('#savePair').isDisabled(),true);
    assert.equal(await page.locator('#error').isVisible(),true);
    await setValue(page,side(page,'B').locator('[data-start]'),1);await ready(page);
    console.log('Passed natural sort, per-file headers/tails, BE decoding, drop, shared/independent mapping, offsets, playback, PNG, invalid-start recovery.');

    // Single and continuous files at all three supported resolutions, including mixed bit depths.
    for(const [w,h] of [[384,288],[640,512],[1280,1024]]) {
      await side(page,'A').locator('[data-clear]').click();
      await side(page,'B').locator('[data-clear]').click();
      await page.locator('#preset').selectOption(w+'x'+h);
      await setValue(page,side(page,'A').locator('[data-header]'),0);
      await side(page,'A').locator('[data-format]').selectOption('u8');
      await side(page,'B').locator('[data-format]').selectOption('u16le');
      await input(page,'A').setInputFiles(sample('before.y8',w,h,2,100,'u8'));
      await input(page,'B').setInputFiles(sample('after.y16',w,h,2,100));
      await ready(page);
      const sizes=await page.locator('canvas').evaluateAll(items=>items.map(c=>[c.width,c.height]));
      assert.deepEqual(sizes,[[w,h],[w,h]]);
      result=await pixels();assert.deepEqual(result[0],result[1]);
      await page.locator('[data-zoom="4"]').click();
      const boxes=await page.locator('.viewport').evaluateAll(nodes=>nodes.map(n=>{
        const r=n.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height};
      }));
      await page.mouse.move(boxes[0].x+200,boxes[0].y+120);
      await page.mouse.down();await page.mouse.move(boxes[0].x+240,boxes[0].y+155);await page.mouse.up();
      const offsets=await page.locator('canvas').evaluateAll(nodes=>nodes.map(n=>[n.style.left,n.style.top,n.style.width]));
      assert.deepEqual(offsets[0],offsets[1]);
      assert.equal(offsets[0][2],(w*4)+'px');
      await page.locator('[data-zoom="fit"]').click();
      const full=await page.locator('.viewport').evaluateAll(nodes=>nodes.map(n=>{
        const b=n.getBoundingClientRect(), c=n.querySelector('canvas').getBoundingClientRect();
        return c.left>=b.left-1 && c.right<=b.right+1 && c.top>=b.top-1 && c.bottom<=b.bottom+1;
      }));
      assert.deepEqual(full,[true,true]);
    }
    // Reject stale reads while jumping rapidly: the final request must win on BOTH sides.
    await page.evaluate(()=>{const s=document.getElementById('frameSlider');for(const v of [2,1,2]){s.value=v;s.dispatchEvent(new Event('input'));}});
    await ready(page,2);
    assert.equal(await page.locator('[data-meta]').filter({hasText:'源帧 2'}).count(),2);
    const aligned=await page.locator('.viewport').evaluateAll(nodes=>nodes.map(n=>Math.round(n.getBoundingClientRect().top)));
    assert.equal(aligned[0],aligned[1],'Both image viewports align even if only A settings are expanded.');
    console.log('Passed Y8/Y16 shared DN mapping, all 3 sizes, full-fit rendering, linked pan/zoom, and rapid final-frame selection.');
    const tag=randomUUID(), desktop=path.join(os.tmpdir(),'compare-desktop-'+tag+'.png'),mobile=path.join(os.tmpdir(),'compare-mobile-'+tag+'.png');
    await page.screenshot({path:desktop,fullPage:true});
    for(const width of [320,390,768,1024]) {
      await page.setViewportSize({width,height:844});
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
      if(width===390)await page.screenshot({path:mobile,fullPage:true});
    }
    assert.deepEqual(errors,[]);
    assert.deepEqual(requests.filter(requestUrl=>/^https?:/.test(requestUrl)&&new URL(requestUrl).origin!==new URL(url).origin),[]);
    assert.equal(requests.some(url=>/goatcounter|gc\.zgo\.at/.test(url)),false);
    console.log(JSON.stringify({desktop,mobile,consoleErrors:errors.length}));
  } finally {await browser.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
