import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createProject,readProject,restoreProject,PROJECT_MAGIC,PROJECT_MAX_BYTES,PROJECT_METADATA_BYTES} from '../src/project.mjs';
const id=n=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==','base64');
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const page=n=>({id:id(n),name:`synthetic-${n}.png`,size:png.length,blob:new Blob([png],{type:'image/png'}),preview:new Blob(['synthetic preview'],{type:'image/jpeg'}),hash:digest(png),rotation:n===2?90:0,width:1,height:1,taskIds:[id(100)],analysis:{blank:false,darkRatio:.1,deviation:3}});
const state=()=>({version:1,pages:[page(1),page(2)],tasks:[{id:id(100),label:'Synthetic task <literal>'}],selected:id(2)});
async function metadata(file){const b=new Uint8Array(await file.arrayBuffer()),length=new DataView(b.buffer).getUint32(12);return {meta:JSON.parse(new TextDecoder().decode(b.subarray(16,16+length))),payload:b.subarray(16+length)};}
function packet(meta,payload=new Uint8Array()){
  const data=new TextEncoder().encode(JSON.stringify(meta)),length=new Uint8Array(4);new DataView(length.buffer).setUint32(0,data.length);return new Blob([PROJECT_MAGIC,length,data,payload]);
}
const decode=async file=>{const bytes=await file.arrayBuffer();return {...page(1),name:file.name,size:file.size,blob:new Blob([bytes],{type:file.type}),hash:digest(Buffer.from(bytes))};};

test('portable file roundtrip retains original bytes, page UUID/order/rotation, task links and view',async()=>{
  const original=state(),file=await createProject(original),decoded=await readProject(file);
  assert.equal(new TextDecoder().decode(await file.slice(0,12).arrayBuffer()),PROJECT_MAGIC);
  assert.deepEqual(decoded.pages.map(p=>[p.id,p.rotation,p.taskIds]),original.pages.map(p=>[p.id,p.rotation,p.taskIds]));assert.deepEqual(decoded.tasks,original.tasks);assert.equal(decoded.selected,original.selected);
  for(const p of decoded.pages)assert.deepEqual(Buffer.from(await p.blob.arrayBuffer()),png);
  assert.equal(file.size,16+new TextEncoder().encode(JSON.stringify((await metadata(file)).meta)).length+png.length*2);
  let rotations=0;const restored=await restoreProject(file,{decodeImage:decode,rotatePreview:async()=>{rotations++;return new Blob(['rotated preview'],{type:'image/jpeg'});}});
  assert.equal(rotations,1);assert.deepEqual(restored.pages.map(p=>[p.id,p.rotation,p.hash,p.taskIds]),original.pages.map(p=>[p.id,p.rotation,p.hash,p.taskIds]));assert.equal(restored.selected,id(2));assert.deepEqual(restored.tasks,original.tasks);
});

test('tasks-only and empty projects are valid; restoring them does not call image decoding',async()=>{
  for(const tasks of [[{id:id(100),label:'Tasks without photographs'}],[]]){
    const draft={pages:[],tasks,selected:null},file=await createProject(draft),restored=await restoreProject(file,{decodeImage:()=>{throw Error('Must not decode');}});
    assert.deepEqual(restored,{version:1,...draft});
  }
});

test('format/version, malformed UTF-8/JSON and invalid metadata headers reject safely',async()=>{
  const file=await createProject(state()),{meta,payload}=await metadata(file);
  for(const bad of [new Blob(['not a project']),new Blob(['SCANPROOF/2\n',await file.slice(12).arrayBuffer()]),packet({...meta,version:2},payload),packet({...meta,format:'other'},payload)])await assert.rejects(readProject(bad),/проект|Формат/);
  const header=new Uint8Array(16);header.set(new TextEncoder().encode(PROJECT_MAGIC));new DataView(header.buffer).setUint32(12,PROJECT_METADATA_BYTES+1);await assert.rejects(readProject(new Blob([header])),/заголовок/);
  new DataView(header.buffer).setUint32(12,2);for(const data of [new Uint8Array([0xff,0xfe]),new TextEncoder().encode('{!')])await assert.rejects(readProject(new Blob([header,data])),/карту проекта/);
});

