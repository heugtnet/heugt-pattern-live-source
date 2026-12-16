import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluate } from '../src/evaluate.js';
import { Scheduler } from '../src/scheduler.js';

const run = (sched, seconds, fps, onFrame) => {
  const out = [];
  for (let k = 0; k < seconds * fps; k++) {
    onFrame?.(k);
    out.push(...sched.step(k / fps, (k + 1) / fps));
  }
  return out;
};

test('まとめて問い合わせても、直接問い合わせたのと同じ音が出る', () => {
  for (const code of [
    `s("bd ~ [~ bd] ~, ~ sd, hh*8")`,
    `n("0 .. 7".add("<0 2 -2 3>")).scale("D:dorian").fast("<1 1.5>")`,
    `note("c e g").euclid(5, 8).off(1/3, x => x.add(note(7)))`,
  ]) {
    const { pattern } = evaluate(code);
    const s = new Scheduler({ cps: 0.5 });
    s.queue(pattern, undefined, code);
    const got = run(s, 20, 24).map((e) => e.cycle.toFixed(6));
    const want = pattern.queryArc(0, 10).filter((h) => h.hasOnset())
      .map((h) => h.whole.begin.valueOf()).sort((a, b) => a - b).map((c) => c.toFixed(6));
    assert.deepEqual(got, want, code);
  }
});

test('差し替えはサイクル境界で起き、境界上の音は新しいパターンから出る', () => {
  const a = evaluate(`s("bd*4")`).pattern;
  const b = evaluate(`s("hh*2")`).pattern;
  const s = new Scheduler({ cps: 0.5 });
  s.queue(a, undefined, 'a');
  const evs = run(s, 8, 24, (k) => { if (k === 30) s.queue(b, undefined, 'b'); });
  // 1.25 秒 (サイクル 0.625) で予約 → サイクル 1 から hh
  assert.deepEqual(evs.filter((e) => e.cycle < 1).map((e) => e.s), ['bd', 'bd', 'bd', 'bd']);
  assert.deepEqual(evs.filter((e) => e.cycle >= 1).map((e) => e.s), ['hh', 'hh', 'hh', 'hh', 'hh', 'hh']);
});
