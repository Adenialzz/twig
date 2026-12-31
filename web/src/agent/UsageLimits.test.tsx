import {afterEach,expect,it} from 'vitest';
import {cleanup,render,screen} from '@testing-library/react';
import {UsageLimits} from './UsageLimits';
afterEach(cleanup);
it('shows remaining account quota, actual periods, zero and reset time',()=>{
  render(<UsageLimits limits={{codex:{primary:{usedPercent:25,windowDurationMins:300,resetsAt:1900000000},secondary:{usedPercent:100,windowDurationMins:10080}}}}/>);
  expect(screen.getByText('5 小时 剩余 75%').title).toContain('重置');
  expect(screen.getByText('每周 剩余 0%').className).toContain('low');
});
it('distinguishes multiple buckets and does not invent quota for missing windows',()=>{
  const view=render(<UsageLimits limits={{codex:{primary:{usedPercent:120,windowDurationMins:15}},other:{limitName:'Other',primary:{usedPercent:12,windowDurationMins:60}}}}/>);
  expect(screen.getByText('codex · 15 分钟 剩余 0%')).toBeTruthy();
  expect(screen.getByText('Other · 1 小时 剩余 88%')).toBeTruthy();
  view.rerender(<UsageLimits limits={{codex:{primary:null,secondary:null}}} error="暂时失败"/>);
  expect(screen.getByText('额度暂不可用').title).toBe('暂时失败');
  expect(screen.queryByText(/100%/)).toBeNull();
});
