import test from 'node:test';
import assert from 'node:assert/strict';
import {mountProjectControls} from '../src/project-controls.mjs';
const deferred=()=>{let resolve,reject;const promise=new Promise((r,j)=>{resolve=r;reject=j;});return {promise,resolve,reject};};
function setup({loadFile=async()=>({pages:[],tasks:[{id:'new',label:'New project'}],selected:null}),createFile=async()=>new Blob(['fixture']),blocked=false}={}){
  const elements=new Map(),notices=[];let busy=false,replacements=0,state={pages:[],tasks:[{id:'old',label:'Current work'}],selected:null,revision:1};
  const element=selector=>{if(!elements.has(selector))elements.set(selector,{selector,hidden:false,disabled:false,open:false,files:[],value:'',clicks:0,handlers:new Map(),children:[],addEventListener(type,fn){this.handlers.set(type,fn);},replaceChildren(...items){this.children=items;},contains(e){return e.selector==='#project-cancel'||e.selector==='#project-pick-again';},showModal(){this.open=true;},close(){this.open=false;this.handlers.get('close')?.();},focus(){document.activeElement=this;},click(){this.clicks++;return this.handlers.get('click')?.();}});return elements.get(selector);};
  globalThis.document={body:{},activeElement:null,querySelector:element,createElement:()=>({textContent:''})};document.activeElement=document.body;
  const controls=mountProjectControls({getState:()=>state,isBlocked:()=>blocked||busy,setBusy:value=>{busy=value;},replaceState:next=>{state={...next,revision:state.revision+1};replacements++;},notify:text=>notices.push(text),createFile,loadFile});
  return {element,controls,notices,state:()=>state,busy:()=>busy,replacements:()=>replacements,
    choose(file=new File(['synthetic'],'test.scanproof')){const input=element('#project-file-input');input.files=[file];input.value='chosen fixture';return input.handlers.get('change')();},
    click:selector=>element(selector).click()};
}

test('project UI stages without mutation and requires explicit confirmation exactly once',async()=>{
  const ui=setup(),before=ui.state();await ui.choose();assert.equal(ui.replacements(),0);assert.equal(ui.state(),before);assert.equal(ui.element('#project-preview').hidden,false);
  await ui.click('#project-cancel');assert.equal(ui.state(),before);assert.equal(ui.element('#project-dialog').open,false);
  await ui.choose();await ui.click('#project-apply');assert.equal(ui.replacements(),1);assert.equal(ui.state().tasks[0].label,'New project');await ui.click('#project-apply');assert.equal(ui.replacements(),1,'Staged input must be consumed, not applied twice');
});

test('late restore completion after Cancel cannot stage or replace; next attempt remains usable',async()=>{
  const gate=deferred(),next={pages:[],tasks:[{id:'new',label:'New'}],selected:null};let loads=0;
  const ui=setup({loadFile:()=>++loads===1?gate.promise:Promise.resolve(next)}),before=ui.state(),pending=ui.choose();assert.equal(ui.busy(),true);ui.click('#project-cancel');assert.equal(ui.busy(),true,'Wait for the owned operation to finish before unlocking');
  gate.resolve(next);await pending;assert.equal(ui.busy(),false);assert.equal(ui.state(),before);assert.equal(ui.replacements(),0);assert.equal(ui.element('#project-dialog').open,false);
  await ui.choose();await ui.click('#project-apply');assert.equal(ui.replacements(),1);
  const failure=deferred(),late=setup({loadFile:()=>failure.promise}),reading=late.choose();late.click('#project-cancel');failure.reject(Error('Decoder failure after cancel'));await reading;assert.equal(late.element('#project-dialog').open,false);assert.equal(late.replacements(),0);assert.match(late.notices.at(-1),/отменено/);
});

test('project errors are visible, clear the picker, preserve work and permit same-file retry',async()=>{
  let attempts=0;const ui=setup({loadFile:async()=>{if(++attempts<=2)throw Error('Synthetic invalid file');return {pages:[],tasks:[],selected:null};}}),before=ui.state();
  for(let i=0;i<2;i++){await ui.choose();assert.equal(ui.element('#project-file-input').value,'');assert.equal(ui.element('#project-error').hidden,false);assert.match(ui.element('#project-error').textContent,/Synthetic invalid/);assert.equal(ui.state(),before);assert.equal(ui.replacements(),0);ui.click('#project-cancel');}
  await ui.choose();assert.equal(ui.element('#project-error').hidden,true);ui.click('#project-apply');assert.equal(ui.replacements(),1);
});

test('blocked editor cannot read or replace a project or export a new file',async()=>{
  let io=0;const ui=setup({blocked:true,loadFile:async()=>{io++;},createFile:async()=>{io++;}});assert.equal(ui.element('#project-import').disabled,true);assert.equal(ui.element('#project-export').disabled,true);
  await ui.choose();await ui.click('#project-export');await ui.click('#project-apply');assert.equal(io,0);assert.equal(ui.replacements(),0);assert.equal(ui.element('#project-dialog').open,false);
});

test('project export never replaces content; cancelled late export does not hand off a download',async()=>{
  const ui=setup(),before=ui.state();await ui.click('#project-export');assert.equal(ui.replacements(),0);assert.equal(ui.state(),before);assert.equal(ui.element('#project-download').clicks,1);assert.match(ui.notices.at(-1),/подготовлен/);
  before.revision++;ui.controls.sync();assert.equal(ui.element('#project-download').hidden,true,'Changed content invalidates the old prepared file');
  const gate=deferred(),cancelled=setup({createFile:()=>gate.promise}),pending=cancelled.click('#project-export');cancelled.click('#project-cancel');gate.resolve(new Blob(['late fixture']));await pending;assert.equal(cancelled.element('#project-download').clicks,0);assert.equal(cancelled.replacements(),0);assert.equal(cancelled.busy(),false);
});
