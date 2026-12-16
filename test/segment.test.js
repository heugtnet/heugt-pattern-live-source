import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loopLength, wrapCode } from '../src/segment.js';

test('ループの長さは整数サイクルで、映像と AAC のフレームで割り切れる', () => {
  for (const cps of [0.5, 0.4, 0.15, 0.05, 1, 2.1, 0.333]) {
    for (const fps of [30, 25, 24, 20]) {
      const r = loopLength(cps, fps, { minSeconds: 30, maxSeconds: 90 });
      assert.ok(Number.isInteger(r.cycles) && r.cycles >= 1);
      const frames = r.seconds * fps;
      const samples = r.seconds * 48000;
      assert.ok(Math.abs(frames - Math.round(frames)) < 1e-6, `${cps} ${fps}: frames ${frames}`);
      assert.ok(Math.abs(samples / 1024 - Math.round(samples / 1024)) < 1e-6, `${cps} ${fps}: samples ${samples}`);
      assert.ok(Math.abs(r.cps / cps - 1) < 0.1, `${cps} ${fps}: テンポの補正が大きすぎる ${r.cps}`);
    }
  }
});

test('ループは長さが収まれば 4 の倍数のサイクルにする', () => {
  assert.equal(loopLength(0.5, 30, { minSeconds: 30, maxSeconds: 90 }).cycles, 16);
  assert.equal(loopLength(0.15, 30, { minSeconds: 30, maxSeconds: 90 }).cycles, 8);
  assert.equal(loopLength(0.4, 30, { minSeconds: 30, maxSeconds: 90 }).cycles, 12);
});

test('コードは . か空白で折り返し、行数を超えたら … で終える', () => {
  const text = wrapCode('$: note("c e g").s("sine").lpf(800).room(.5).delay(.25)', 24, 3);
  for (const line of text.split('\n')) assert.ok(line.length <= 24, line);
  assert.match(text.split('\n')[1], /^\s+\./);
  assert.equal(wrapCode('a\nb\nc\nd\ne', 40, 3).split('\n').at(-1), '…');
});
