const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const os=require('node:os');
const {randomUUID}=require('node:crypto');
const {pathToFileURL}=require('node:url');
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const url=process.env.ENDIAN_TEST_URL||pathToFileURL(path.join(__dirname,'..','endian-converter.html')).href;
function sample(w,h,n) {
  const fb=w*h*2,buffer=Buffer.alloc(fb*n);
  for(let i=0;i<buffer.length;i++)buffer[i]=(i*13+Math.floor(i/fb)*7+3)&255;
  return {name:'capture_'+n+'frames.bin',mimeType:'application/octet-stream',buffer};
}
function swapped(buffer){const out=Buffer.from(buffer);out.swap16();return out;}
function hash(bytes){let value=2166136261;for(const b of bytes)value=Math.imul(value^b,16777619)>>>0;return value;}
async function ready(page){await page.waitForFunction(()=>!document.getElementById('convertButton').disabled&&document.getElementById('inputPreview').textContent!=='--');}
async function download(page){const [file]=await Promise.all([page.waitForEvent('download'),page.locator('#convertButton').click()]);return {name:file.suggestedFilename(),bytes:await fs.readFile(await file.path())};}
async function main(){
  const browser=await chromium.launch({executablePath:process.env.EDGE_EXECUTABLE,headless:true});
  try{
    const page=await browser.newPage({acceptDownloads:true,viewport:{width:1440,height:1000}}),errors=[],network=[];
    page.on('pageerror',e=>errors.push(e.message));page.on('request',r=>network.push(r.url()));
    // Simulate a writable file so tests can inspect commit/abort without touching any user file.
    await page.addInitScript(()=>{
      window.__disk={writes:[],closed:false,aborted:false,delay:0,pickerCancel:false,fail:false};
      window.showSaveFilePicker=async options=>{
        const d=window.__disk;d.name=options.suggestedName;
        if(d.pickerCancel){const error=new Error('cancelled');error.name='AbortError';throw error;}
        d.writes=[];d.closed=false;d.aborted=false;
        return {createWritable:async()=>({
          write:async bytes=>{d.writing=true;if(d.delay)await new Promise(r=>setTimeout(r,d.delay));if(d.fail)throw new Error('disk failed');d.writes.push(new Uint8Array(bytes));},
          close:async()=>{d.closed=true;},abort:async()=>{d.aborted=true;d.writes=[];}
        })};
      };
    });
    await page.goto(url);
    const source=sample(384,288,101),fb=384*288*2;
    await page.locator('#fileInput').setInputFiles(source);await ready(page);
    assert.match(await page.locator('#frameSummary').textContent(),/101/);
    const all=await download(page);
    assert.equal(all.name,'capture_101frames_BE_to_LE_384x288_101frames.raw');
    assert.deepEqual(all.bytes,swapped(source.buffer));
    await page.locator('#allFrames').uncheck();
    await page.locator('#startFrame').fill('20');await page.locator('#endFrame').fill('80');await ready(page);
    assert.match(await page.locator('#frameSummary').textContent(),/共 61 帧/);
    await page.locator('[data-direction=LE_to_BE]').click();
    const selected=await download(page),expected=swapped(source.buffer.subarray(fb*19,fb*80));
    assert.equal(selected.name,'capture_101frames_LE_to_BE_384x288_frames20-80.raw');
    assert.deepEqual(selected.bytes,expected);
    const preview=Array.from(source.buffer.subarray(fb*19,fb*19+16)).map(v=>v.toString(16).padStart(2,'0').toUpperCase()).join(' ');
    assert.equal(await page.locator('#inputPreview').textContent(),preview);
    await page.locator('#startFrame').fill('80');await page.locator('#endFrame').fill('80');await ready(page);
    const single=await download(page);assert.equal(single.bytes.length,fb);assert.deepEqual(single.bytes,swapped(source.buffer.subarray(fb*79,fb*80)));
    await page.locator('#endFrame').fill('79');assert.equal(await page.locator('#convertButton').isDisabled(),true);
    await page.locator('#startFrame').fill('20');await page.locator('#endFrame').fill('80');await ready(page);
    console.log('Passed whole-file 101-frame conversion, exact 20–80 range, single-frame selection, directions, preview, and invalid-range recovery.');

    await page.locator('#saveMode').selectOption('direct');
    await page.locator('#convertButton').click();
    await page.waitForFunction(()=>window.__disk.closed);
    const disk=await page.evaluate(()=>{
      const d=window.__disk;let value=2166136261;
      for(const part of d.writes)for(const b of part)value=Math.imul(value^b,16777619)>>>0;
      return {bytes:d.writes.reduce((n,p)=>n+p.length,0),hash:value,lengths:d.writes.map(p=>p.length),name:d.name};
    });
    assert.equal(disk.bytes,expected.length);assert.equal(disk.hash,hash(expected));assert.equal(disk.name,selected.name);
    assert.ok(disk.lengths.every(n=>n<=8*1024*1024&&n%2===0));
    await page.evaluate(()=>{window.__disk.delay=300;window.__disk.writing=false;});
    await page.locator('#convertButton').click();
    await page.waitForFunction(()=>window.__disk.writing);
    assert.equal(await page.locator('#resetButton').isDisabled(),true);
    await page.locator('#cancelButton').click();
    await page.waitForFunction(()=>window.__disk.aborted);
    assert.equal(await page.evaluate(()=>window.__disk.closed),false);
    assert.match(await page.locator('#validationMessage').textContent(),/已取消/);
    await page.evaluate(()=>{window.__disk.delay=0;window.__disk.fail=true;});
    await page.locator('#convertButton').click();
    await page.waitForFunction(()=>document.getElementById('validationMessage').textContent.includes('disk failed'));
    assert.equal(await page.evaluate(()=>window.__disk.aborted),true);
    await page.evaluate(()=>{window.__disk.fail=false;window.__disk.pickerCancel=true;});
    await page.locator('#convertButton').click();
    await page.waitForFunction(()=>document.getElementById('validationMessage').textContent.includes('已取消'));
    console.log('Passed direct streaming byte identity, bounded writes, cancel rollback, write-failure rollback, and save-dialog cancellation (simulated file sink).');

    await page.locator('#saveMode').selectOption('download');
    const largeFrame=sample(1280,1024,1);
    await page.locator('#fileInput').setInputFiles(largeFrame);
    assert.equal(await page.locator('#convertButton').isDisabled(),true);
    assert.match(await page.locator('#resolutionHint').textContent(),/640×512（4帧）/);
    await page.locator('[data-width="1280"]').click();await ready(page);
    const big=await download(page);assert.deepEqual(big.bytes,swapped(largeFrame.buffer));
    const frame7=sample(640,512,7);
    await page.locator('#fileInput').setInputFiles(frame7);await ready(page);
    const seven=await download(page);assert.deepEqual(seven.bytes,swapped(frame7.buffer));
    const dt=await page.evaluateHandle(()=>{const d=new DataTransfer();d.items.add(new File([new Uint8Array(221185)],'odd.raw'));return d;});
    await page.locator('#dropZone').dispatchEvent('drop',{dataTransfer:dt});await dt.dispose();
    assert.equal(await page.locator('#convertButton').isDisabled(),true);
    assert.match(await page.locator('#validationMessage').textContent(),/偶数/);
    await page.locator('#fileInput').setInputFiles({name:'incomplete.bin',mimeType:'application/octet-stream',buffer:Buffer.alloc(655362)});
    assert.equal(await page.locator('#convertButton').isDisabled(),true);
    assert.match(await page.locator('#validationMessage').textContent(),/完整帧/);
    await page.locator('#fileInput').setInputFiles(source);await ready(page);
    await page.locator('#allFrames').uncheck();await page.locator('#startFrame').fill('20');await page.locator('#endFrame').fill('80');await ready(page);
    const tag=randomUUID(),desktop=path.join(os.tmpdir(),'endian-desktop-'+tag+'.png'),mobile=path.join(os.tmpdir(),'endian-mobile-'+tag+'.png');
    await page.screenshot({path:desktop,fullPage:true});
    for(const width of [320,390,768]){
      await page.setViewportSize({width,height:844});
      assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
      if(width===390)await page.screenshot({path:mobile,fullPage:true});
    }
    await page.locator('#resetButton').click();
    assert.equal(await page.locator('#convertButton').isDisabled(),true);
    assert.equal(await page.locator('#inputPreview').textContent(),'--');
    assert.deepEqual(errors,[]);
    assert.equal(network.some(u=>/^https?:/.test(u)&&new URL(u).origin!==new URL(url).origin),false);
    console.log('Passed all 3 resolutions, ambiguity confirmation, drop input, incomplete/odd rejection, responsive layout, and reset.');
    console.log(JSON.stringify({desktop,mobile,consoleErrors:errors.length}));
  }finally{await browser.close();}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
