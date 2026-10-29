import {LIMITS,validateDraft} from './core.mjs';
import {importImage,drawPage,canvasBlob,tick} from './images.mjs';

// Version 1: 12-byte signature, uint32 BE metadata length, UTF-8 JSON, originals.
// Blob parts/slices keep image bytes out of JSON and bound reads to one image.
export const PROJECT_MAGIC='SCANPROOF/1\n';
export const PROJECT_HEADER_BYTES=16;
export const PROJECT_METADATA_BYTES=256*1024;
export const PROJECT_MAX_BYTES=PROJECT_HEADER_BYTES+PROJECT_METADATA_BYTES+LIMITS.totalBytes;
const encoder=new TextEncoder(),uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const plain=v=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&Object.getPrototypeOf(v)===Object.prototype;
const hash=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
const stop=options=>{if(options.cancelled?.())throw new DOMException('Операция отменена.','AbortError');};
const fail=message=>{throw Error(message||'Повреждённая карта проекта: проверьте файл ScanProof.');};

function metadataState(meta){
  if(!plain(meta)||meta.format!=='scanproof-project'||meta.version!==1)fail('Формат или версия проекта не поддерживается.');
  if(!Array.isArray(meta.tasks)||meta.tasks.length>LIMITS.tasks||!Array.isArray(meta.pages)||meta.pages.length>LIMITS.pages)fail();
  const tasks=[],taskIds=new Set(),pageIds=new Set();
  for(const t of meta.tasks){
    if(!plain(t)||typeof t.id!=='string'||!uuid.test(t.id)||taskIds.has(t.id)||typeof t.label!=='string'||!t.label.trim()||t.label.length>160)fail();
    taskIds.add(t.id);tasks.push({id:t.id,label:t.label});
  }
  let bytes=0;
  const pages=meta.pages.map(p=>{
    if(!plain(p)||typeof p.id!=='string'||!uuid.test(p.id)||pageIds.has(p.id)||typeof p.name!=='string'||!p.name.length||p.name.length>255||!/\.(jpe?g|png|webp)$/i.test(p.name))fail();
    if(!Number.isSafeInteger(p.size)||p.size<=0||p.size>LIMITS.fileBytes||!['image/jpeg','image/png','image/webp'].includes(p.type))fail();
    if(!Number.isSafeInteger(p.width)||!Number.isSafeInteger(p.height)||p.width<=0||p.height<=0||p.width*p.height>LIMITS.pixels)fail();
    if(![0,90,180,270].includes(p.rotation)||typeof p.hash!=='string'||!/^[a-f0-9]{64}$/.test(p.hash)||!Array.isArray(p.taskIds)||new Set(p.taskIds).size!==p.taskIds.length||p.taskIds.some(id=>!taskIds.has(id)))fail();
    pageIds.add(p.id);bytes+=p.size;
    return {id:p.id,name:p.name,size:p.size,type:p.type,width:p.width,height:p.height,rotation:p.rotation,hash:p.hash,taskIds:[...p.taskIds]};
  });
  if(bytes>LIMITS.totalBytes||(meta.selected!==null&&!pageIds.has(meta.selected)))fail();
  return {tasks,pages,selected:meta.selected,bytes};
}

export async function createProject(state,options={}){
  stop(options);
  const draft=validateDraft({version:1,pages:state.pages,tasks:state.tasks,selected:state.selected});
  const meta={format:'scanproof-project',version:1,createdAt:new Date().toISOString(),selected:draft.selected,tasks:draft.tasks,
    pages:draft.pages.map(p=>({id:p.id,name:p.name,size:p.size,type:p.blob.type,width:p.width,height:p.height,rotation:p.rotation,hash:p.hash,taskIds:p.taskIds}))};
  metadataState(meta);
  const json=encoder.encode(JSON.stringify(meta));
  if(json.length>PROJECT_METADATA_BYTES)fail('Карта проекта слишком большая. Уменьшите названия или количество привязок.');
  for(let i=0;i<draft.pages.length;i++){
    await tick();stop(options);options.progress?.(i+1,draft.pages.length);
    if(await hash(await draft.pages[i].blob.arrayBuffer())!==draft.pages[i].hash)fail(`Оригинал «${draft.pages[i].name}» не прошёл проверку целостности.`);
  }
  stop(options);
  const length=new Uint8Array(4);new DataView(length.buffer).setUint32(0,json.length);
  return new Blob([encoder.encode(PROJECT_MAGIC),length,json,...draft.pages.map(p=>p.blob)],{type:'application/octet-stream'});
}

export async function readProject(file,options={}){
  stop(options);
  if(!(file instanceof Blob)||file.size<PROJECT_HEADER_BYTES)fail('Это не файл проекта ScanProof (.scanproof).');
  if(file.size>PROJECT_MAX_BYTES)fail('Файл проекта слишком большой: максимум 51 МБ, включая до 50 МБ фотографий.');
  const header=new Uint8Array(await file.slice(0,PROJECT_HEADER_BYTES).arrayBuffer());stop(options);
  if(new TextDecoder().decode(header.subarray(0,12))!==PROJECT_MAGIC)fail('Формат или версия проекта не поддерживается. Нужен файл .scanproof.');
  const size=new DataView(header.buffer,header.byteOffset,header.byteLength).getUint32(12);
  if(!size||size>PROJECT_METADATA_BYTES||PROJECT_HEADER_BYTES+size>file.size)fail('Повреждён заголовок проекта.');
  let meta;
  try{meta=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(await file.slice(PROJECT_HEADER_BYTES,PROJECT_HEADER_BYTES+size).arrayBuffer()));}
  catch{fail('Не удалось прочитать карту проекта. Файл повреждён.');}
  stop(options);const data=metadataState(meta);let offset=PROJECT_HEADER_BYTES+size;
  if(offset+data.bytes!==file.size)fail('Файл проекта обрезан или содержит лишние данные.');
  const pages=data.pages.map(p=>{const blob=file.slice(offset,offset+p.size,p.type);offset+=p.size;return {...p,blob};});
  return {tasks:data.tasks,pages,selected:data.selected};
}

export async function restoreProject(file,options={}){
  const source=await readProject(file,options),pages=[];
  const decode=options.decodeImage||importImage,rotatePreview=options.rotatePreview|| (async p=>canvasBlob(await drawPage(p,1100)));
  for(let i=0;i<source.pages.length;i++){
    await tick();stop(options);options.progress?.(i+1,source.pages.length);
    const original=source.pages[i],fresh=await decode(new File([original.blob],original.name,{type:original.type}));stop(options);
    if(fresh.hash!==original.hash||fresh.width!==original.width||fresh.height!==original.height||fresh.blob.type!==original.type)fail(`Страница «${original.name}» не прошла проверку целостности или размера.`);
    const page={...fresh,id:original.id,rotation:original.rotation,taskIds:[...original.taskIds]};
    if(page.rotation)page.preview=await rotatePreview(page);stop(options);pages.push(page);
  }
  stop(options);
  return validateDraft({version:1,pages,tasks:source.tasks,selected:source.selected});
}
