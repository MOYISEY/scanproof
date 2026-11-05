import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {checkImageCancellation} from './import-cancel.mjs';
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');

async function rawDraft(page){return page.evaluate(async()=>{const s=await import('./src/storage.mjs'),d=await s.readDraft();return {tasks:d.tasks,pages:d.pages.map(p=>({id:p.id,name:p.name,rotation:p.rotation,hash:p.hash,taskIds:p.taskIds})),selected:(await s.readSelection())??d.selected,savedAt:d.savedAt};});}
async function ready(page){await page.waitFor('project preview or error',()=>!document.querySelector('#project-apply').hidden||!document.querySelector('#project-error').hidden);assert.equal(await page.evaluate(()=>document.querySelector('#project-error').hidden),true,await page.evaluate(()=>document.querySelector('#project-error').textContent));assert.equal(await page.evaluate(()=>{const r=document.querySelector('#project-dialog').getBoundingClientRect();return r.left>=0&&r.top>=0&&r.right<=innerWidth+1&&r.bottom<=innerHeight+1;}),true,'Project confirmation must fit the viewport');}
async function pick(page,path){await page.focus('#project-import');await page.files([path],'#project-file-input');}
async function apply(page){await ready(page);await page.focus('#project-apply');await page.key('Enter');await page.waitFor('replacement and autosave',()=>!document.querySelector('#project-dialog').open&&document.querySelector('#save-status').textContent==='Сохранён в этом браузере');}
async function clear(page){await page.focus('#clear-button');await page.key('Enter');await page.focus('#confirm-clear');await page.key('Enter');await page.waitFor('cleared work',()=>document.querySelector('#page-count').textContent==='0'&&document.querySelector('#coverage-count').textContent==='0 / 0');}

async function failPdfWithStateCheck({page,dir,snapshot,needsRecovery,onFailed}){
  if(!await page.evaluate(()=>document.querySelector('#human-check').checked))await page.click('#human-check');
  const before=await snapshot(),downloads=page.downloads.length;
  await page.evaluate(()=>{window.__pdfOriginalBitmap=window.createImageBitmap;window.createImageBitmap=()=>Promise.reject(Error('Injected PDF decode failure'));});
  try{
    await page.click('#export-button');await page.waitFor('handled PDF error and unlocked UI',()=>document.querySelector('#notice').textContent.includes('Injected PDF decode failure')&&!document.querySelector('#export-button').disabled);
    const notice=await page.evaluate(()=>document.querySelector('#notice').textContent);assert.match(notice,/Текущая работа остаётся открытой/);assert.doesNotMatch(notice,/Текущая работа сохранена/);
    if(needsRecovery)assert.match(notice,/изменения не подтверждены в хранилище.*Скачайте проект перед закрытием/);else assert.doesNotMatch(notice,/Скачайте проект/);
    assert.deepEqual(await snapshot(),before,'Failed PDF must not change current or persisted content');assert.equal(page.downloads.length,downloads,'Failure must not create a pretend PDF download');
    assert.equal(await page.evaluate(()=>{const e=new Event('beforeunload',{cancelable:true});window.dispatchEvent(e);return e.defaultPrevented;}),needsRecovery,'Existing unsaved guard must retain the real storage state');
    await page.screenshot(join(dir,'pdf-failure-storage.png'));if(onFailed)await onFailed();
  }finally{await page.evaluate(()=>{window.createImageBitmap=window.__pdfOriginalBitmap;delete window.__pdfOriginalBitmap;});}
}

