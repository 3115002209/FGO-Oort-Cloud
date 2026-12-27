// The graph is a projection of the native team and care policy. Node positions
// have no execution semantics. Editing changes the native document, never code.
import {chainOf, stepKind} from './team.js';
import {pickBranch, stepSkip} from './turnrules.js';

export const choices = {
  box: {pause:'暂停，保留全部材料', feed:'检查主本并喂种火', native:'沿用满仓偏好'},
  at15: {allow:'保留上场', pause:'暂停', suggest:'暂停并提示换人', replace:'自动更换后排'},
  nine: {pause:'暂停', suggest:'暂停并提示换人', replace:'自动更换后排'},
  cap: {pause:'暂停', suggest:'暂停并提示换人', lantern:'核对后使用梦火'},
};
export const scenarios = {
  box: ['从者仓库已满',{event:'box'}],
  nine: ['四星到 9 绊',{event:'bond',level:9,rarity:4}],
  cap: ['五星 10 绊已满',{event:'bond',level:10,rarity:5,capped:true}],
  at15: ['五星到 15 绊',{event:'bond',level:15,rarity:5,capped:true}],
  normal: ['五星到 9 绊',{event:'bond',level:9,rarity:5}],
  friend: ['助战满绊',{event:'bond',level:15,rarity:5,own:false,capped:true}],
  unknown: ['未识别星级',{event:'bond',level:10,rarity:null,capped:true}],
};
export const hands = {brave:'同一从者有三张牌','colour:buster:2':'至少两张红卡','colour:arts:2':'至少两张蓝卡',
  'colour:quick:2':'至少两张绿卡', 'place:1:any:2':'一号位至少两张','place:2:any:2':'二号位至少两张','place:3:any:2':'三号位至少两张'};
export const decks = {mixed:'红蓝绿混合', buster:'红卡居多', arts:'蓝卡居多', quick:'绿卡居多',brave:'一号位三张'};
export const rules = {'np-first':'宝具优先',auto:'自动判断','goal:charge':'攒充能','goal:stars':'打暴击星',
  'brave-chain':'勇猛连击','colour:buster':'红卡优先','colour:arts':'蓝卡优先','colour:quick':'绿卡优先'};
