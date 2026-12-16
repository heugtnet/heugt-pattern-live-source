import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluate } from '../src/evaluate.js';
import { validate } from '../src/validate.js';

const notes = (code, c = 0) => evaluate(code).pattern.queryArc(c, c + 1)
  .sort((a, b) => a.whole.begin.valueOf() - b.whole.begin.valueOf())
  .map((h) => h.value);

test('Strudel の書き方がそのまま通る', () => {
  assert.equal(notes(`note("c3 [e3 g3]*2").s("sawtooth")`).length, 5);
  assert.equal(notes(`n("0 .. 7".add("<0 2>")).scale("D:dorian")`, 1)[0].note, 'F3');
  assert.equal(notes(`n("0 2").firstOf(2, x => x.rev())`, 0)[0].n, 2);
  assert.equal(notes(`n("0 2").firstOf(2, x => x.rev())`, 1)[0].n, 0);
  assert.equal(notes(`stack(s("bd"), note('c'))`).length, 2);
  assert.equal(evaluate(`setcpm(120/4)\n$: s("bd")`).cps, 0.5);
});

test('$: は重ね、_$: はミュート', () => {
  assert.equal(notes(`$: s("bd")\n$: s("hh*2")\n_$: s("sd*8")`).length, 3);
});

test('パターンの外には届かない', () => {
  const bad = [
    `process.exit(1)`,
    `require('child_process')`,
    `s("bd").constructor.constructor("return process")()`,
    `s("bd")["constructor"]`,
    `s("bd").add.constructor`,
    `s("bd").add.in(1)`,
    `globalThis`,
    `this`,
    `import("fs")`,
    `x = 1`,
    `let a = 1`,
    `while (true) {}`,
    `(() => { for (;;); })()`,
    `s("bd").fmap(v => process)`,
    `note("c").add(process)`,
    `s(\`\${process}\`)`,
    `s("bd").p()`,
    `new Function("return 1")`,
    `s("bd").__proto__`,
    `[].constructor`,
    `"c".constructor`,
  ];
  for (const code of bad) assert.throws(() => evaluate(code), { name: 'EvalError' }, code);
});

test('重いパターンは検査で弾く', async () => {
  assert.equal((await validate(`s("hh").fast(1e9)`)).ok, false);
  assert.equal((await validate(`s("hh*16").fast(100)`)).ok, false);
  assert.equal((await validate(`n("0 1".add("x"))`)).ok, false); // Strudel が握りつぶすエラー
  assert.equal((await validate(`s("bd sd")`)).ok, true);
});
