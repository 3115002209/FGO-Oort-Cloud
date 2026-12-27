// Per-support trial settings only. Never change data.account or mark the
// borrowed servant Grand here. castBoards checks that flag independently.
const positive = (n) => Number.isSafeInteger(n) && n > 0;
const containsClass = (b, id) => Array.isArray(b?.classes) && b.classes.some((c) => c?.id === id);

function squareIds(board, minimum) {
  // The simulator's trimmed tables retain 57 ordinary skill squares and
  // 16 Grand ones. IDs have gaps. Reject partial or duplicate rows.
  const rows = board?.squares;
  if (!Array.isArray(rows) || rows.length < minimum || !rows.every((s) =>
    positive(s?.id) && positive(s.lv) && positive(s.skill?.id) &&
    Array.isArray(s.skill.functions) && s.skill.functions.length)) return null;
  const ids = rows.map((s) => s.id);
  return new Set(ids).size === ids.length ? ids : null;
}

// Parent IDs after collapsing locks and blank connectors in the bundled
// class maps. All nine classes use the same two rooted trees. Scores count
// 62 signs, including the five signs that do not grant a passive skill.
// Each Grand branch is root -> next -> two leaves. Test-SupportScores
// checks both topologies against every supplied CN and JP map.
const CLASS_PARENTS = [
  0,1,2,3,4,5,6,7,8,9,10,11,8,13,14,6,16,17,3,19,20,21,22,23,24,25,23,27,21,29,30,
  0,32,33,34,35,36,37,38,39,40,41,42,39,44,45,37,47,48,34,50,51,52,53,54,55,56,54,58,52,60,61,
];
const GRAND_PARENTS = [0,1,2,2,0,5,6,6,0,9,10,10,0,13,14,14];

// If this sign is missing, *all* its descendants must also be missing.
// Never apply a fraction of every buff when only the total is known.
function guaranteedAt(parents) {
  const size = Array(parents.length + 1).fill(1);
  for (let id=parents.length; id>0; id--) size[parents[id-1]]+=size[id];
  return size.map((n)=>parents.length+1-n);
}
const CLASS_AT=guaranteedAt(CLASS_PARENTS), GRAND_AT=guaranteedAt(GRAND_PARENTS);
const count=(n,max)=>Number.isSafeInteger(n) && n>=0 && n<=max ? n : null;

export function observedSupport(job,data,name) {
  const ref=job.supportSettings, owner=ref?.boardOwner;
  return ref?.observed===true && owner?.name===name && positive(owner?.id) &&
    data.servants?.[name]?.id===owner.id && job.supports.length===1 && job.supports[0]===name ? ref : null;
}

// A support always has its own board object, even with no readable data.
// An empty stats array also prevents classStat falling back to our account
// or to a maximum class-wide bond total. The listing only proves type 1.
export function supportBoard(data,svt,ref) {
  const board={squares:[],grand:[],stats:[]};
  const id=svt?.classId;
  const c=count(ref?.classScore,62), g=count(ref?.grandScore,16);
  const active=ref?.grand===true && !!data.quest?.grandBoard;
  const result={board,classScore:0,grandScore:0,individual:false};
  if (!positive(id) || !ref || !Array.isArray(data.boards)) return result;
  const bases=data.boards.filter(b=>!b?.parent && containsClass(b,id));
  if (bases.length!==1 || !positive(bases[0].id)) return result;
  const base=bases[0];
  const ordinary=squareIds(base,57);
  if (!ordinary || ordinary.length!==57 || ordinary.some(x=>x>62 || [15,19,46,50,62].includes(x))) return result;
  const confirmed=(ids,minimums,score,key)=>{
    const supplied=ref.board?.[key];
    const known=Array.isArray(supplied) && supplied.length<=(score ?? ids.length) &&
      supplied.every(x=>ids.includes(x)) && new Set(supplied).size===supplied.length ? supplied : [];
    return ids.filter(x=>{
      if (score!=null && score>=minimums[x]) return true;
      if (!known.includes(x)) return false;
      // The list cannot re-verify one person's choice of signs on re-entry.
      result.individual=true;
      return true;
    });
  };
  board.squares=confirmed(ordinary,CLASS_AT,c,'squares');
  if (board.squares.length) result.classScore=c ?? 0;
  if (!active) return result;
  const children=data.boards.filter(b=>b?.parent===base.id);
  if (children.length!==1 || !containsClass(children[0],10000+id)) return result;
  const grand=squareIds(children[0],16);
  if (!grand || grand.length!==16 || grand.some(x=>x>16)) return result;
  board.grand=confirmed(grand,GRAND_AT,g,'grand');
  if (board.grand.length) {
    result.grandScore=g ?? 0;
    if (c) {
      result.classScore=c;
      board.stats=[[id,1,c]];
    }
  }
  return result;
}