test('oversized, truncated and trailing payloads reject before any image decoder runs',async()=>{
  const file=await createProject(state());await assert.rejects(readProject(new Blob([new Uint8Array(PROJECT_MAX_BYTES+1)])),/слишком большой/);
  await assert.rejects(readProject(file.slice(0,file.size-1)),/обрезан/);await assert.rejects(readProject(new Blob([file,'extra'])),/лишние данные/);
});

test('metadata resource bounds, duplicate IDs, broken mappings and invalid selection reject',async()=>{
  const {meta,payload}=await metadata(await createProject(state()));
  const variations=[
    m=>{m.pages[1].id=m.pages[0].id;},m=>{m.tasks.push({...m.tasks[0]});},m=>{m.selected=id(999);},m=>{m.pages[0].taskIds=[id(999)];},
    m=>{m.pages[0].taskIds=[id(100),id(100)];},m=>{m.pages[0].rotation=45;},m=>{m.pages[0].size=10*1024*1024+1;},m=>{m.pages[0].width=24_000_001;},
    m=>{m.pages[0].name='bad.heic';},m=>{m.pages[0].hash='bad';},m=>{m.tasks[0].label='';},m=>{m.tasks[0].label='x'.repeat(161);},
    m=>{m.pages=Array.from({length:21},(_,i)=>({...m.pages[0],id:id(i+1)}));},m=>{m.tasks=Array.from({length:101},(_,i)=>({id:id(100+i),label:'Task'}));},
    m=>{m.pages=Array.from({length:6},(_,i)=>({...m.pages[0],id:id(i+1),size:9*1024*1024}));}
  ];
  for(const change of variations){const bad=structuredClone(meta);change(bad);await assert.rejects(readProject(packet(bad,payload)),/карта проекта/);}
});

test('changed image bytes, MIME, decoded dimensions or a late decoder failure cannot produce a restored draft',async()=>{
  const draft=state(),file=await createProject(draft),{meta,payload}=await metadata(file),changed=payload.slice();changed[changed.length-1]^=1;
  await assert.rejects(restoreProject(packet(meta,changed),{decodeImage:decode,rotatePreview:async()=>page(1).preview}),/целостности/);
  for(const property of ['width','type']){const wrong=structuredClone(meta);wrong.pages[0][property]=property==='width'?2:'image/jpeg';await assert.rejects(restoreProject(packet(wrong,payload),{decodeImage:async f=>({...await decode(f),blob:new Blob([png],{type:'image/png'})})}),/целостности/);}
  let calls=0;await assert.rejects(restoreProject(file,{decodeImage:async f=>{if(++calls===2)throw Error('Late synthetic decoder failure');return decode(f);}}),/Late synthetic/);assert.equal(calls,2);assert.deepEqual(draft.pages.map(p=>p.id),[id(1),id(2)]);
});

test('cancellation is checked between pages and does not mutate source; export catches corrupt originals',async()=>{
  const draft=state();let cancelled=false;
  await assert.rejects(createProject(draft,{progress:()=>{cancelled=true;},cancelled:()=>cancelled}),{name:'AbortError'});
  cancelled=false;const file=await createProject(draft);await assert.rejects(restoreProject(file,{decodeImage:decode,progress:()=>{cancelled=true;},cancelled:()=>cancelled}),{name:'AbortError'});
  await assert.rejects(readProject(file,{cancelled:()=>true}),{name:'AbortError'});
  draft.pages[0].hash='0'.repeat(64);await assert.rejects(createProject(draft),/целостности/);assert.equal(draft.pages.length,2);
});
