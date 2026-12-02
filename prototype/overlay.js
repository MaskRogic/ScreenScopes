window.ScopesI18n?.apply(document);
const canvas=document.getElementById('overlay'),ctx=canvas.getContext('2d');
window.scopes.onOverlay(state=>{
  const d=state.monitor;canvas.width=d.width;canvas.height=d.height;
  ctx.clearRect(0,0,d.width,d.height);
  document.getElementById('hint').hidden=!state.selecting;
  const presentation=state.overlayPresentation||{dim:state.selecting,active:false,fullScreenSelection:false};
  if(presentation.dim){ctx.fillStyle='#06151a55';ctx.fillRect(0,0,d.width,d.height);}
  if(!state.rect)return;
  const r=state.rect,x=r.x-d.x,y=r.y-d.y,w=r.width,h=r.height;
  if(state.selecting&&!presentation.dim){ctx.clearRect(x,y,w,h);}
  ctx.fillStyle='#70efd4';
  if(state.selecting&&presentation.fullScreenSelection){
    ctx.fillRect(1,1,Math.max(0,d.width-2),2);ctx.fillRect(1,Math.max(1,d.height-3),Math.max(0,d.width-2),2);
    ctx.fillRect(1,1,2,Math.max(0,d.height-2));ctx.fillRect(Math.max(1,d.width-3),1,2,Math.max(0,d.height-2));
    return;
  }
  // Every border pixel lies OUTSIDE the sampled rectangle.
  ctx.fillRect(x-1,y-1,w+2,1);ctx.fillRect(x-1,y+h,w+2,1);
  ctx.fillRect(x-1,y,1,h);ctx.fillRect(x+w,y,1,h);
  for(const [a,b,dx,dy] of [[x,y,1,1],[x+w,y,-1,1],[x,y+h,1,-1],[x+w,y+h,-1,-1]]){
    ctx.fillRect(dx>0?a-2:a-14,dy>0?b-3:b+1,16,2);
    ctx.fillRect(dx>0?a-3:a+1,dy>0?b-2:b-14,2,16);
  }
});
document.addEventListener('pointerdown',event=>{canvas.setPointerCapture(event.pointerId);window.scopes.selection('down',{x:event.screenX,y:event.screenY});});
document.addEventListener('pointermove',event=>{const point={x:event.screenX,y:event.screenY};if(event.buttons&1)window.scopes.selection('move',point);else window.scopes.selection('hover',point);});
document.addEventListener('pointerup',event=>window.scopes.selection('up',{x:event.screenX,y:event.screenY}));
document.addEventListener('keydown',event=>{if(event.key==='Escape')window.scopes.selection('cancel');});
