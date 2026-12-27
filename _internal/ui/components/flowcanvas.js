import {useEffect,useRef,useState} from 'preact/hooks';
import {html} from '../core/html.js';
import {bounds,wire,WIDTH,HEIGHT} from '../core/workflow.js';

const clamp=(n,min,max)=>Math.max(min,Math.min(max,n));
const signs={start:'●',check:'◇',turn:'▶',halt:'■'};
export function FlowCanvas({graph,selected,onSelect,path=[]}){
  const box=useRef(null),drag=useRef(null);
  const [layout,setLayout]=useState({}), [scale,setScale]=useState(.94);
  const nodes=graph.nodes.map(n=>({...n,...layout[n.id]}));
  const byId=new Map(nodes.map(n=>[n.id,n]));
  const size=bounds(nodes), active=new Set(path);
  const fit=()=>{
    const p=box.current;
    if(p)setScale(clamp(Math.min((p.clientWidth-8)/size.width,(p.clientHeight-8)/size.height),.43,1.25));
  };
  useEffect(()=>{
    const p=box.current;
    if(p)setScale(clamp((p.clientWidth-8)/size.width,.76,1.06));
  },[]);
  useEffect(()=>{
    const p=box.current,n=byId.get(selected);if(!p||!n||drag.current)return;
    if((n.x+WIDTH)*scale>p.scrollLeft+p.clientWidth||n.x*scale<p.scrollLeft)
      p.scrollLeft=Math.max(0,n.x*scale-20);
    if((n.y+HEIGHT)*scale>p.scrollTop+p.clientHeight||n.y*scale<p.scrollTop)
      p.scrollTop=Math.max(0,n.y*scale-p.clientHeight*.32);
  },[selected]);
  const begin=(e)=>{
    if(e.button!==0)return;
    const p=box.current,id=e.target.closest('[data-node]')?.dataset.node;
    if(id)onSelect(id);
    drag.current={id,x:e.clientX,y:e.clientY,n:byId.get(id),left:p.scrollLeft,top:p.scrollTop,ptr:e.pointerId};
    p.setPointerCapture(e.pointerId);
  };
  const move=e=>{
    const d=drag.current;if(!d||e.pointerId!==d.ptr)return;
    const dx=e.clientX-d.x,dy=e.clientY-d.y;
    if(Math.abs(dx)+Math.abs(dy)<3)return;
    if(!d.id){box.current.scrollLeft=d.left-dx;box.current.scrollTop=d.top-dy;return;}
    const coord=v=>clamp(Math.round(v/8)*8,12,12000);
    setLayout(old=>({...old,[d.id]:{x:coord(d.n.x+dx/scale),y:coord(d.n.y+dy/scale)}}));
  };
  const zoom=n=>setScale(v=>clamp(v+n,.4,1.65));
  return html`<div class="wf-stage">
    <div class="wf-canvas" ref=${box} onPointerDown=${begin} onPointerMove=${move}
      onLostPointerCapture=${()=>{drag.current=null;}} onPointerCancel=${()=>{drag.current=null;}}
      onPointerUp=${()=>{drag.current=null;}} onWheel=${e=>{if(e.ctrlKey){e.preventDefault();zoom(e.deltaY<0?.1:-.1);}}}>
      <div style=${{width:size.width*scale,height:size.height*scale,position:'relative',margin:'0 auto',overflow:'hidden'}}>
        <div class="wf-paper" style=${{width:size.width,height:size.height,transform:'scale('+scale+')'}}>
          <svg width=${size.width} height=${size.height} aria-hidden="true">
            <defs><marker id="wf-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M0 0L10 5L0 10Z" fill="var(--weak)"/></marker></defs>
            ${graph.edges.map(({from,to,label,bend})=>{
              const line=wire(byId.get(from),byId.get(to),bend);
              const lit=path.some((id,i)=>id===from&&path[i+1]===to);
              return html`<g class=${lit?'lit':''}><path d=${line.d} fill="none" stroke-width="1.6" marker-end="url(#wf-arrow)"/>
                ${label&&html`<text x=${line.x} y=${line.y} text-anchor="middle">${label}</text>`}</g>`;
            })}
          </svg>
          ${nodes.map(n=>html`<button type="button" key=${n.id} data-node=${n.id} class=${'wf-node '+n.kind+(active.has(n.id)?' visited':'')}
            style=${{left:n.x,top:n.y,width:WIDTH,height:HEIGHT}} onClick=${()=>onSelect(n.id)} aria-pressed=${selected===n.id}>
            <small>${signs[n.kind]}　${n.tag}</small><b>${n.title}</b><span title=${n.body}>${n.body}</span></button>`)}
        </div>
      </div>
    </div>
    <div class="wf-tools wf-row"><button aria-label="缩小" onClick=${()=>zoom(-.1)}>−</button><span>${Math.round(scale*100)}%</span>
      <button aria-label="放大" onClick=${()=>zoom(.1)}>＋</button><button onClick=${fit}>全图</button>
      <button onClick=${()=>{setLayout({});box.current.scrollTo(0,0);setScale(.94);}}>重排</button>
      <small>拖动节点或空白处，执行顺序由连线决定</small></div>
  </div>`;
}