export async function downloadProject(page,dir,name,expected){
  const count=page.downloads.length;await page.focus('#project-export');await page.key('Enter');
  const end=Date.now()+12000;let event;
  while(Date.now()<end){event=page.downloads[count];if(event&&page.completed.has(event.guid))break;await delay(40);}
  assert.ok(event&&page.completed.has(event.guid),'A real project download must complete');assert.match(event.guid,/^[a-z0-9-]{1,80}$/i);assert.match(event.suggestedFilename,/^ScanProof-project-\d{4}-\d{2}-\d{2}\.scanproof$/);
  const bytes=await readFile(join(dir,'downloads',event.guid)),length=bytes.readUInt32BE(12);assert.equal(bytes.subarray(0,12).toString(),'SCANPROOF/1\n');assert.ok(length>0&&length<=256*1024);
  const meta=JSON.parse(bytes.subarray(16,16+length));assert.equal(meta.format,'scanproof-project');assert.equal(meta.version,1);assert.deepEqual(meta.tasks,expected.tasks);assert.equal(meta.selected,expected.selected);
  assert.deepEqual(meta.pages.map(p=>({id:p.id,name:p.name,rotation:p.rotation,hash:p.hash,taskIds:p.taskIds})),expected.pages);
  let offset=16+length;for(const p of meta.pages){assert.equal(sha(bytes.subarray(offset,offset+p.size)),p.hash,'Project must retain exact original image bytes');offset+=p.size;}assert.equal(offset,bytes.length,'No missing or extra image data');
  const path=join(dir,name);await writeFile(path,bytes);return {path,bytes,sha256:sha(bytes),meta};
}

