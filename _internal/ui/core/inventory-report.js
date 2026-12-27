// Report a past checkpoint only. A count is never authority to restart a task.
const titles = new Map([
  ['box', '仓库或养成操作待核对'],
  ['box.paused', '从者满仓，已按战后设置暂停'],
  ['box.budget', '满仓养成已暂停，种火或圣杯的每日额度不足'],
  ['box.enhanceTimeout', '强化入口重试 3 次后仍未打开'],
]);

export function inventoryPaused(row) {
  return ['box.paused','box.budget'].includes(row?.ended) && ['failed','stopped'].includes(row.status);
}

export function inventoryReport(row) {
  const title = titles.get(row?.ended);
  if (!title || !['failed','stopped'].includes(row.status)) return null;
  const { held, limit } = row.inventory ?? {};
  const space = Number.isSafeInteger(held) && Number.isSafeInteger(limit) && limit >= 100 && held >= limit && held <= 9999
    ? `当时持有 ${held}/${limit}，至少需腾出 ${held-limit+1} 格。`
    : '';
  const capacity = row.ended === 'box.budget'
    ? '当前这批未提交。请先核对当天的养成记录和仓库空位。' + space
    : space || '请在游戏里核对仓库空位。';
  const { runs, times, remaining } = row;
  const counted = Number.isSafeInteger(runs) && runs >= 0;
  const fixed = counted && Number.isSafeInteger(times) && times > 0 && times <= 999 &&
    times >= runs && remaining === times - runs;
  const progress = fixed ? `已完成 ${runs} / ${times} 场 · 剩余 ${remaining} 场`
    : counted && times === 0 ? `已完成 ${runs} 场 · 未设总场次` : '请核对实际结算场次';
  const next = row.mode === 'queue' ? '请核对原队列、各队场次及补给，再手动出击。'
    : fixed && remaining === 0 ? '本次场次已完成，无需再次出击。'
    : fixed ? `处理后请核对队伍和补给，将${row.mode === 'rotation' ? '总' : ''}场次设为 ${remaining} 场，再手动出击。`
    : '处理后请重新核对队伍、场次和补给，再手动出击。';
  return {title, capacity, progress, next};
}

// Records are newest first. An older pause must not be shown over a newer task.
export function latestInventoryReport(summary, active, device) {
  const history = summary?.recovery;
  if (!active || active !== summary?.careAccount || !history?.ready || !Array.isArray(history.records)) return null;
  if (['running','preparing','stopping'].includes(device?.task?.status)) return null;
  const row = device ? history.records.find(r => r?.device === device.id) : history.records[0];
  return inventoryReport(row);
}
