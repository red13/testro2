import type { SimConfig, StubReplyRule } from '../../src/shared/model'
import { type DataSpec, encodeData, matchData } from '../../src/shared/scenario'
import type { NodeBehavior } from './engine'

/** スタブ（#111）を設定した外部のノード */
export const stubNodes = (config: SimConfig) =>
  config.nodes.filter(n => n.role === 'external' && (n.device.stub?.length ?? 0) > 0)

/**
 * 外部のノードのスタブを、エンジンの振る舞いにする（ノードID → 振る舞い）。
 * - 受信したら応答：上から順に調べ、送信元と受信の条件に合った最初のルールだけが、受けた時刻のうちに送信元へ返す
 * - 周期送信：仮想時間 0 から数えて、周期ごとに宛先へ送る（最初は周期の時刻）
 * testro2 の中で動かすので、ビルドやプロセスは使わない。同じシナリオなら毎回同じ結果になる
 */
export const stubBehaviors = (config: SimConfig): Record<string, NodeBehavior> => {
  const behaviors: Record<string, NodeBehavior> = {}
  for (const node of stubNodes(config)) {
    const rules = node.device.stub!
    const replies = rules.filter((r): r is StubReplyRule => r.type === 'reply')
    const everys = rules.filter(r => r.type === 'every')
    behaviors[node.id] = {
      start(ctx) {
        for (const e of everys) ctx.every(e.periodMs, () => ctx.send(e.to, encodeData(e.send as DataSpec)))
      },
      receive(ctx, message) {
        const hit = replies.find(r => (r.from === undefined || r.from === message.from) &&
          (r.when === undefined || matchData(r.when as DataSpec, message.bytes)))
        if (hit) ctx.send(message.from, encodeData(hit.reply as DataSpec))
      },
    }
  }
  return behaviors
}