export async function projectScenario({page,dir,check,exportPdf,saved}){
  let backup,original,pdf,current;
  await check('project download retains originals/UUIDs and leaves PDF, review and draft untouched',async()=>{
    pdf=await exportPdf('project-before.pdf');original=await rawDraft(page);backup=await downloadProject(page,dir,'roundtrip.scanproof',original);
    assert.deepEqual(await rawDraft(page),original);assert.equal(await page.evaluate(()=>document.querySelector('#human-check').checked),true);assert.equal(await page.evaluate(()=>document.querySelector('#download-result a').href),pdf.href);
    assert.equal(await page.evaluate(()=>document.querySelector('#project-dialog').open),false);
    await page.screenshot(join(dir,'project-exported.png'));
    return {bytes:backup.bytes.length,sha256:backup.sha256};
  });
  await check('project preview, Escape and Cancel never replace current work',async()=>{
    await page.fill('#task-input','Current-only synthetic task');await page.click('#task-form button');await saved();
    const first=original.pages[0].id;await page.focus(`[data-action="select"][data-id="${first}"]`);await page.key('Enter');await saved();current=await rawDraft(page);await page.fill('#task-input','Unsubmitted synthetic task text');
    for(const cancel of ['Escape','button']){await pick(page,backup.path);await ready(page);assert.deepEqual(await rawDraft(page),current,'Preview must not persist or replace the current draft');assert.match(await page.evaluate(()=>document.querySelector('#project-replace-note').textContent),/будут заменены/);if(cancel==='Escape'){await page.screenshot(join(dir,'project-preview.png'));const shot=await page.command('Page.captureScreenshot',{format:'png'});await writeFile(join(dir,'project-preview-viewport.png'),Buffer.from(shot.data,'base64'));}
      if(cancel==='Escape')await page.key('Escape');else{await page.focus('#project-cancel');await page.key('Enter');}
      assert.equal(await page.evaluate(()=>document.querySelector('#project-dialog').open),false);assert.deepEqual(await rawDraft(page),current);assert.equal(await page.evaluate(()=>document.activeElement.id),'project-import');assert.equal(await page.evaluate(()=>document.querySelector('#task-input').value),'Unsubmitted synthetic task text');
    }
  });
  await check('Cancel during actual project decoding cannot replace the draft',async()=>{
    await pick(page,backup.path);assert.equal(await page.evaluate(()=>document.querySelector('#project-apply').hidden),true,'This check must cancel during preparation, not after preview');await page.focus('#project-cancel');await page.key('Enter');await page.waitFor('cancelled project operation closes',()=>!document.querySelector('#project-dialog').open);assert.deepEqual(await rawDraft(page),current);assert.equal(await page.evaluate(()=>document.querySelector('#project-file-input').value),'');
  });
  await check('bad signature, truncation and corrupt last image reject atomically; same-file retry works',async()=>{
    const unknown=Buffer.from(backup.bytes);unknown[10]='2'.charCodeAt(0);const corrupt=Buffer.from(backup.bytes);corrupt[corrupt.length-1]^=1;
    for(const [name,bytes]of [['version.scanproof',unknown],['truncated.scanproof',backup.bytes.subarray(0,backup.bytes.length-1)],['corrupt.scanproof',corrupt]]){
      const path=join(dir,name);await writeFile(path,bytes);
      for(let i=0;i<2;i++){await pick(page,path);await page.waitFor('visible project error',()=>!document.querySelector('#project-error').hidden);assert.equal(await page.evaluate(()=>document.querySelector('#project-apply').hidden),true);assert.equal(await page.evaluate(()=>document.querySelector('#project-file-input').value),'');assert.deepEqual(await rawDraft(page),current);await page.key('Escape');}
    }
  });
  await check('project filenames and labels are rendered as literal text, never markup',async()=>{
    const oldLength=backup.bytes.readUInt32BE(12),meta=JSON.parse(backup.bytes.subarray(16,16+oldLength));meta.pages[0].name='<img src=x onerror=window.__projectXss=1>.webp';meta.tasks[0].label='<img src=x onerror=window.__projectXss=1>';const json=Buffer.from(JSON.stringify(meta)),length=Buffer.alloc(4);length.writeUInt32BE(json.length);const bytes=Buffer.concat([Buffer.from('SCANPROOF/1\n'),length,json,backup.bytes.subarray(16+oldLength)]),path=join(dir,'literal-text.scanproof');await writeFile(path,bytes);
    await pick(page,path);await ready(page);assert.equal(await page.evaluate(()=>document.querySelectorAll('#project-page-names img').length),0);assert.equal(await page.evaluate(()=>!!window.__projectXss),false);assert.match(await page.evaluate(()=>document.querySelector('#project-page-names').textContent),/<img src=x/);await apply(page);assert.equal(await page.evaluate(()=>document.querySelectorAll('#task-list img').length),0);assert.equal(await page.evaluate(()=>document.querySelector('#task-input').value),'');assert.equal(await page.evaluate(()=>!!window.__projectXss),false);assert.equal(await page.evaluate(()=>document.querySelector('#task-list .task-card strong').textContent),meta.tasks[0].label);assert.equal(await page.evaluate(()=>document.querySelector('#page-list .page-card-info small').textContent),meta.pages[0].name);
  });
  await check('explicit project replacement/reload restores metadata and recreates the identical PDF',async()=>{
    await pick(page,backup.path);await apply(page);const restored=await rawDraft(page);
    assert.deepEqual(restored.pages,original.pages);assert.deepEqual(restored.tasks,original.tasks);assert.equal(restored.selected,original.selected);assert.equal(await page.evaluate(()=>document.querySelector('#human-check').checked),false);assert.equal(await page.evaluate(()=>document.querySelector('#download-result').hidden),true);
    await page.reload();const reloaded=await rawDraft(page);assert.deepEqual(reloaded,restored);assert.equal(await page.evaluate(()=>document.querySelector('#page-list .page-select[aria-pressed="true"]').dataset.id),original.selected);
    const next=await exportPdf('project-restored.pdf');assert.deepEqual(next.bytes,pdf.bytes,'Project restore must not change PDF image order/orientation/bytes');
  });
  await check('PDF failure with a saved draft uses neutral copy; actual PDF retry preserves saved data',async()=>{
    const stored=await rawDraft(page);await failPdfWithStateCheck({page,dir,snapshot:()=>rawDraft(page),needsRecovery:false});const retry=await exportPdf('pdf-after-failure.pdf');assert.deepEqual(retry.bytes,pdf.bytes);assert.deepEqual(await rawDraft(page),stored);
  });
  await check('tasks-only project survives actual file export, replacement and reload',async()=>{
    await clear(page);await page.fill('#task-input','Tasks-only synthetic checklist');await page.click('#task-form button');await saved();const only=await rawDraft(page),file=await downloadProject(page,dir,'tasks-only.scanproof',only);assert.equal(file.meta.pages.length,0);
    await clear(page);await page.fill('#task-input','Temporary other checklist');await page.click('#task-form button');await saved();await pick(page,file.path);await apply(page);await page.reload();const restored=await rawDraft(page);assert.deepEqual(restored.tasks,only.tasks);assert.deepEqual(restored.pages,[]);assert.equal(restored.selected,null);assert.equal(await page.evaluate(()=>document.querySelector('#export-button').disabled),true);assert.equal(await page.evaluate(()=>document.querySelector('#project-export').disabled),false);
  });
}

