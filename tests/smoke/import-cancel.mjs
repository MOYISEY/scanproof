import assert from 'node:assert/strict';
import {join} from 'node:path';

// Pause only the first native decode, so the actual Cancel button can be used
// deterministically. No app state or storage is injected by this helper.
export async function checkImageCancellation({page,dir,imagePath,snapshot,needsRecovery,saved}){
  const view=()=>page.evaluate(()=>({
    input:document.querySelector('#task-input').value,
    human:document.querySelector('#human-check').checked,
    pdfHidden:document.querySelector('#download-result').hidden,
    pdfHref:document.querySelector('#download-result a')?.href??null,
    saveStatus:document.querySelector('#save-status').textContent,
    selected:document.querySelector('.page-select[aria-pressed="true"]')?.dataset.id,
    pageIds:[...document.querySelectorAll('#page-list .page-card')].map(e=>e.dataset.id)
  }));
  const guard=()=>page.evaluate(()=>{
    const event=new Event('beforeunload',{cancelable:true});
    window.dispatchEvent(event);return event.defaultPrevented;
  });
  const idle=()=>page.waitFor('cancelled image import to unlock',()=>
    document.querySelector('#import-progress').hidden&&!document.querySelector('#import-button').disabled);
  const originalInput=await page.evaluate(()=>document.querySelector('#task-input').value);
  await page.fill('#task-input','Unsubmitted synthetic checklist buffer');
  const before=await snapshot(),beforeView=await view(),downloads=page.downloads.length;
  const persisted=needsRecovery?null:await page.evaluate(async()=>{
    const storage=await import('./src/storage.mjs');return (await storage.readDraft()).savedAt;
  });
  await page.evaluate(()=>{
    window.__importCancelFixture={native:window.createImageBitmap,calls:0,release:null};
    window.createImageBitmap=async(...args)=>{
      const fixture=window.__importCancelFixture;
      if(++fixture.calls===1)await new Promise(resolve=>fixture.release=resolve);
      return Reflect.apply(fixture.native,window,args);
    };
  });
  try{
    // A second full cancellation exercises the input reset, not just one attempt.
    for(let attempt=0;attempt<2;attempt++){
      await page.evaluate(()=>{window.__importCancelFixture.calls=0;window.__importCancelFixture.release=null;});
      await page.files([imagePath]);
      await page.waitFor('first real image decode to be pending',()=>!!window.__importCancelFixture.release);
      await page.focus('#cancel-import');await page.key('Enter');
      await page.evaluate(()=>window.__importCancelFixture.release());
      await idle();
      const notice=await page.evaluate(()=>document.querySelector('#notice').textContent);
      assert.match(notice,/Импорт отменён.*Текущая работа не изменена/);
      assert.doesNotMatch(notice,/Текущая работа сохранена/);
      if(needsRecovery)assert.match(notice,/Скачайте проект перед закрытием/);
      else assert.doesNotMatch(notice,/Скачайте проект/);
      assert.deepEqual(await snapshot(),before,'Cancel must preserve page/task UUIDs, order, links and selection');
      assert.deepEqual(await view(),beforeView,'Cancel must retain form buffer, PDF, confirmation and storage status');
      assert.equal(await guard(),needsRecovery,'Cancel must not clear or add a dirty guard');
      assert.equal(page.downloads.length,downloads,'Cancel must not generate a download');
      assert.equal(await page.evaluate(()=>document.querySelector('#file-input').value),'','Cancel must reset the file input for retry');
    }
    if(!needsRecovery)assert.equal(await page.evaluate(async()=>{
      const storage=await import('./src/storage.mjs');return (await storage.readDraft()).savedAt;
    }),persisted,'Cancelling a decode must not write a new draft');
    await page.screenshot(join(dir,'image-import-cancelled.png'));
  }finally{
    await page.evaluate(()=>{
      const fixture=window.__importCancelFixture;
      if(fixture){fixture.release?.();window.createImageBitmap=fixture.native;delete window.__importCancelFixture;}
    });
  }

  // Repeated picker-close notifications are distinct from active-import Cancel.
  // This dispatch does not claim coverage of the native OS picker.
  for(let attempt=0;attempt<2;attempt++){
    await page.evaluate(()=>document.querySelector('#file-input').dispatchEvent(new Event('cancel')));
    assert.match(await page.evaluate(()=>document.querySelector('#notice').textContent),/Выбор файлов закрыт/);
    assert.deepEqual(await snapshot(),before);assert.deepEqual(await view(),beforeView);
  }
  await page.files([imagePath]);await idle();if(saved)await saved();
  const addedId=await page.evaluate(()=>document.querySelector('.page-select[aria-pressed="true"]').dataset.id);
  assert(!beforeView.pageIds.includes(addedId),'The same-file retry must really create a new page');
  assert.equal(await page.evaluate(()=>document.querySelector('#page-count').textContent),String(beforeView.pageIds.length+1));
  await page.click(`#page-list [data-action="delete"][data-id="${addedId}"]`);if(saved)await saved();
  await page.click(`#page-list [data-action="select"][data-id="${beforeView.selected}"]`);if(saved)await saved();
  await page.fill('#task-input',originalInput);
  if(saved)await page.reload(); // content is durable; memory-only work must not be reloaded.
  assert.deepEqual(await snapshot(),before,'Retry/delete and reload must retain the original UUID map');
  assert.equal(await guard(),needsRecovery);
  return {activeCancellations:2,pickerCancelEvents:2,sameFileRetry:true,reload:!!saved};
}
