// heugt.net の投稿キュー (heugt-web の functions/api/live/[action].js) との通信。
// VM からのポーリングだけで動く (VM のポートは開けない)。
//
// 投稿の状態: queued → taken (書き出し中) → ready (書き出し済み、放送待ち) → playing → done
//             どこかで不採用なら rejected (理由付き)
export class QueueApi {
  constructor({ baseUrl, token }) {
    this.baseUrl = baseUrl.replace(/\/$/, '');
    this.token = token;
  }

  async call(action, body) {
    const res = await fetch(`${this.baseUrl}/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${this.token}` },
      body: JSON.stringify(body ?? {}),
      signal: AbortSignal.timeout(15_000),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.ok) throw new Error(`${action}: HTTP ${res.status} ${data.error ?? ''}`.trim());
    return data;
  }

  /** claim が true ならいちばん古い待ちを取り出す。false なら生存通知だけ。{ item, queued } */
  next(claim) {
    return this.call('next', { claim });
  }

  /** status: 'ready' | 'playing' | 'rejected' */
  report(id, status, error) {
    return this.call('report', { id, status, error });
  }

  /** 起動時に、前回の途中 (書き出し中・放送待ち) を待ちに戻し、放送中を終わりにする */
  reset() {
    return this.call('reset');
  }
}
