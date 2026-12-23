import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EvalError } from '../src/evaluate.js';
import { loopLength } from '../src/loop.js';
import { renderPreview } from '../src/preview.js';

test('配信と同じ長さのステレオ PCM を作り、再試聴でもドラムの波形が一致する', () => {
  const code = 'setcpm(36)\n$: s("bd ~ sd ~, hh*8")\n$: note("c3 e3").s("triangle").room(.4)';
  const options = { minSeconds: 3, maxSeconds: 4 };
  const { pcm, sampleRate, seconds, cycles, cps } = renderPreview(code, options);
  assert.deepEqual({ seconds, cycles, cps }, loopLength(0.6, 30, options));
  assert.equal(sampleRate, 48000);
  assert.ok(pcm instanceof Int16Array);
  assert.equal(pcm.length, Math.round(seconds * sampleRate) * 2);
  assert.ok(pcm.some(Boolean));
  assert.deepEqual(renderPreview(code, options).pcm, pcm);
});

test('助走を除き、同時発音を含む各サイクルの最大音数と合計を返す', () => {
  const result = renderPreview('s("bd, <~ hh*3>")', { minSeconds: 4, maxSeconds: 4 });
  assert.equal(result.cycles, 2);
  assert.equal(result.notesPerCycle, 4);
  assert.equal(result.totalNotes, 5);
});

test('許可リスト外の構文は評価エラーをそのまま返す', () => {
  assert.throws(() => renderPreview('while (true) {}'), EvalError);
});
