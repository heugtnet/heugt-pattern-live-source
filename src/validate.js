// 投稿コードを別スレッドで試しに評価し、重すぎないかを確かめる。
//
// 評価器 (evaluate.js) は任意のコードを実行しないが、.fast(1e9) のように正当でも
// クエリが爆発するパターンは書ける。本番の描画ループは止まると配信が途切れるので、
// 採用前に worker_threads で数サイクル分クエリし、時間・メモリ・イベント数の上限で弾く。
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';

export const VALIDATE_LIMITS = {
  timeoutMs: 3000,
  memoryMb: 128,
  cycles: 16,
  hapsPerCycle: 96,
};

if (!isMainThread && workerData?.validate) {
  const { evaluate } = await import('./evaluate.js');
  const { code, cycles, hapsPerCycle } = workerData;
  // Strudel はクエリ中の例外を握りつぶして console.log に "[query] error: ..." と出すだけなので、
  // ここで拾って不採用にする
  // エラーでないメッセージ (未知の和音名など) は警告として返す
  let swallowed = null;
  const warnings = new Set();
  console.log = (...a) => {
    const msg = String(a[0]).replace(/^%c/, '');
    const m = msg.match(/^\[\w+\] error: (.*)$/);
    if (m) swallowed ??= m[1];
    else if (/^\[\w+\]/.test(msg) && warnings.size < 10) warnings.add(msg);
  };
  try {
    const { pattern, cps } = evaluate(code);
    const sounds = new Set();
    let maxHaps = 0;
    for (let c = 0; c < cycles; c++) {
      const haps = pattern.queryArc(c, c + 1).filter((h) => h.hasOnset());
      maxHaps = Math.max(maxHaps, haps.length);
      if (swallowed) throw new Error(`Error while evaluating the pattern: ${swallowed}`);
      if (haps.length > hapsPerCycle) {
        throw new Error(`Too many events (${haps.length} in one cycle, max ${hapsPerCycle})`);
      }
      for (const h of haps) {
        if (h.value && typeof h.value === 'object' && typeof h.value.s === 'string') sounds.add(h.value.s);
      }
    }
    parentPort.postMessage({ ok: true, cps, maxHaps, sounds: [...sounds], warnings: [...warnings] });
  } catch (e) {
    parentPort.postMessage({ ok: false, error: e.message });
  }
}

/** 結果は { ok: true, cps, maxHaps, sounds, warnings } か { ok: false, error } */
export function validate(code, limits = VALIDATE_LIMITS) {
  return new Promise((resolve) => {
    const worker = new Worker(new URL(import.meta.url), {
      workerData: { validate: true, code, cycles: limits.cycles, hapsPerCycle: limits.hapsPerCycle },
      resourceLimits: { maxOldGenerationSizeMb: limits.memoryMb },
      stdout: true, // Strudel の起動ログを捨てる
      stderr: true,
    });
    let done = false;
    const finish = (r) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      worker.terminate();
      resolve(r);
    };
    const timer = setTimeout(() => finish({ ok: false, error: `Evaluation did not finish within ${limits.timeoutMs}ms` }), limits.timeoutMs);
    worker.on('message', finish);
    worker.on('error', (e) => finish({ ok: false, error: e.code === 'ERR_WORKER_OUT_OF_MEMORY' ? 'Used too much memory' : e.message }));
    worker.on('exit', () => finish({ ok: false, error: 'Evaluation stopped unexpectedly' }));
  });
}
