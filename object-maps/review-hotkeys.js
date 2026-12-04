(function(){
 'use strict';
 const typing=target=>Boolean(target?.closest?.('input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="textbox"]'));
 function attach({active,busy,viewer,accept,reject,rotate,skip,zoom,onError=console.error,hint}){
  if(hint){
   hint.classList.add('review-hotkeys');
   hint.innerHTML='<span><kbd>A</kbd> На доработку</span><span><kbd>D</kbd> Принять</span><span><kbd>Левый Ctrl</kbd> Повернуть</span><span><kbd>Пробел</kbd> Пропустить</span><span><kbd>F</kbd> Увеличить / закрыть фото</span><small>Работает и в русской раскладке. Для возврата нужна причина. При вводе текста клавиши отключены. Пропуск сохраняет фото без решения; поворот меняет только просмотр.</small>';
  }
  let control=false;
  const reset=()=>{control=false;};
  function invoke(action){try{Promise.resolve(action?.()).catch(onError);}catch(error){onError(error);}}
  function allowed(action){
   if(!active()||busy())return false;
   const modal=document.querySelector('dialog[open]');
   return !modal||(modal===viewer?.()&&['rotate','zoom'].includes(action));
  }
  function down(event){
   if(event.code==='ControlLeft'){
    control=!event.defaultPrevented&&!event.isComposing&&!event.repeat&&!event.altKey&&!event.metaKey&&!event.shiftKey&&!typing(event.target)&&allowed('rotate');return;
   }
   control=false; // Ctrl+C и другие сочетания не должны поворачивать снимок.
   if(event.defaultPrevented||event.isComposing||typing(event.target)||event.ctrlKey||event.metaKey||event.altKey||event.shiftKey)return;
   const action={KeyA:'reject',KeyD:'accept',KeyF:'zoom',Space:'skip'}[event.code];
   if(!action||!allowed(action))return;
   // Пробел на кнопке/ссылке сохраняет её обычное поведение.
   if(action==='skip'&&event.target.closest?.('button,a,summary,[role="button"]'))return;
   event.preventDefault();
   if(!event.repeat)invoke({accept,reject,rotate,skip,zoom}[action]);
  }
  function up(event){
   if(event.code!=='ControlLeft')return;
   const turn=control;control=false;
   if(turn&&!event.isComposing&&!typing(event.target)&&!event.altKey&&!event.metaKey&&!event.shiftKey&&allowed('rotate'))invoke(rotate);
  }
  document.addEventListener('pointerdown',reset);document.addEventListener('keydown',down);document.addEventListener('keyup',up);window.addEventListener('blur',reset);
  return ()=>{document.removeEventListener('pointerdown',reset);document.removeEventListener('keydown',down);document.removeEventListener('keyup',up);window.removeEventListener('blur',reset);};
 }
 function fitImage(image,angle=Number(image.dataset.reviewAngle)||0){
  image.dataset.reviewAngle=String((angle+360)%360);
  const w=image.offsetWidth||1,h=image.offsetHeight||1;
  const scale=angle%180?Math.min(1,w/h,h/w):1;
  image.style.transform='rotate('+angle+'deg) scale('+scale+')';
 }
 window.ReviewHotkeys={attach,fitImage};
})();
