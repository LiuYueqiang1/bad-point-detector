const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const root = path.join(__dirname, '..');
const html = fs.readFileSync(path.join(root, 'raw-compare.html'), 'utf8');
const original = fs.readFileSync(path.join(root, 'y16-y8-viewer.html'), 'utf8');
const script = (source, id) => source.match(new RegExp('<script id="' + id + '">([\\s\\S]*?)</script>'))[1];
const context = vm.createContext({ Uint8Array, Uint16Array, Uint32Array, DataView, ArrayBuffer, Intl, Blob });
for (const id of ['pixel-core', 'view-core', 'compare-core']) vm.runInContext(script(html, id), context);
const { RawCore: raw, ViewCore: view, CompareCore: compare } = vm.runInContext('({RawCore, ViewCore, CompareCore})', context);
const plain = value => JSON.parse(JSON.stringify(value));

test('comparison keeps the existing proven decoder and pixel view mathematics', () => {
  for (const id of ['pixel-core', 'view-core']) assert.equal(script(html, id).replace(/\r\n/g,'\n'), script(original, id).replace(/\r\n/g,'\n'));
});

for (const [width, height] of [[384,288],[640,512],[1280,1024]]) {
  for (const format of ['u8','u16le','u16be']) {
    test(`${width}x${height} ${format}: exact frame bytes, header, trailing data, and decoding`, () => {
      const pixels = raw.geometry(width,height), bytes = pixels * (format === 'u8' ? 1 : 2);
      const plan = raw.plan([{name:'one.bin',size:bytes*2+19}],pixels,format,17);
      assert.equal(plan.total,2);
      assert.equal(plan.frameBytes,bytes);
      assert.equal(plan.trailing[0].bytes,2);
      assert.equal(raw.locate(plan,2).offset,17+bytes);
      const buffer = new ArrayBuffer(bytes), data = new DataView(buffer);
      if(format==='u8') { data.setUint8(0,123);data.setUint8(bytes-1,249); }
      else { data.setUint16(0,0x1234,format==='u16le');data.setUint16(bytes-2,0xabcd,format==='u16le'); }
      const values=raw.decode(buffer,pixels,format);
      assert.equal(values[0],format==='u8'?123:0x1234);
      assert.equal(values[pixels-1],format==='u8'?249:0xabcd);
      assert.throws(()=>raw.decode(new ArrayBuffer(bytes-1),pixels,format));
    });
  }
}

test('numeric file order and per-file boundaries do not concatenate partial frames', () => {
  const files=compare.sorted([{name:'frame10.raw',size:27},{name:'frame2.raw',size:27}]);
  assert.deepEqual(Array.from(files,f=>f.name),['frame2.raw','frame10.raw']);
  const p=raw.plan(files,12,'u16be',2);
  assert.equal(p.total,2);
  assert.equal(p.trailing.length,2);
  assert.equal(raw.locate(p,2).file.name,'frame10.raw');
  assert.equal(raw.locate(p,2).offset,2);
});

test('paired count respects different lengths, manual offsets, missing sides, and errors', () => {
  assert.equal(compare.pairedCount([{total:100},{total:80}],[20,1]),80);
  assert.equal(compare.pairedCount([{total:100},{total:80}],[1,20]),61);
  assert.equal(compare.pairedCount([null,{total:80}],[999,2]),79);
  assert.equal(compare.pairedCount([null,null],[1,1]),0);
  for(const bad of [0,-1,1.5,NaN,101]) assert.throws(()=>compare.pairedCount([{total:100},{total:80}],[bad,1]));
});

test('shared display maps the same raw value identically, and validates range/gamma', () => {
  const lut=raw.table(65535,0,255,1,0);
  assert.equal(lut[0],0);assert.equal(lut[128],128);assert.equal(lut[255],255);assert.equal(lut[65535],255);
  assert.equal(raw.table(65535,0,255,1,20)[128],148);
  assert.equal(raw.table(65535,0,255,2,0)[64],128);
  assert.throws(()=>raw.table(65535,50,50,1,0));
  assert.throws(()=>raw.table(65535,0,255,0,0));
  assert.throws(()=>raw.table(65535,0,255,1,129));
});

test('both views share a source center while native buffers remain full size', () => {
  const a=view.layout(1280,1024,600,500,'fit',639.5,511.5);
  assert.ok(a.width<=600&&a.height<=500);
  const b=view.layout(1280,1024,600,500,'4',320,200);
  assert.equal(b.width,5120);
  const p=view.point(b,300,250);
  assert.equal(p.x,320);assert.equal(p.y,200);
  assert.deepEqual(plain(view.pan(320,200,40,80,4,1280,1024)),{cx:310,cy:180});
});

test('navigation has eight tools and the comparison is self-contained without analytics', () => {
  const nav=fs.readFileSync(path.join(root,'index.html'),'utf8');
  assert.equal((nav.match(/class="tool-link"/g)||[]).length,8);
  assert.ok(nav.includes('href="raw-compare.html"'));
  assert.equal(/<script[^>]+src=|goatcounter|\bfetch\(/.test(html),false);
});
