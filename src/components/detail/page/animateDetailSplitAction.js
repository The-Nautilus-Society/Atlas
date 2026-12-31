// Local animation state: one RAF only while moving, no renderer-wide React updates.
export function animateDetailSplitAction(split, play, update, seam, line, opt) {
  let pointer=null,focusSide=null,raf=0,last=0,lastPointerTime=0,returnTimer=0,returning=false;
  const axes=['x','tilt','bow','playAngle','updateAngle','playX','updateX','playY','updateY'];
  const zeroVelocity=()=>Object.fromEntries(axes.map(key=>[key,0]));
  let pos={...zeroVelocity(),tilt:8},vel=zeroVelocity();
  // Dimensions are only read on mount and resize, not after every style write.
  let w = split.clientWidth || 260, h = split.clientHeight || 36;
  const labelSizes=[play.firstElementChild,update.firstElementChild].map(label=>[label.offsetWidth,label.offsetHeight]);
  const clamp=(v,a,b)=>Math.max(a,Math.min(b,v));
  const reduced=window.matchMedia?.('(prefers-reduced-motion: reduce)');
  const rotationTravel=()=>opt.tiltSwing===0?1:1-opt.rotationAnchor/100;
  function target(){
   const influence=pointer?clamp(1-2*pointer.x,-1,1):focusSide==='play'?1:focusSide==='update'?-1:0;
   const active=pointer?(pointer.x<.5?'play':'update'):focusSide;
   const y=opt.verticalResponse&&pointer?2*pointer.y-1:0;
   const baseAngle=opt.mirrorAngles&&opt.tiltSwing>0&&(pointer||focusSide)?90:opt.restAngle;
   // Mouse height tweaks the seam's angle. Small control-point offsets give a
   // bowed, soap-film-like separation while both action areas stay large.
   return {x:w*(.5+opt.expansion/100*influence*rotationTravel()),tilt:(h/2)*Math.tan((clamp(baseAngle+opt.tiltSwing*influence+Math.abs(influence)*y*Math.min(9,opt.tiltSwing),30,150)-90)*Math.PI/180),
   bow:opt.curvature*influence*(opt.verticalResponse?.8+.2*Math.abs(y):1),
   playAngle:active==='play'?opt.playHoverRotation:opt.playLabelRotation,
   updateAngle:active==='update'?opt.updateHoverRotation:opt.updateLabelRotation,
   playX:active==='play'?opt.playHoverX:opt.playLabelX,
   updateX:active==='update'?opt.updateHoverX:opt.updateLabelX,
   playY:active==='play'?opt.playHoverY:opt.labelY,
   updateY:active==='update'?opt.updateHoverY:opt.labelY};
  }
  function draw(){
   // Shift the entire curve within the button instead of clipping its endpoints
   // independently. This retains the requested slope, including 30° and 150°.
   const min=Math.min(28,w*.1),max=w-min;
   let offsets=[pos.tilt,-pos.tilt,pos.tilt*.36+pos.bow,-pos.tilt*.36+pos.bow]
   const span=Math.max(...offsets)-Math.min(...offsets)
   if(span>max-min) offsets=offsets.map(v=>v*(max-min)/span)
   const middle=clamp(pos.x,min-Math.min(...offsets),max-Math.max(...offsets))
   const [top,bottom,c1,c2]=offsets.map(v=>middle+v);
   const center=(top+3*c1+3*c2+bottom)/8;
   const n=x=>x.toFixed(2);
   // A zero bow has a literal straight edge, not a cubic approximation.
   const forward=opt.curvature===0?`L ${n(bottom)} ${h}`:`C ${n(c1)} ${n(h*.32)} ${n(c2)} ${n(h*.68)} ${n(bottom)} ${h}`;
   const backward=opt.curvature===0?`L ${n(top)} 0`:`C ${n(c2)} ${n(h*.68)} ${n(c1)} ${n(h*.32)} ${n(top)} 0`;
   play.style.clipPath=`path("M 0 0 L ${n(top)} 0 ${forward} L 0 ${h} Z")`;
   update.style.clipPath=`path("M ${n(top)} 0 L ${w} 0 L ${w} ${h} L ${n(bottom)} ${h} ${backward} Z")`;
   seam.setAttribute('viewBox',`0 0 ${w} ${h}`);
   line.setAttribute('d',`M ${n(top)} 0 ${forward}`);
   play.firstElementChild.style.left=n(center/2+pos.playX)+'px';
   update.firstElementChild.style.left=n((w+center)/2+pos.updateX)+'px';
   for(const [index,button,space] of [[0,play,center],[1,update,w-center]]){
    const label=button.firstElementChild;
    label.style.top=n(h/2+(button===play?pos.playY:pos.updateY))+'px';
    const width=labelSizes[index][0]||((button===play?4:6)*opt.labelSize*.65+opt.iconSize+opt.iconGap);
    const height=labelSizes[index][1]||Math.max(opt.labelSize*1.2,opt.iconSize);
    const labelAngle=button===play?pos.playAngle:pos.updateAngle;
    label.style.setProperty('--label-rotation',n(labelAngle)+'deg');
    const angle=labelAngle*Math.PI/180;
    const rotatedWidth=width*Math.abs(Math.cos(angle))+height*Math.abs(Math.sin(angle));
    const rotatedHeight=width*Math.abs(Math.sin(angle))+height*Math.abs(Math.cos(angle));
    label.style.setProperty('--label-fit',String(clamp(Math.min((space-8)/rotatedWidth,(h-4)/rotatedHeight),.4,1)))
   }
   const left=pointer?pointer.x*w<center:focusSide==='play',right=pointer?pointer.x*w>=center:focusSide==='update';
   play.classList.toggle('hot',!!left);update.classList.toggle('hot',!!right);
  }
  function frame(now){
   if(returnTimer){raf=0;return}
   const goal=target(),dt=Math.min(.032,(now-last)/1000||.016);last=now;
   const response=returning?opt.returnResponseMs:opt.responseMs;
   if(opt.disableMotion||reduced?.matches||response===0){pos=goal;vel=zeroVelocity();draw();raf=0;return}
   // The theme percentage means approximate peak overshoot, rather than
   // damping reduction. 0% is critically damped; the mapping is monotonic.
   const spring=bounce=>{
    const softness=bounce/100,log=Math.log(Math.max(.0001,softness));
    return {omega:7*(1-.45*softness)/Math.max(.08,response/1000),zeta:bounce===0?1:-log/Math.sqrt(Math.PI*Math.PI+log*log)}
   };
   const horizontal=spring(opt.horizontalBounce),shape=spring(opt.bounce);
   let moving=false;
   // Substep for numerical stability with snappy theme presets.
   const steps=Math.max(1,Math.ceil(dt*Math.max(horizontal.omega,shape.omega)/0.18)),step=dt/steps;
   for(let k=0;k<steps;k++)for(const key of axes){
    if((key==='tilt'&&opt.tiltSwing===0)||(key==='bow'&&opt.curvature===0)||(key==='x'&&rotationTravel()===0)){pos[key]=goal[key];vel[key]=0;continue}
    const {omega,zeta}=key==='x'?horizontal:shape;
    vel[key]+=(omega*omega*(goal[key]-pos[key])-2*zeta*omega*vel[key])*step;
    pos[key]+=vel[key]*step;
   }
   for(const key of axes)if(Math.abs(goal[key]-pos[key])>.04||Math.abs(vel[key])>.35)moving=true;
   if(!moving){pos=goal;vel=zeroVelocity()}
   draw();raf=moving?requestAnimationFrame(frame):0;
  }
  function wake(){if(!raf){last=performance.now();raf=requestAnimationFrame(frame)}}
  function finishReturn(){
   clearTimeout(returnTimer);returnTimer=0;pointer=null;lastPointerTime=0;returning=true;wake()
  }
  function leavePointer(){
   if(returnTimer||!pointer)return
   lastPointerTime=0
   if(opt.disableMotion||reduced?.matches||!opt.returnDelayMs){finishReturn();return}
   // Freeze at the precise rendered shape, not the previous hover target.
   cancelAnimationFrame(raf);raf=0;vel=zeroVelocity()
   returnTimer=setTimeout(finishReturn,opt.returnDelayMs)
  }
  function updatePointer(next,now=performance.now()){
   if(returnTimer){clearTimeout(returnTimer);returnTimer=0}
   returning=false
   // Fast horizontal pointer motion adds momentum, even when angle and curvature
   // are locked. Slow movement contributes little and 0% adds no impulse.
   if(pointer&&lastPointerTime&&opt.horizontalBounce>0&&!opt.disableMotion&&!reduced?.matches){
     const dt=Math.max(.008,(now-lastPointerTime)/1000);
     const speed=(next.x-pointer.x)*w/dt
     const strength=opt.horizontalBounce/100
     const kick=-speed*strength*.52*Math.min(1,opt.expansion/16)*rotationTravel()
     vel.x=clamp(vel.x+kick,-1600,1600)
   }
   pointer=next;lastPointerTime=now;wake()
  }

  const move = event => {
    if (event.pointerType === 'touch') return
    const rect = split.getBoundingClientRect()
    if (!rect.width || !rect.height) return
    updatePointer({ x: clamp((event.clientX - rect.left) / rect.width, 0, 1), y: clamp((event.clientY - rect.top) / rect.height, 0, 1) })
  }
  const focus = event => {
    if (event.target.matches(':focus-visible')) {
      if (returnTimer) finishReturn()
      returning = false
      focusSide = event.target === play ? 'play' : event.target === update ? 'update' : null
      wake()
    }
  }
  const blur = () => { focusSide = null; wake() }
  const resize = () => {
    w = split.clientWidth || 260; h = split.clientHeight || 36;
    if (returnTimer) finishReturn()
    pos = target(); vel = zeroVelocity(); draw(); wake()
  }
  const motionChange = () => { if (returnTimer) finishReturn(); wake() }
  split.addEventListener('pointermove', move)
  split.addEventListener('pointerleave', leavePointer)
  split.addEventListener('pointercancel', leavePointer)
  split.addEventListener('focusin', focus)
  split.addEventListener('focusout', blur)
  const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(resize) : null
  observer?.observe(split)
  reduced?.addEventListener?.('change', motionChange)
  pos = target(); draw()
  return () => {
    clearTimeout(returnTimer)
    cancelAnimationFrame(raf)
    observer?.disconnect()
    reduced?.removeEventListener?.('change', motionChange)
    split.removeEventListener('pointermove', move)
    split.removeEventListener('pointerleave', leavePointer)
    split.removeEventListener('pointercancel', leavePointer)
    split.removeEventListener('focusin', focus)
    split.removeEventListener('focusout', blur)
  }
}
