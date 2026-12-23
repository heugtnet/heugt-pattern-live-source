export const SR = 48000;
const gcd = (a, b) => (b ? gcd(b, a % b) : a);

export const LOOP_DEFAULTS = {
  fps: 30,
  minSeconds: 30,
  maxSeconds: 90,
  prerollSeconds: 4,
  cps: 0.5,
};

/** ループの長さを決める: { cycles, seconds, cps } */
export function loopLength(cps, fps, { minSeconds, maxSeconds }) {
  // Strudel のパターンは 4 や 8 サイクルで一巡するものが多いので、長さに収まるなら 4 の倍数、
  // 次に 2 の倍数のサイクル数にする (和音進行などがループの途中で切れないように)
  const shortest = Math.max(1, Math.ceil(minSeconds * cps - 1e-9));
  let cycles = [4, 2, 1].map((m) => Math.ceil(shortest / m) * m).find((n) => n / cps <= maxSeconds);
  if (cycles === undefined) cycles = Math.max(1, Math.floor(maxSeconds * cps));
  // 1/fps 秒と 1024/48000 (= 8/375) 秒の最小公倍数 = 8 / gcd(fps, 375) 秒
  if (!Number.isInteger(fps) || SR % fps) throw new Error(`fps (${fps}) は 48000 を割り切る整数にしてください`);
  const grid = 8 / gcd(fps, 375);
  const seconds = Math.max(grid, Math.round(cycles / cps / grid) * grid);
  return { cycles, seconds, cps: cycles / seconds };
}
