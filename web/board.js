'use strict';
/* Native HTML Canvas editor. Shapes are editable data, not flattened screenshots. */
class Whiteboard {
  constructor(canvas,changed,canEdit){
    this.canvas=canvas;this.ctx=canvas.getContext('2d');this.changed=changed;this.canEdit=canEdit;this.objects=[];this.undoStack=[];this.redoStack=[];this.tool='pen';this.color='#263650';this.stroke=4;this.zoom=1;this.tx=0;this.ty=0;this.selected=null;this.gesture=null;this.images=new Map();this.space=false;
    this.observer=new ResizeObserver(()=>this.resize());this.observer.observe(canvas);
    canvas.addEventListener('pointerdown',e=>this.down(e));canvas.addEventListener('pointermove',e=>this.move(e));canvas.addEventListener('pointerup',e=>this.up(e));canvas.addEventListener('pointercancel',e=>this.cancel(e));
    canvas.addEventListener('wheel',e=>{e.preventDefault();const p=this.local(e);this.setZoom(this.zoom*Math.exp(-e.deltaY*.0015),p.x,p.y)},{passive:false});
    canvas.addEventListener('dblclick',e=>{if(!this.canEdit())return;const o=this.hit(this.world(e));if(o&&['text','sticky','code'].includes(o.type))this.textEdit(o.type,o.x,o.y,o)});
  }
  resize(){const b=this.canvas.getBoundingClientRect();this.width=b.width;this.height=b.height;this.ratio=Math.min(devicePixelRatio||1,2);this.canvas.width=Math.round(b.width*this.ratio);this.canvas.height=Math.round(b.height*this.ratio);this.render()}
  clone(x=this.objects){return JSON.parse(JSON.stringify(x))}
  setObjects(objects){this.objects=this.clone(objects);this.undoStack=[];this.redoStack=[];this.selected=null;this.gesture=null;this.images.clear();this.render()}
  setTool(tool){this.tool=tool;this.canvas.style.cursor=tool==='pan'?'grab':tool==='select'?'default':tool==='text'?'text':'crosshair';document.querySelectorAll('[data-tool]').forEach(b=>b.classList.toggle('active',b.dataset.tool===tool));if(tool!=='select'){this.selected=null;this.render()}}
  snapshot(){this.undoStack.push(this.clone());if(this.undoStack.length>25)this.undoStack.shift();this.redoStack=[]}
  commit(){this.render();this.changed(this.objects)}
  undo(){if(!this.canEdit()||!this.undoStack.length)return;this.redoStack.push(this.clone());this.objects=this.undoStack.pop();this.selected=null;this.commit()}
  redo(){if(!this.canEdit()||!this.redoStack.length)return;this.undoStack.push(this.clone());this.objects=this.redoStack.pop();this.selected=null;this.commit()}
  remove(){if(!this.canEdit()||!this.selected)return;this.snapshot();this.objects=this.objects.filter(x=>x.id!==this.selected);this.selected=null;this.commit()}
  clear(){if(!this.canEdit()||!this.objects.length)return;this.snapshot();this.objects=[];this.selected=null;this.commit()}
  import(objects){if(!this.canEdit())return;this.snapshot();this.objects=this.clone(objects);this.selected=null;this.commit();this.fit()}
  local(e){const r=this.canvas.getBoundingClientRect();return {x:e.clientX-r.left,y:e.clientY-r.top}}
  world(e){const p=this.local(e);return {x:(p.x-this.tx)/this.zoom,y:(p.y-this.ty)/this.zoom}}
  setZoom(value,x=this.width/2,y=this.height/2){const z=Math.max(.15,Math.min(4,value)),r=z/this.zoom;this.tx=x-(x-this.tx)*r;this.ty=y-(y-this.ty)*r;this.zoom=z;this.render()}
  reset(){this.zoom=1;this.tx=0;this.ty=0;this.render()}
  bounds(o){
    if(o.type==='pen'){let minX=0,minY=0,maxX=0,maxY=0;for(const [x,y] of o.points){minX=Math.min(minX,x);minY=Math.min(minY,y);maxX=Math.max(maxX,x);maxY=Math.max(maxY,y)}return {x:o.x+minX,y:o.y+minY,w:maxX-minX,h:maxY-minY}}
    return {x:o.x+Math.min(0,o.w),y:o.y+Math.min(0,o.h),w:Math.abs(o.w),h:Math.abs(o.h)};
  }
  allBounds(){if(!this.objects.length)return {x:0,y:0,w:Math.max(600,this.width||600),h:Math.max(400,this.height||400)};let left=Infinity,top=Infinity,right=-Infinity,bottom=-Infinity;for(const o of this.objects){const b=this.bounds(o);left=Math.min(left,b.x);top=Math.min(top,b.y);right=Math.max(right,b.x+b.w);bottom=Math.max(bottom,b.y+b.h)}return {x:left,y:top,w:Math.max(1,right-left),h:Math.max(1,bottom-top)}}
  fit(){if(!this.width||!this.height){this.reset();return}const b=this.allBounds(),margin=80;this.zoom=Math.max(.15,Math.min(2,(this.width-margin*2)/b.w,(this.height-margin*2)/b.h));this.tx=(this.width-b.w*this.zoom)/2-b.x*this.zoom;this.ty=(this.height-b.h*this.zoom)/2-b.y*this.zoom;this.render()}
  hit(p){for(let i=this.objects.length-1;i>=0;i--){const o=this.objects[i],b=this.bounds(o),m=10/this.zoom;if(p.x>=b.x-m&&p.x<=b.x+b.w+m&&p.y>=b.y-m&&p.y<=b.y+b.h+m)return o}return null}
  newObject(type,x,y,w=0,h=0){return {id:crypto.randomUUID(),type,x,y,w,h,color:this.color,stroke:this.stroke}}
  down(e){
    if(e.button!==0||this.gesture)return;const p=this.world(e),lp=this.local(e);
    if(this.tool==='pan'||this.space||!this.canEdit()){this.gesture={kind:'pan',lp,tx:this.tx,ty:this.ty};this.canvas.setPointerCapture(e.pointerId);this.canvas.style.cursor='grabbing';return}
    if(this.tool==='eraser'){const o=this.hit(p);if(o){this.snapshot();this.objects=this.objects.filter(x=>x.id!==o.id);this.commit()}return}
    if(['text','sticky','code'].includes(this.tool)){this.textEdit(this.tool,p.x,p.y);return}
    if(this.tool==='select'){const o=this.hit(p);this.selected=o?.id||null;this.render();if(o)this.gesture={kind:'move',p,o,ox:o.x,oy:o.y,before:this.clone()};else return}
    else{const o=this.newObject(this.tool,p.x,p.y);if(o.type==='pen')o.points=[[0,0]];this.gesture={kind:'draw',p,o};}
    this.canvas.setPointerCapture(e.pointerId);this.render();
  }
  move(e){const g=this.gesture;if(!g)return;const p=this.world(e),lp=this.local(e);
    if(g.kind==='pan'){this.tx=g.tx+lp.x-g.lp.x;this.ty=g.ty+lp.y-g.lp.y;}
    else if(g.kind==='move'){g.o.x=g.ox+p.x-g.p.x;g.o.y=g.oy+p.y-g.p.y;}
    else if(g.o.type==='pen'){const x=p.x-g.o.x,y=p.y-g.o.y,last=g.o.points.at(-1);if(g.o.points.length<12000&&Math.hypot(x-last[0],y-last[1])>1/this.zoom)g.o.points.push([x,y]);}
    else{g.o.w=p.x-g.p.x;g.o.h=p.y-g.p.y;}
    this.render()
  }
  up(e){const g=this.gesture;if(!g)return;this.gesture=null;if(this.canvas.hasPointerCapture(e.pointerId))this.canvas.releasePointerCapture(e.pointerId);
    if(g.kind==='pan'){this.setTool(this.tool);return}
    if(g.kind==='move'){if(g.ox!==g.o.x||g.oy!==g.o.y){this.undoStack.push(g.before);if(this.undoStack.length>25)this.undoStack.shift();this.redoStack=[];this.commit()}return}
    if(g.o.type==='pen'&&g.o.points.length===1)g.o.points.push([.1,.1]);
    if(g.o.type!=='pen'&&Math.hypot(g.o.w,g.o.h)<3){this.render();return}
    this.snapshot();this.objects.push(g.o);this.commit()
  }
  cancel(){const g=this.gesture;if(g?.kind==='move'){g.o.x=g.ox;g.o.y=g.oy}this.gesture=null;this.render()}
  textEdit(type,x,y,existing){
    const dialog=document.getElementById('textDialog'),input=document.getElementById('dialogText'),form=document.getElementById('textForm');
    document.getElementById('dialogTitle').textContent=existing?'Edit '+type:'Add '+(type==='sticky'?'sticky note':type==='code'?'code block':'text');input.value=existing?.text||'';dialog.showModal();input.focus();
    form.onsubmit=e=>{e.preventDefault();const text=input.value.trim();if(!text||!this.canEdit()){dialog.close();return}this.snapshot();const o=existing||this.newObject(type,x,y);o.text=text;
      const lines=text.split('\n'),max=Math.max(...lines.map(line=>line.length));if(type==='sticky'){o.w=250;o.h=Math.max(150,Math.min(800,(Math.ceil(text.length/24)+lines.length)*23+30));}else if(type==='code'){o.w=Math.max(240,Math.min(1100,max*9+32));o.h=Math.max(100,lines.length*20+30)}else{o.w=Math.max(90,Math.min(1000,max*12+20));o.h=Math.max(35,lines.length*28+10);}
      if(!existing)this.objects.push(o);dialog.close();this.commit();this.setTool('select');this.selected=o.id;this.render()};
    document.getElementById('cancelText').onclick=()=>dialog.close();
  }
  async addImage(file){if(!this.canEdit())return;if(!file||!/^image\/(png|jpeg|webp)$/.test(file.type)||file.size>10*1024*1024)throw Error('Choose a PNG, JPEG or WebP image under 10 MB.');
    const bitmap=await createImageBitmap(file);const factor=Math.min(1,1200/Math.max(bitmap.width,bitmap.height)),c=document.createElement('canvas');c.width=Math.max(1,Math.round(bitmap.width*factor));c.height=Math.max(1,Math.round(bitmap.height*factor));c.getContext('2d').drawImage(bitmap,0,0,c.width,c.height);bitmap.close();const src=c.toDataURL('image/webp',.78);if(src.length>550000)throw Error('Image is too large; resize it first.');
    const w=Math.min(550,c.width),h=w*c.height/c.width,o=this.newObject('image',(this.width/2-this.tx)/this.zoom-w/2,(this.height/2-this.ty)/this.zoom-h/2,w,h);o.src=src;this.snapshot();this.objects.push(o);this.commit()
  }
  imageFor(src){if(!this.images.has(src)){const img=new Image();img.onload=()=>this.render();img.src=src;this.images.set(src,img)}return this.images.get(src)}
  wrap(ctx,text,width){const lines=[];for(const paragraph of text.split('\n')){let line='';for(const word of paragraph.split(' ')){if(line&&ctx.measureText(line+' '+word).width>width){lines.push(line);line=word}else line+=(line?' ':'')+word;if(ctx.measureText(line).width>width){let part='';for(const c of line){if(part&&ctx.measureText(part+c).width>width){lines.push(part);part=c}else part+=c}line=part}}lines.push(line)}return lines}
  drawObject(ctx,o){ctx.save();ctx.translate(o.x,o.y);ctx.strokeStyle=o.color;ctx.fillStyle=o.color;ctx.lineWidth=o.stroke;ctx.lineCap='round';ctx.lineJoin='round';ctx.beginPath();
    if(o.type==='pen'){o.points.forEach(([x,y],i)=>i?ctx.lineTo(x,y):ctx.moveTo(x,y));ctx.stroke()}
    if(o.type==='rect'){ctx.strokeRect(0,0,o.w,o.h)}
    if(o.type==='ellipse'){ctx.ellipse(o.w/2,o.h/2,Math.abs(o.w/2),Math.abs(o.h/2),0,0,Math.PI*2);ctx.stroke()}
    if(o.type==='arrow'){ctx.moveTo(0,0);ctx.lineTo(o.w,o.h);const a=Math.atan2(o.h,o.w),l=12+o.stroke*2;ctx.moveTo(o.w-l*Math.cos(a-.5),o.h-l*Math.sin(a-.5));ctx.lineTo(o.w,o.h);ctx.lineTo(o.w-l*Math.cos(a+.5),o.h-l*Math.sin(a+.5));ctx.stroke()}
    if(o.type==='image'){const img=this.imageFor(o.src);if(img.complete&&img.naturalWidth)ctx.drawImage(img,0,0,o.w,o.h)}
    if(['text','sticky','code'].includes(o.type)){const pad=o.type==='text'?2:14,lineHeight=o.type==='code'?20:25;ctx.font=o.type==='code'?'14px monospace':'19px system-ui';ctx.textBaseline='top';
      if(o.type!=='text'){ctx.fillStyle=o.type==='code'?'#1b304d':'#fff1a9';ctx.fillRect(0,0,o.w,o.h);ctx.fillStyle=o.type==='code'?'#e5eeff':'#49402b'}else ctx.fillStyle=o.color;
      ctx.save();ctx.beginPath();ctx.rect(0,0,o.w,o.h);ctx.clip();this.wrap(ctx,o.text,Math.max(1,o.w-pad*2)).forEach((l,i)=>ctx.fillText(l,pad,pad+i*lineHeight));ctx.restore();
    }ctx.restore();
  }
  render(){if(!this.width||!this.height)return;let c=this.ctx;c.setTransform(this.ratio,0,0,this.ratio,0,0);c.fillStyle='#fff';c.fillRect(0,0,this.width,this.height);
    const step=24*this.zoom;if(step>7){c.fillStyle='#dce4ec';const sx=((this.tx%step)+step)%step,sy=((this.ty%step)+step)%step;for(let x=sx;x<this.width;x+=step)for(let y=sy;y<this.height;y+=step){c.beginPath();c.arc(x,y,.8,0,Math.PI*2);c.fill();}}
    c.save();c.translate(this.tx,this.ty);c.scale(this.zoom,this.zoom);for(const o of this.objects)this.drawObject(c,o);if(this.gesture?.kind==='draw')this.drawObject(c,this.gesture.o);
    const selected=this.objects.find(o=>o.id===this.selected);if(selected){const b=this.bounds(selected);c.strokeStyle='#345fdf';c.lineWidth=1.5/this.zoom;c.setLineDash([5/this.zoom,4/this.zoom]);c.strokeRect(b.x-5/this.zoom,b.y-5/this.zoom,b.w+10/this.zoom,b.h+10/this.zoom);c.setLineDash([])}c.restore();
    document.getElementById('zoomReset').textContent=Math.round(this.zoom*100)+'%';
  }
  async png(){await Promise.all(this.objects.filter(o=>o.type==='image').map(o=>this.imageFor(o.src).decode().catch(()=>{})));const b=this.allBounds(),margin=24,scale=Math.min(2,4000/Math.max(b.w+margin*2,b.h+margin*2)),c=document.createElement('canvas');c.width=Math.max(1,Math.ceil((b.w+margin*2)*scale));c.height=Math.max(1,Math.ceil((b.h+margin*2)*scale));const ctx=c.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,c.width,c.height);ctx.scale(scale,scale);ctx.translate(margin-b.x,margin-b.y);this.objects.forEach(o=>this.drawObject(ctx,o));return new Promise(resolve=>c.toBlob(resolve,'image/png'))}
}
window.Whiteboard=Whiteboard;