export const WIDTH = 212, HEIGHT = 92;
const turnId = (w,k)=>'turn-'+w+'-'+k;
const turnTitle = (w,k)=>`第 ${w+1} 波 · 第 ${k+1} 回合`;
export const lockedTeam = data => ['枪柱α·双斯卡蒂·助战剑美杜莎','枪柱α-剑美杜莎-双斯卡蒂'].includes(data?.name);
export function describe(step){
  const target=step.target?' → '+step.target+' 号位':'';
  switch(stepKind(step)){
    case 'skill': return step.skill.join(' 技能 ')+target;
    case 'master': return '御主技能 '+step.master+target;
    case 'swap': return '换人 '+step.swap[0]+' ⇄ '+(3+step.swap[1]);
    case 'enemy': return '选敌 '+step.enemy;
    default: return '令咒'+(step.spell==='np'?'充能':'回复')+target;
  }
}
export function attack(turn){
  const chain=chainOf(turn);
  return chain.length ? chain.map(c=>typeof c==='number'?c+' 宝具':c==='card'?'普攻':'指定牌').join(' → '):'按规则普攻';
}
function graph(){
  const nodes=[], edges=[];
  return {nodes,edges,
    node:(id,col,row,kind,title,body,tag,meta={})=>nodes.push({id,x:28+col*280,y:26+row*144,kind,title,body,tag,...meta}),
    edge:(from,to,label='',bend='')=>edges.push({from,to,label,bend})};
}
export function battleGraph(data){
  const {nodes,edges,node,edge}=graph(),waves=data?.plan?.waves??[];
  if(!waves.length) return {nodes,edges};
  node('start',0,0,'start','进入战斗',data.name,'出击');
  node('defeat',1,0,'halt','战败即停止','禁用令咒和圣晶石续关','保护');
  edge('start','defeat','战败');
  edge('start',turnId(0,0),'开场');
  let row=1;
  waves.forEach(({turns},w)=>{
    const clear='clear-'+w;
    turns.forEach((turn,k)=>{
      const id=turnId(w,k),next=turnId(w,k+1),more=k+1<turns.length;
      const count=turn.branches?.length||0;
      node(id,k,row,'turn',turnTitle(w,k),attack(turn),`${turn.do?.length||0} 操作${count?' · '+count+' 分支':''}`,{w,k});
      if(more)edge(id,next,'未清');
      else if(!lockedTeam(data))edge(id,id,'未清 · 重复','loop');
      else edge(id,'defeat','未清');
      edge(id,clear,k?'':'清场',k?'join':'');
    });
    node(clear,0,++row,'check','第 '+(w+1)+' 波结束',w+1<waves.length?'进入下一波':'战斗胜利','判断',{w});
    edge(clear,w+1<waves.length?turnId(w+1,0):'end',w+1<waves.length?'继续':'结算');
    ++row;
  });
  node('end',0,row,'start','进入战后处理','核对羁绊和从者仓库','结束');
  return {nodes,edges};
}
export function postGraph(post,grails,returnLowStars=false,outcome=null,selected=false){
  const {nodes,edges,node,edge}=graph();
  node('start',0,0,'start','战后检查','按实际事件分别判断','入口');
  node('friend',1,0,'halt','跳过好友助战','只核对自有从者','保护');
  edge('start','friend','助战');
  const list=[['at15','已到 15 绊？','先看保留位置，再看星级'],
    ['nine','五星以下到 9 绊？',selected?'指定低星达标前可继续':'按原生稀有度判定'],
    ['cap','当前羁绊已满？',post.cap==='lantern'?'核对范围和目标羁绊':'不使用梦火'],
    ['box','从者仓库已满？','仅响应游戏满仓提示']];
  let prev='start';
  list.forEach(([id,title,body],i)=>{
    node(id,0,i+1,'check',title,body,'条件 0'+(i+1),{rule:id});
    const tested=outcome?.route===id&&Object.hasOwn(choices[id],outcome.action);
    const val=tested?outcome.action:post[id];
    const sub={allow:'继续出击，不消耗梦火',feed:returnLowStars?'先变还未锁低星，再喂种火':grails?'全员满级后按圣杯规则转临':'全员满级后停止喂火',pause:'保留资源并报告',suggest:'列出队伍中要换的槽位',
      replace:'高羁绊优先，无合适人选则暂停',native:'旧偏好可能包含变还',lantern:'核对账号、库存与今日额度'}[val];
    node(id+'-act',1,i+1,['pause','suggest'].includes(val)?'halt':'turn',choices[id][val],sub,tested?'试跑结果':'处理',{rule:id});
    edge(prev,id,i?'否':'自有');edge(id,id+'-act','是');prev=id;
  });
  node('end',0,5,'start','继续原任务','仍受次数和资源限制','完成');
  edge(prev,'end','否');
  return {nodes,edges};
}
export function postPath(key){
  const checks=['start','at15','nine','cap','box'];
  if(key==='friend')return ['start','friend'];
  if(key==='unknown')return ['start'];
  if(key==='normal')return [...checks,'end'];
  return [...checks.slice(0,checks.indexOf(key)+1),key+'-act'];
}
export function traceBattle(data,{extra=false,deck='mixed',defeat=false}={}){
  const path=['start'], lines=[];
  if(defeat)return {path:[...path,'defeat'],lines:['战败后停止，不尝试续关。']};
  const cards=[1,2,3,1,2].map((owner,i)=>({
    owner:deck==='brave'&&i<3?1:owner,
    colour:['buster','arts','quick'].includes(deck)&&i<3?deck:['buster','arts','quick','quick','arts'][i]}));
  data.plan.waves.forEach(({turns},w)=>{
    const count=extra?turns.length+1:1;
    for(let n=0;n<count;n++){
      const k=Math.min(n,turns.length-1),turn=turns[k],b=pickBranch(turn,cards);
      const selected=b===null?null:b?turn.branches[b-1]:turn;
      const steps=selected?.do??[],repeat=n>=turns.length;
      const usable=steps.filter(s=>!(repeat&&s.spell)&&!stepSkip(s,{hand:cards}));
      path.push(turnId(w,k));
      lines.push(`${turnTitle(w,n)}${repeat?'（重复）':''}${b?' · 分支 '+b:''}　${selected?
        [...usable.map(describe),attack(selected)].join('，'):'手牌条件未满足，普攻'}`);
    }
    path.push('clear-'+w);
  });
  return {path:[...path,'end'],lines};
}
export function bounds(nodes){
  return {width:Math.max(1,...nodes.map(n=>n.x+WIDTH+88)),height:Math.max(1,...nodes.map(n=>n.y+HEIGHT+32))};
}
export function wire(a,b,bend){
  const x=a.x+WIDTH/2,y=a.y+HEIGHT/2,u=b.x+WIDTH/2,v=b.y+HEIGHT/2;
  if(bend==='loop')return {d:`M${a.x+WIDTH} ${y+22} c55 0 55 -44 0 -44`,x:a.x+WIDTH+42,y:y-31};
  if(bend==='join')return {d:`M${x} ${y+HEIGHT/2} V${v-HEIGHT/2-24} H${u} V${v-HEIGHT/2}`,x,y};
  const horizontal=Math.abs(u-x)>Math.abs(v-y);
  const dx=horizontal?Math.sign(u-x)*WIDTH/2:0,dy=horizontal?0:Math.sign(v-y)*HEIGHT/2;
  const midX=(x+u)/2,midY=(y+v)/2;
  return {d:`M${x+dx} ${y+dy} C${horizontal?midX:x} ${horizontal?y:midY} ${horizontal?midX:u} ${horizontal?v:midY} ${u-dx} ${v-dy}`,
    x:midX+(horizontal?0:24),y:midY+(horizontal?-8:4)};
}