export async function memoryProjectScenario({page,dir,check,fullProjectPath,imagePath,exportPdf,originalPdfBytes}){
  const guard=()=>page.evaluate(()=>{const e=new Event('beforeunload',{cancelable:true});window.dispatchEvent(e);return e.defaultPrevented;});let file,expected;
  await check('memory-only tasks can download a real project without clearing dirty guard',async()=>{
    await page.fill('#task-input','Memory-only synthetic checklist');await page.click('#task-form button');assert.equal(await guard(),true);
    expected=await page.evaluate(()=>({pages:[],selected:null,tasks:[...document.querySelectorAll('.task-card')].map(e=>({id:e.dataset.taskId,label:e.querySelector('strong').textContent}))}));
    file=await downloadProject(page,dir,'memory-only.scanproof',expected);assert.equal(await guard(),true,'Download handoff is not a durable browser save');assert.match(await page.evaluate(()=>document.querySelector('#save-status').textContent),/Недоступен/);assert.equal(await page.evaluate(()=>document.querySelector('#coverage-count').textContent),'0 / 1');
  });
  await check('portable tasks restore without IDB; confirmation warns, and unsaved guard stays active',async()=>{
    await clear(page);assert.equal(await guard(),false);await pick(page,file.path);await ready(page);assert.match(await page.evaluate(()=>document.querySelector('#project-replace-note').textContent),/Хранилище недоступно/);assert.equal(await guard(),false,'Preview is not a committed edit');await page.focus('#project-apply');await page.key('Enter');await page.waitFor('memory-only project applied',()=>!document.querySelector('#project-dialog').open&&document.querySelector('#coverage-count').textContent==='0 / 1');
    assert.equal(await guard(),true);assert.equal(await page.evaluate(()=>document.querySelector('.task-card').dataset.taskId),expected.tasks[0].id);assert.equal(await page.evaluate(()=>document.querySelector('#export-button').disabled),true);assert.deepEqual(page.errors,[]);assert.deepEqual(page.requests.filter(r=>r.method!=='GET'),[]);
  });
  await check('PDF failure without IDB offers a working project backup, preserves memory, and retries PDF',async()=>{
    await pick(page,fullProjectPath);await ready(page);await page.focus('#project-apply');await page.key('Enter');await page.waitFor('full project applied in memory',()=>!document.querySelector('#project-dialog').open&&document.querySelector('#page-count').textContent==='3');
    const bytes=await readFile(fullProjectPath),meta=JSON.parse(bytes.subarray(16,16+bytes.readUInt32BE(12))),expected={tasks:meta.tasks,selected:meta.selected,pages:meta.pages.map(({id,name,rotation,hash,taskIds})=>({id,name,rotation,hash,taskIds}))};
    const snapshot=()=>page.evaluate(()=>({pages:[...document.querySelectorAll('#page-list .page-card')].map(e=>e.dataset.id),tasks:[...document.querySelectorAll('.task-card')].map(e=>({id:e.dataset.taskId,label:e.querySelector('strong').textContent})),selected:document.querySelector('.page-select[aria-pressed="true"]').dataset.id,coverage:document.querySelector('#coverage-count').textContent,saveStatus:document.querySelector('#save-status').textContent}));
    await failPdfWithStateCheck({page,dir,snapshot,needsRecovery:true,onFailed:async()=>{await downloadProject(page,dir,'pdf-error-recovery.scanproof',expected);assert.equal(await guard(),true);}});
    const before=await snapshot(),retry=await exportPdf('memory-pdf-after-failure.pdf');assert.deepEqual(retry.bytes,originalPdfBytes);assert.deepEqual(await snapshot(),before);assert.equal(await guard(),true);assert.deepEqual(page.errors,[]);
  });
  await check('memory-only image cancellation retains dirty work and recovery advice; same-file retry succeeds',()=>checkImageCancellation({page,dir,imagePath,needsRecovery:true,snapshot:()=>page.evaluate(()=>({pages:[...document.querySelectorAll('#page-list .page-card')].map(e=>e.dataset.id),tasks:[...document.querySelectorAll('.task-card')].map(e=>({id:e.dataset.taskId,label:e.querySelector('strong').textContent})),selected:document.querySelector('.page-select[aria-pressed="true"]').dataset.id,coverage:document.querySelector('#coverage-count').textContent}))}));
}
