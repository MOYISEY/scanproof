import test from 'node:test';
import assert from 'node:assert/strict';
import {controller,deferred,turn} from './helpers/controller.mjs';
const failPdf=async app=>{app.element('#human-check').checked=true;await app.element('#export-button').handlers.get('click')();return app.element('#notice').textContent;};
const snapshot=app=>structuredClone(app.inspect().state);

test('PDF failure after a successful content save keeps persisted work and uses neutral copy',async()=>{
  const app=await controller();await app.importPages();await app.task('Saved synthetic task');const before=snapshot(app),stored=app.storage.saved,writes=app.storage.writes;
  const notice=await failPdf(app);assert.match(notice,/Текущая работа остаётся открытой/);assert.doesNotMatch(notice,/Текущая работа сохранена|Скачайте проект/);
  assert.deepEqual(snapshot(app),before);assert.equal(app.storage.saved,stored);assert.equal(app.storage.writes,writes);assert.equal(app.inspect().unsavedContent,false);assert.equal(app.inspect().busy,false);assert.equal(app.unload().defaultPrevented,false);
});

test('PDF failure with unavailable IDB explicitly offers project recovery and preserves dirty work',async()=>{
  const app=await controller({openFails:true});await app.importPages();await app.task('Memory-only synthetic task');const before=snapshot(app),notice=await failPdf(app);
  assert.match(notice,/Текущая работа остаётся открытой/);assert.match(notice,/изменения не подтверждены в хранилище/);assert.match(notice,/Скачайте проект перед закрытием/);assert.doesNotMatch(notice,/Текущая работа сохранена/);
  assert.deepEqual(snapshot(app),before);assert.equal(app.storage.saved,undefined);assert.equal(app.storage.writes,0);assert.equal(app.inspect().unsavedContent,true);assert.equal(app.inspect().busy,false);assert.equal(app.unload().defaultPrevented,true);
});

test('connected storage with a failed write or quarantined record must not imply saved work',async()=>{
  for(const options of [{writeFails:true},{saved:{version:2,pages:[],tasks:[],selected:null}}]){
    const app=await controller(options);await app.importPages();await app.task('Unconfirmed synthetic task');const before=snapshot(app),stored=app.storage.saved,writes=app.storage.writes,notice=await failPdf(app);
    assert.equal(app.inspect().dbReady,true);assert.match(notice,/Скачайте проект перед закрытием/);assert.doesNotMatch(notice,/Текущая работа сохранена/);assert.deepEqual(snapshot(app),before);assert.equal(app.storage.saved,stored);assert.equal(app.storage.writes,writes);assert.equal(app.unload().defaultPrevented,true);
  }
});

test('recovery hint follows actual latest save completion, not mere IDB availability',async()=>{
  const app=await controller();await app.importPages();const gate=deferred();app.storage.contentGate=()=>gate.promise;await app.task('Pending synthetic task',{wait:false});await turn();
  assert.match(await failPdf(app),/Скачайте проект перед закрытием/);assert.equal(app.inspect().unsavedContent,true);
  gate.resolve();await app.flush();assert.equal(app.storage.saved.tasks.length,1);assert.equal(app.inspect().unsavedContent,false);
  assert.doesNotMatch(await failPdf(app),/Скачайте проект|Текущая работа сохранена/);assert.equal(app.unload().defaultPrevented,false);
});
