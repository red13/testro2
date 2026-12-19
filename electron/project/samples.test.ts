import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { type Architecture, createDefaultArchitecture } from '../../src/shared/model'
import { formatIssue, validateScenario } from '../../src/shared/scenario'
import { VirtualEngine, type NodeBehavior, type NodeContext } from '../engine/engine'
import { runScenario } from '../sim/scenarioRunner'
import { parseScenarioText } from './scenarios'

// サンプルのシナリオ（samples/zonal/scenarios）が、新しいプロジェクトの構成（ゾーン型、#64）で
// 誤りなく読めることを確かめる。既定の構成のノード名・役割・コネクションを変えたときに、サンプルが壊れないように

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../samples/zonal/scenarios')
const files = fs.readdirSync(dir).filter(f => f.endsWith('.yaml')).sort()

describe('サンプルのシナリオ（samples/zonal）', () => {
  it('4つのシナリオがある', () => {
    expect(files).toEqual(['diag_version.yaml', 'door_unlock.yaml', 'lamp_on.yaml', 'unknown_data.yaml'])
  })

  it('既定の構成（ゾーン型）で、すべて誤りなく読める', () => {
    const architecture = createDefaultArchitecture()
    for (const file of files) {
      const { scenario, issues } = parseScenarioText(fs.readFileSync(path.join(dir, file), 'utf8'), architecture)
      expect(issues.map(i => `${file}: ${formatIssue(i)}`)).toEqual([])
      expect(scenario?.req.length).toBeGreaterThan(0)
    }
  })

  it('id が重ならない', () => {
    const ids = files.map(f => parseScenarioText(fs.readFileSync(path.join(dir, f), 'utf8'), createDefaultArchitecture()).scenario?.id)
    expect(new Set(ids).size).toBe(files.length)
  })
})

// ---- サンプルのシナリオが、バグを見逃さないこと（#90） ----
// testro2-library-sample の cgw・zone_front・zone_rear と同じ動きを JavaScript で書き、
// 正しい動きでは成功し、バグ入りの動きでは失敗することを確かめる（ライブラリは別リポジトリなので、ここでは C を使わない）

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes)
const utf8 = (s: string) => new TextEncoder().encode(s)

/** ゾーン型の3つのテスト対象の動き。buggyFront なら、不明なデータでも Lamp に on を送ってしまう（#90 の再現） */
const zonalBehaviors = (arch: Architecture, buggyFront = false): Record<string, NodeBehavior> => {
  const id = (name: string) => arch.nodes.find(n => n.name === name)!.id
  const name = (nodeId: string) => arch.nodes.find(n => n.id === nodeId)?.name
  const reply = (ctx: NodeContext, to: string, data: string) => ctx.send(to, utf8(data))
  return {
    [id('ZoneFront')]: {
      receive(ctx, m) {
        const t = text(m.bytes)
        if (t.startsWith('error=')) return
        const from = name(m.from)
        if (from === 'Switch' && (t === 'lamp=on' || t === 'lamp=off')) return reply(ctx, id('Lamp'), t.slice(5))
        if (from === 'Switch' && (t === 'door=lock' || t === 'door=unlock')) return reply(ctx, id('CGW'), t)
        if (buggyFront) reply(ctx, id('Lamp'), 'on')
        reply(ctx, m.from, 'error=unknown')
      },
    },
    [id('CGW')]: {
      receive(ctx, m) {
        const t = text(m.bytes)
        if (t.startsWith('error=')) return
        const from = name(m.from)
        if (from === 'ZoneFront' && (t === 'door=lock' || t === 'door=unlock')) return reply(ctx, id('ZoneRear'), t)
        if (from === 'Tester' && t === 'diag=version') return reply(ctx, m.from, 'version=1.0.0')
        reply(ctx, m.from, 'error=unknown')
      },
    },
    [id('ZoneRear')]: {
      receive(ctx, m) {
        const t = text(m.bytes)
        if (t.startsWith('error=')) return
        if (name(m.from) === 'CGW' && (t === 'door=lock' || t === 'door=unlock')) return reply(ctx, id('DoorLock'), t.slice(5))
        reply(ctx, m.from, 'error=unknown')
      },
    },
  }
}

const runSample = async (file: string, buggyFront = false) => {
  const arch = createDefaultArchitecture()
  const { scenario } = parseScenarioText(fs.readFileSync(path.join(dir, file), 'utf8'), arch)
  return runScenario(new VirtualEngine(arch, zonalBehaviors(arch, buggyFront)), arch, scenario!, { file, logFile: null })
}

describe('サンプルのシナリオの実行（#90）', () => {
  it('サンプルライブラリと同じ動きなら、すべて成功する', async () => {
    for (const file of files) expect([file, (await runSample(file)).outcome]).toEqual([file, 'passed'])
  })

  it('不明なデータでも Lamp に送ってしまうバグは、unknown_data.yaml で見つかる（expect_none を expect より前に書いているため）', async () => {
    const result = await runSample('unknown_data.yaml', true)
    expect(result.outcome).toBe('failed')
    const failed = result.steps.find(s => s.status === 'failed')!
    expect(failed.label).toBe('expect_none → Lamp')
    expect(failed.actual?.map(m => `${m.from} → ${m.to} ${text(Uint8Array.from(m.bytes))}`)).toEqual(['ZoneFront → Lamp on'])
  })

  it('expect の後に expect_none を書くと、先に届いた受信を見逃す（#90 の再現。サンプルではこう書かない）', async () => {
    const arch = createDefaultArchitecture()
    const { scenario } = validateScenario({
      version: 1, id: 'x', name: 'x', req: [],
      when: [{ send: { from: 'Switch', to: 'ZoneFront', text: 'wiper=on' } }],
      then: [{ expect: { from: 'ZoneFront', to: 'Switch', text: 'error=unknown' } }, { expect_none: { to: 'Lamp' } }],
    }, arch)
    const result = await runScenario(new VirtualEngine(arch, zonalBehaviors(arch, true)), arch, scenario!, { file: 'x.yaml', logFile: null })
    expect(result.outcome).toBe('passed')
  })
})
