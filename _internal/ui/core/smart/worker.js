import { solve } from './solver.js';

self.onmessage = ({ data: { job, data } }) => {
  try {
    const result = solve(job, data, (progress) => self.postMessage({ progress }));
    self.postMessage({ result });
  } catch {
    self.postMessage({ error: '关卡战斗数据不完整或与当前关卡不符，请更新后重试。' });
  }
};