// A pillar damage bonus proves a minimum personal bond tier only when
// *this* servant's own table has a unique matching always-on field effect.
export function pillarBonus(svt,ref) {
  const n=ref?.attackBonus;
  if (![20,40,60,75,90,100].includes(n) || ref.pillarBondFloor!==ref.bond ||
      !Number.isInteger(ref.bond) || ref.bond<5 || ref.bond>10) return 0;
  const tiers=new Set((svt?.extras ?? []).filter(s=>s.when?.event===80593 &&
    s.functions?.some(f=>f.qtvals?.includes(94000180) && f.buff?.type==='upDamage' &&
      f.svals?.some(v=>v.Rate===1000 && v.Value===n*10))).map(s=>s.when.bond));
  return tiers.size===1 && tiers.has(ref.bond) ? n : 0;
}

export function fullSupportBoard(data, svt) {
  const id = svt?.classId;
  const boards = data?.boards;
  if (!positive(id) || !Array.isArray(boards)) return null;
  const restrictions = data.quest?.restrictions ?? [];
  if (!Array.isArray(restrictions) || restrictions.some((r) => r?.type === 'individuality' &&
    (r.range !== 'equal' || !Array.isArray(r.vals) || !Array.isArray(svt.traits) ||
     !r.vals.some((v) => svt.traits.includes(v))))) return null;
  const matches = boards.filter((b) => containsClass(b, id));
  const base = matches[0];
  if (matches.length !== 1 || base.parent || !positive(base.id)) return null;
  const squares = squareIds(base, 57);
  if (!squares) return null;
  if (!data.quest?.grandBoard) return { squares, grand: [], stats: [] };

  const children = boards.filter((b) => b?.parent === base.id);
  const child = children[0];
  // Extra classes share a parent. Verify the specific Grand class as well.
  if (children.length !== 1 || !containsClass(child, 10000 + id)) return null;
  const grand = squareIds(child, 16);
  if (!grand) return null;

  // Read the actual growth caps. Type 1 counts the whole board (62,
  // including non-skill squares). Type 2 adds bonds across a class group
  // (200 or 100 for Extra). Supply that group total once, independently
  // of the borrowed servant's personal bond and the player's own stats.
  const caps = [0, 0, 0];
  for (const sq of child.squares) for (const f of sq.skill.functions) {
    if (!Array.isArray(f?.svals)) return null;
    for (const v of f.svals) {
      const type = v?.CondParamRangeType;
      if (v?.CondParamAddType) return null;
      if (!type) continue;
      const ids = v.CondParamRangeTargetId;
      if (!positive(v.CondParamRangeMaxCount) || !Array.isArray(ids) ||
          !(type === 1 ? ids.length === 1 && containsClass(base, ids[0]) : type === 2 && ids.includes(id))) return null;
      caps[type] = Math.max(caps[type], v.CondParamRangeMaxCount);
    }
  }
  if (!caps[1] || !caps[2]) return null;
  return { squares, grand, stats: [[id, 1, caps[1]], [id, 2, caps[2]]] };
}
