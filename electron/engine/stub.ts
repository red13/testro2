import type { DeviceNode, SimConfig } from '../../src/shared/model'
import { type DataSpec, encodeData, matchData } from '../../src/shared/scenario'
import type { NodeBehavior } from './engine'

/**
 * コードを書かずに登録した動作のルールで動かすノード。
 * - 外部のノードのスタブ（#111）
 * - テスト対象のノードのモデル（#122）。ライブラリを紐付けたノードは、ライブラリで動かす（ルールは使わない）
 */
export const stubNodes = (config: SimConfig): DeviceNode[] =>
  config.nodes.filter(n => (n.device.stub?.length ?? 0) > 0 && !(n.role === 'target' && n.device.library))

/**
 * ルールを、エンジンの振る舞いにする（ノードID → 振る舞い）。
 * - 受信したら応答：上から順に調べ、送信元と受信の条件に合った最初のルールだけが、受けた時刻のうちに送信元へ返す
 * - 受信したら送信（#122）：送信元と受信の条件に合ったルールは**すべて**、受けた時刻のうちに宛先へ送る。
 *   送るデータを省略したルールは、受け取ったデータをそのまま送る（転送）
 * - 受信したときの送信は、ルールの並び順に行う（応答と送信が混ざっていても、上から順）
 * - 周期送信：仮想時間 0 から数えて、周期ごとに宛先へ送る（最初は周期の時刻）
 * testro2 の中で動かすので、ビルドやプロセスは使わない。同じシナリオなら毎回同じ結果になる
 */
export const stubBehaviors = (config: SimConfig): Record<string, NodeBehavior> => {
  const behaviors: Record<string, NodeBehavior> = {}
  for (const node of stubNodes(config)) {
    const rules = node.device.stub!
    const everys = rules.filter(r => r.type === 'every')
    behaviors[node.id] = {
      start(ctx) {
        for (const e of everys) ctx.every(e.periodMs, () => ctx.send(e.to, encodeData(e.send as DataSpec)))
      },
      receive(ctx, message) {
        let replied = false
        for (const r of rules) {
          if (r.type === 'every') continue
          if (r.from !== undefined && r.from !== message.from) continue
          if (r.when !== undefined && !matchData(r.when as DataSpec, message.bytes)) continue
          if (r.type === 'reply') {
            if (replied) continue
            replied = true
            ctx.send(message.from, encodeData(r.reply as DataSpec))
          } else {
            ctx.send(r.to, r.send ? encodeData(r.send as DataSpec) : message.bytes)
          }
        }
      },
    }
  }
  return behaviors
}
