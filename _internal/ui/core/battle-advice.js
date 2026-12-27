// The battle editor and sortie share a page lifetime. Keep only the most
// recent simulated version per account and file, never write it to storage.
const recent=new Map();
function scope(file,accountId){
  if(typeof file!=='string'||!file||typeof accountId!=='string'||!accountId)return null;
  return JSON.stringify([accountId,file]);
}
function signature(data){
  if(!Array.isArray(data?.plan?.waves))return null;
  // Native save/read can change key order. Keep arrays in execution order.
  return JSON.stringify(data,(_,value)=>value&&typeof value==='object'&&!Array.isArray(value)
    ?Object.fromEntries(Object.keys(value).sort().map(k=>[k,value[k]])):value);
}
export function rememberBattleAdvice(file,data,accountId,lines){
  const key=scope(file,accountId);
  if(!key||!Array.isArray(lines))return;
  recent.delete(key);
  if(!lines.length)return;
  const version=signature(data);
  if(!version)return;
  if(recent.size>=64)recent.delete(recent.keys().next().value);
  recent.set(key,{version,lines:[...lines]});
}
export function battleAdvice(file,data,accountId){
  const record=recent.get(scope(file,accountId));
  return record&&record.version===signature(data)?[...record.lines]:[];
}

function remaining(wave){
  const left=(wave.left??[]).reduce((sum,e)=>sum+(Number.isFinite(e?.hp)?Math.max(0,e.hp):0),0);
  return left>0?'，敌方剩余 '+Math.ceil(left).toLocaleString('en-US')+' HP':'';
}
function unavailable(wave){
  for(const turn of wave.turns??[]){
    for(const card of turn.chain??[]){
      if(card.kind!=='np'||card.kept)continue;
      const who=card.place?card.place+' 号位':'该从者';
      if(card.barred||card.sealed||card.skipped==='npSeal')return who+'的宝具受到限制，未能释放。';
      if(card.low)return who+'的 NP 不足，未能释放宝具。';
      if(card.missing||card.noData)return who+'的宝具数据不完整，请核对编队。';
    }
  }
  return '';
}

/** Use the whole plan's result, never a selected turn or a forced branch.
 * avg is the editor's chosen roll, not necessarily a mean damage roll. */
export function simulationAdvice(result,odds=null){
  const waves=result?.avg?.waves;
  if(!waves?.length)return [];
  const index=waves.length-1, last=waves[index], low=result.low?.waves?.[index];
  const prefix='第 '+(index+1)+' 波';
  if(!last?.known)return [prefix+'缺少敌方数据，无法核实能否清场。'];
  const lines=[];
  if(!last.cleared){
    lines.push(prefix+'按当前流程未清场'+remaining(last)+'。');
    const why=unavailable(last);
    if(why)lines.push(why);
    else if(result.high?.waves?.[index]?.cleared===false)lines.push('最高伤害模拟仍未清场，建议增加输出或补一回合。');
  }else if(low?.cleared===false||result.waves?.[index]?.sure===false){
    lines.push(prefix+'在最低伤害下未清场'+remaining(low??{})+'。');
  }
  const first=waves.findIndex((w,i)=>i<index&&w.known&&!w.cleared);
  if(first>=0)lines.push('第 '+(first+1)+' 波未清场，后续波次的结果仅供参考。');
  if(!odds?.short&&Number.isInteger(odds?.deals)&&odds.deals>0&&odds.all>=0&&odds.all<1&&Number.isFinite(odds.all)){
    lines.push('模拟 '+odds.deals+' 次发牌，有 '+Math.round((1-odds.all)*odds.deals)+' 次未能清场。');
  }
  return lines;
}
