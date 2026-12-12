(()=>{
 const media=matchMedia('(prefers-reduced-motion: reduce)'),fine=matchMedia('(any-hover:hover)');
 const instances=new Map();
 let pointer=null;
 function mount(target){
 const canvas=document.createElement('canvas');canvas.className='button-light';canvas.setAttribute('aria-hidden','true');
 const ctx=canvas.getContext('2d');
 const wrap=n=>n-Math.floor(n),clamp=n=>Math.min(1,Math.max(0,n)),smooth=n=>{n=clamp(n);return n*n*(3-2*n)},delta=n=>n-Math.round(n);
 let texture,frame=0,last=0,level=0,press=0,spot=0,rest=0,halfW,halfH,ratio,active=false;
 let pixels,phase,edge,localX,localY,glow,polyLength,quarter,flat;
 function position(x,y){
   const ax=Math.abs(x),ay=Math.abs(y);
   let dist=ax>flat?Math.atan2(ay,ax-flat)*halfH:quarter-Math.min(flat,ax);
   if(x<0)dist=y>=0?2*quarter-dist:2*quarter+dist;else if(y<0)dist=4*quarter-dist;
   return wrap(dist/polyLength);
 }
 function perimeter(t){
   let s=wrap(t)*polyLength,sx=1,sy=1;
   if(s>3*quarter){s=polyLength-s;sy=-1}else if(s>2*quarter){s-=2*quarter;sx=sy=-1}else if(s>quarter){s=2*quarter-s;sx=-1}
   const arc=Math.PI*halfH/2;
   return s<=arc?[sx*(flat+halfH*Math.cos(s/halfH)),sy*halfH*Math.sin(s/halfH)]:[sx*(flat-(s-arc)),sy*halfH];
 }
 function geometry(){
   if(!target||!target.offsetWidth)return;
   halfW=target.offsetWidth/2;halfH=target.offsetHeight/2;flat=halfW-halfH;quarter=flat+Math.PI*halfH/2;polyLength=4*quarter;
   ratio=Math.min(window.devicePixelRatio||1,3);
   canvas.width=Math.round((2*halfW+48)*ratio);canvas.height=Math.round((2*halfH+48)*ratio);
   texture=ctx.createImageData(canvas.width,canvas.height);const size=canvas.width*canvas.height;
   phase=new Float32Array(size);edge=new Float32Array(size);glow=new Float32Array(size);localX=new Float32Array(size);localY=new Float32Array(size);pixels=[];
   for(let y=0;y<canvas.height;y++)for(let x=0;x<canvas.width;x++){
     const px=(x+.5)/ratio-halfW-24,py=halfH+24-(y+.5)/ratio;
     const dist=Math.hypot(Math.max(0,Math.abs(px)-flat),py)-halfH;
     if(dist>22)continue;
     const i=y*canvas.width+x;pixels.push(i);phase[i]=position(px,py);edge[i]=dist*ratio;localX[i]=px;localY[i]=py;glow[i]=Math.exp(-Math.abs(dist+.5)/5);
   }
   rest=position(-(flat+halfH*Math.SQRT1_2),halfH*Math.SQRT1_2);spot=rest;wake();
 }
 function draw(){
   const data=texture.data,[hx,hy]=perimeter(spot),r=Math.hypot(hx,hy)||1,factor=1-Math.min(halfH*.35,r)/r,entryX=hx*factor,entryY=hy*factor;
   const core=10/360+.06*press,fade=34/360+.0001,strength=level+.8*press;
   for(const i of pixels){
     const gap=Math.abs(delta(phase[i]-spot));
     const front=1-smooth((gap-core)/fade),back=1-smooth((.5-gap-core)/fade),streak=front+.45*back;
     const width=Math.max(1.2*ratio*(.4+.6*Math.max(front,back)),.35),d=edge[i];
     const inside=1-smooth((d+.6)/1.2);
     const band=smooth((d+width+.6)/1.2)*inside;
     const dx=(localX[i]-entryX)/(halfH*1.6),dy=(localY[i]-entryY)/(halfH*1.1);
     const light=clamp(strength*(band*streak+streak*.2*glow[i]+inside*.08*Math.exp(-dx*dx-dy*dy)));
     const alpha=light,color=255,j=i*4;
     data[j]=data[j+1]=data[j+2]=color;data[j+3]=255*alpha;
   }
   ctx.putImageData(texture,0,0);
 }
 function tick(now){
   frame=0;if(!active||!texture||!target?.isConnected)return;
   const dt=last?Math.min(.05,(now-last)/1000):1/60;last=now;
   let aim=rest,near=0;
   if(pointer){
     const b=target.getBoundingClientRect(),x=pointer.x-b.left-b.width/2,y=b.top+b.height/2-pointer.y;
     const distance=Math.hypot(Math.max(0,Math.abs(x)-halfW),Math.max(0,Math.abs(y)-halfH));near=smooth(1-distance/250);
     if(near>0){aim=position(x,y);const depth=smooth(Math.min(halfW-Math.abs(x),halfH-Math.abs(y))/(.8*halfH));aim=wrap(aim+depth*delta(rest-x/halfW*.06-y/halfH*.02-aim))}
   }
   const intensity=near,step=delta(aim-spot);spot=wrap(spot+step*(1-Math.exp(-8*dt)));level+=(intensity-level)*(1-Math.exp(-7*dt));press*=Math.exp(-5*dt);
   draw();if(Math.abs(step)>.0002||Math.abs(intensity-level)>.001||press>.002)wake();else last=0;
 }
 function wake(){if(active&&!frame)frame=requestAnimationFrame(tick)}
 const size=new ResizeObserver(geometry),visible=new IntersectionObserver(entries=>{for(const e of entries)if(e.target===target){active=e.isIntersecting;wake()}});
 target.append(canvas);
 size.observe(target);visible.observe(target);
 return {wake,press(){press=1;wake()},dispose(){size.disconnect();visible.disconnect();cancelAnimationFrame(frame);canvas.remove()}};
 }
 function attach(){
   const buttons=new Set(!media.matches && fine.matches ? [...document.querySelectorAll('button.primary-action:not(:disabled)')].filter(button=>button.getClientRects().length) : []);
   for(const [button,effect] of instances)if(!buttons.has(button)){effect.dispose();instances.delete(button)}
   for(const button of buttons)if(!instances.has(button))instances.set(button,mount(button));
 }
 function wakeAll(){for(const effect of instances.values())effect.wake()}
 const surfaces=new MutationObserver(attach);
 surfaces.observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:['hidden','open','disabled']});
 media.addEventListener('change',attach);fine.addEventListener('change',attach);
 window.addEventListener('pointermove',e=>{if(e.pointerType!=='touch'){pointer={x:e.clientX,y:e.clientY};wakeAll()}},{passive:true});
 document.documentElement.addEventListener('pointerleave',()=>{pointer=null;wakeAll()});
 window.addEventListener('scroll',wakeAll,{passive:true,capture:true});
 document.addEventListener('pointerdown',e=>{if(e.pointerType!=='touch')instances.get(e.target.closest('button'))?.press()},{passive:true});
 attach();
})();
