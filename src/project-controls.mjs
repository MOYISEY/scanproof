import {createProject,restoreProject} from './project.mjs';

// Owns only the portable-file workflow. The app owns draft state and persistence.
export function mountProjectControls({getState,isBlocked,setBusy,replaceState,notify,storageNote=()=>'',createFile=createProject,loadFile=restoreProject}){
  const $=s=>document.querySelector(s),dialog=$('#project-dialog'),input=$('#project-file-input');
  let operation=null,staged=null,download=null,downloadKey=null,returnFocus=null;
  const stateKey=state=>`${state.revision}:${state.selected}`;
  const reset=()=>{staged=null;$('#project-preview').hidden=true;$('#project-apply').hidden=true;$('#project-error').hidden=true;$('#project-pick-again').hidden=true;$('#project-page-names').replaceChildren();};
  const close=()=>{dialog.close();returnFocus?.focus({preventScroll:true});};
  const cancel=()=>{
    if(operation){operation.cancelled=true;$('#project-message').textContent='Отменяем операцию…';return;}
    reset();close();
  };
  function sync(){
    const state=getState(),blocked=isBlocked();
    $('#project-export').disabled=blocked||!state.pages.length&&!state.tasks.length;
    $('#project-import').disabled=blocked;
    if(download&&stateKey(state)!==downloadKey){URL.revokeObjectURL(download);download=null;$('#project-download').hidden=true;}
  }
  function begin(title,fallback){
    if(isBlocked())return null;
    reset();returnFocus=document.activeElement;if(!returnFocus||dialog.contains(returnFocus)||returnFocus===document.body||returnFocus===input)returnFocus=$(fallback);$('#project-title').textContent=title;$('#project-message').textContent='Подготовка…';
    if(!dialog.open)dialog.showModal();operation={cancelled:false};setBusy(true);return operation;
  }
  function end(token){if(operation===token){operation=null;setBusy(false);sync();}}
  const options=token=>({cancelled:()=>token.cancelled,progress:(page,total)=>{$('#project-message').textContent=`Проверяем оригиналы: ${page} из ${total}…`;}});
  async function exportFile(){
    const token=begin('Скачать проект','#project-export');if(!token)return;
    try{
      const state=getState(),file=await createFile(state,options(token));
      if(token.cancelled)throw new DOMException('Операция отменена.','AbortError');
      if(download)URL.revokeObjectURL(download);
      download=URL.createObjectURL(file);downloadKey=stateKey(state);
      const link=$('#project-download');link.href=download;link.download=`ScanProof-project-${new Date().toISOString().slice(0,10)}.scanproof`;link.hidden=false;
      link.click();end(token);close();notify('Файл проекта подготовлен. Проверьте скачанный файл; он содержит исходные фотографии и задания.');
    }catch(error){end(token);if(token.cancelled||error.name==='AbortError'){close();notify('Подготовка проекта отменена. Работа не изменена.');}else{$('#project-error').textContent=error.message;$('#project-error').hidden=false;$('#project-message').textContent='Не удалось подготовить файл проекта.';}}
  }
  async function openFile(file){
    const token=begin('Открыть проект','#project-import');if(!token)return;
    try{
      const next=await loadFile(file,options(token));if(token.cancelled)throw new DOMException('Операция отменена.','AbortError');staged=next;
      $('#project-message').textContent=`${file.name||'Проект ScanProof'} — проверено: страниц — ${next.pages.length}, заданий — ${next.tasks.length}.`;
      const current=getState();$('#project-replace-note').textContent=`После подтверждения текущие страницы (${current.pages.length}) и задания (${current.tasks.length}) будут заменены. ${storageNote()}`;
      $('#project-page-names').replaceChildren(...next.pages.map(p=>{const item=document.createElement('li');item.textContent=`${p.name} · поворот ${p.rotation}°`;return item;}));
      $('#project-preview').hidden=false;$('#project-apply').hidden=false;$('#project-pick-again').hidden=false;end(token);$('#project-cancel').focus();
    }catch(error){end(token);if(token.cancelled||error.name==='AbortError'){close();notify('Открытие проекта отменено. Работа не изменена.');}else{$('#project-error').textContent=error.message;$('#project-error').hidden=false;$('#project-message').textContent='Проект не открыт. Текущая работа не изменена.';$('#project-pick-again').hidden=false;}}
  }
  $('#project-export').addEventListener('click',exportFile);
  $('#project-import').addEventListener('click',()=>{if(!isBlocked())input.click();});
  $('#project-pick-again').addEventListener('click',()=>{if(!isBlocked())input.click();});
  input.addEventListener('change',()=>{const file=input.files[0];input.value='';if(file)return openFile(file);});
  input.addEventListener('cancel',()=>notify('Выбор проекта закрыт. Работа не изменена.'));
  $('#project-cancel').addEventListener('click',cancel);$('#project-close').addEventListener('click',cancel);
  dialog.addEventListener('cancel',event=>{event.preventDefault();cancel();});
  dialog.addEventListener('close',()=>{if(dialog.open)return;if(operation)operation.cancelled=true;staged=null;});
  $('#project-apply').addEventListener('click',()=>{
    if(!staged||operation||isBlocked())return;
    const next=staged;staged=null;replaceState(next);close();notify('Проект открыт. Проверьте порядок и полноту; перед PDF подтвердите проверку заново.');
  });
  sync();return {sync};
}
