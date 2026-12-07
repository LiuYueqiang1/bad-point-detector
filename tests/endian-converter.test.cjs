const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const html=fs.readFileSync(path.join(__dirname,'..','endian-converter.html'),'utf8');
const code=html.match(/<script id="endian-core">([\s\S]*?)<\/script>/)[1];
const context=vm.createContext({Uint8Array,Number,Error});
vm.runInContext(code,context);
const core=vm.runInContext('EndianCore',context);
const plain=value=>JSON.parse(JSON.stringify(value));

for(const {width,height} of core.resolutions) {
  test(`${width}x${height}: accepts any complete frame count and rejects incomplete data`,()=>{
    const fb=width*height*2;
    for(const count of [1,2,7,50,61,100,101,10000]) {
      const p=core.plan(fb*count,width,height);
      assert.equal(p.total,count);assert.equal(p.frames,count);assert.equal(p.bytes,fb*count);assert.equal(p.offset,0);
    }
    for(const size of [0,-1,NaN,fb-2,fb+1,fb*2+2])assert.throws(()=>core.plan(size,width,height));
  });
}

test('20–80 is 61 frames; inclusive single, first, and last frame ranges',()=>{
  const fb=640*512*2;
  const p=core.plan(fb*100,640,512,20,80);
  assert.deepEqual(plain(p),{frameBytes:fb,total:100,start:20,end:80,frames:61,offset:fb*19,bytes:fb*61});
  for(const frame of [1,50,100]) {
    const q=core.plan(fb*100,640,512,frame,frame);
    assert.equal(q.frames,1);assert.equal(q.offset,fb*(frame-1));assert.equal(q.bytes,fb);
  }
  for(const [start,end] of [[0,1],[20,19],[1,101],[1.5,2],[NaN,10],[1,Infinity]])assert.throws(()=>core.plan(fb*100,640,512,start,end));
});

test('frame counts remain accurate for files greater than 4 GiB',()=>{
  const fb=1280*1024*2, count=5000;
  const p=core.plan(fb*count,1280,1024,4999,5000);
  assert.equal(p.total,5000);assert.equal(p.offset,4998*fb);assert.equal(p.bytes,2*fb);
});

test('resolution ambiguity is reported rather than silently interpreting a large frame as four smaller ones',()=>{
  assert.deepEqual(plain(core.candidates(1280*1024*2)),[{width:640,height:512},{width:1280,height:1024}]);
  assert.equal(core.candidates(384*288*2*7).length,1);
  assert.equal(core.candidates(0).length,0);
  assert.equal(core.candidates(221185).length,0);
});

test('byte swap preserves raw values and original buffer; signed extremes and round trip',()=>{
  const bytes=Uint8Array.from([0x12,0x34,0,0,0xff,0xff,0x80,0,0x7f,0xff]);
  const swapped=core.swapEndian16(bytes.buffer);
  assert.deepEqual(Array.from(swapped),[0x34,0x12,0,0,0xff,0xff,0,0x80,0xff,0x7f]);
  assert.deepEqual(core.swapEndian16(swapped.buffer),bytes);
  assert.deepEqual(Array.from(bytes),[0x12,0x34,0,0,0xff,0xff,0x80,0,0x7f,0xff]);
  assert.throws(()=>core.swapEndian16(new ArrayBuffer(3)));
});

test('streaming selected frames produces exact bytes even when chunks cross frame boundaries',async()=>{
  const bytes=Uint8Array.from({length:240},(_,i)=>i);
  const file=new Blob([bytes]), p=core.plan(file.size,4,3,3,7);
  const parts=[];
  for await(const chunk of core.chunks(file,p,{chunkBytes:14})) {parts.push(chunk.bytes);assert.equal(chunk.bytes.length%2,0);}
  const actual=new Uint8Array(await new Blob(parts).arrayBuffer());
  assert.deepEqual(actual,core.swapEndian16(bytes.slice(48,168).buffer));
  assert.equal(actual.length,120);
});

test('chunk reads stay bounded; no whole-file read for large inputs',async()=>{
  const reads=[], file={size:8*1024**3,slice:(start,end)=>{reads.push([start,end]);return {arrayBuffer:async()=>new ArrayBuffer(end-start)};}};
  const p=core.plan(file.size,2,2,1024**3,1024**3);
  const parts=[];
  for await(const chunk of core.chunks(file,p))parts.push(chunk.bytes.length);
  assert.deepEqual(parts,[8]);assert.deepEqual(reads,[[file.size-8,file.size]]);
});

test('cancellation stops before further reads; short reads do not produce corrupt output',async()=>{
  const file=new Blob([new Uint8Array(240)]), p=core.plan(file.size,4,3);
  let count=0,cancelled=false;
  await assert.rejects(async()=>{for await(const chunk of core.chunks(file,p,{chunkBytes:24,cancelled:()=>cancelled})){count++;cancelled=true;}},error=>error.name==='AbortError');
  assert.equal(count,1);
  await assert.rejects(async()=>{for await(const chunk of core.chunks(file,p,{cancelled:()=>true}))assert.fail();},error=>error.name==='AbortError');
  const short={size:240,slice:()=>({arrayBuffer:async()=>new ArrayBuffer(2)})};
  await assert.rejects(async()=>{for await(const chunk of core.chunks(short,p))assert.fail();},/读取不完整/);
  await assert.rejects(async()=>{for await(const chunk of core.chunks(file,p,{chunkBytes:3}))assert.fail();},/正偶数/);
});

test('names distinguish both directions, full sequences, and exact frame ranges',()=>{
  assert.equal(core.outputName('sample.bin','BE_to_LE',384,288,core.plan(221184,384,288)),'sample_BE_to_LE_384x288.raw');
  assert.equal(core.outputName('sample.bin','LE_to_BE',384,288,core.plan(221184*100,384,288)),'sample_LE_to_BE_384x288_100frames.raw');
  assert.equal(core.outputName('sample.bin','LE_to_BE',384,288,core.plan(221184*100,384,288,20,80)),'sample_LE_to_BE_384x288_frames20-80.raw');
});

test('offline tool has no external dependencies, tracking, or uploads',()=>{
  assert.equal(/<script[^>]*\ssrc=|https?:\/\/|\bfetch\(/.test(html),false);
});
