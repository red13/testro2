import { describe, it, expect } from 'vitest'
import { VirtualEngine } from './engine'
import { stubBehaviors } from './stub'
import { createConnection, createDeviceNode, type SimConfig, type SimEvent, type StubRule } from '../../src/shared/model'

// 外部のノードのスタブ（#111）をエンジンで動かす

const utf8 = (s: string) => new TextEncoder().encode(s)
const text = (b: Uint8Array) => new TextDecoder().decode(b)

/** zone（テスト対象）— door（外部・スタブ）、zone — other（外部） */
const system = (stub: (ids: { zone: string; other: string }) => StubRule[]) => {
  const zone = createDeviceNode({ name: 'Zone', x: 0, y: 0, role: 'target' })
  const other = createDeviceNode({ name: 'Other', x: 0, y: 0, role: 'external' })
  const door = createDeviceNode({ name: 'Door', x: 0, y: 0, role: 'external',
    device: { stub: stub({ zone: zone.id, other: other.id }) } })
  const config: SimConfig = JSON.parse(JSON.stringify({ nodes: [zone, door, other], connections: [createConnection(zone.id, door.id), createConnection(zone.id, other.id)] }))
  const engine = new VirtualEngine(config, stubBehaviors(config))
  const events: SimEvent[] = []
  engine.on('event', e => events.push(e))
  /** door が送ったもの（vt 宛先 内容） */
  const sentByDoor = () => events.filter(e => e.type === 'sent' && e.from === door.id)
    .map(e => (e.type === 'sent' ? `${e.vt} ${e.to === zone.id ? 'Zone' : e.to} ${text(e.bytes)}` : ''))
  return { engine, events, zone: zone.id, door: door.id, other: other.id, sentByDoor }
}

describe('スタブ：受信したら応答', () => {
  it('条件に合う受信に、受けた時刻のうちに送信元へ返す（json は書いた部分だけ比べる）', async () => {
    const s = system(() => [{ type: 'reply', when: { json: { cmd: 'unlock' } }, reply: { json: { status: 'unlocked' } } }])
    s.engine.inject(s.zone, s.door, utf8('{"cmd":"unlock","seq":1}'))
    s.engine.inject(s.zone, s.door, utf8('{"cmd":"lock"}'))
    await s.engine.runUntil(0)
    expect(s.sentByDoor()).toEqual(['0 Zone {"status":"unlocked"}'])
  })

  it('合うルールが複数あれば、上にあるもの1つだけが返す。送信元を指定できる', async () => {
    const s = system(ids => [
      { type: 'reply', from: ids.other, reply: { text: 'from-other' } },
      { type: 'reply', when: { bytes: '01 **' }, reply: { text: 'first' } },
      { type: 'reply', reply: { text: 'second' } },
    ])
    s.engine.inject(s.zone, s.door, Uint8Array.from([1, 9]))
    s.engine.inject(s.zone, s.door, utf8('x'))
    await s.engine.runUntil(0)
    expect(s.sentByDoor()).toEqual(['0 Zone first', '0 Zone second'])
  })
})

describe('スタブ：周期送信', () => {
  it('周期ごとに宛先へ送る（最初は周期の時刻）', async () => {
    const s = system(ids => [{ type: 'every', periodMs: 100, to: ids.zone, send: { text: 'off' } }])
    await s.engine.runUntil(350)
    expect(s.sentByDoor()).toEqual(['100 Zone off', '200 Zone off', '300 Zone off'])
  })

  it('つながっていない宛先へは送れず、エラーとして通知して続ける', async () => {
    const s = system(ids => [{ type: 'every', periodMs: 100, to: ids.other, send: { text: 'x' } }])
    await s.engine.runUntil(100)
    expect(s.events.filter(e => e.type === 'error').map(e => (e.type === 'error' ? e.message : '')))
      .toEqual(['Door から Other へのコネクションがありません'])
  })
})

describe('受信したら送信（#122）', () => {
  it('条件に合ったルールはすべて、受けた時刻のうちに宛先へ送る。送るデータを省略すると転送', async () => {
    const s = system(ids => [
      { type: 'send', when: { text: 'door=unlock' }, to: ids.zone, send: { text: 'unlock' } },
      { type: 'send', from: ids.zone, to: ids.zone },
      { type: 'send', from: ids.other, to: ids.zone, send: { text: 'never' } },
    ])
    s.engine.inject(s.zone, s.door, utf8('door=unlock'))
    s.engine.inject(s.zone, s.door, utf8('lamp=on'))
    await s.engine.runUntil(0)
    expect(s.sentByDoor()).toEqual([
      '0 Zone unlock', '0 Zone door=unlock', // 1つ目の受信：2つのルールが合う（上から順に）
      '0 Zone lamp=on', // 2つ目の受信：転送だけ
    ])
  })

  it('応答と送信が混ざっていても、ルールの並び順に送る。応答は最初の1つだけ', async () => {
    const s = system(ids => [
      { type: 'send', to: ids.zone, send: { text: 'a' } },
      { type: 'reply', reply: { text: 'r1' } },
      { type: 'reply', reply: { text: 'r2' } },
      { type: 'send', to: ids.zone, send: { text: 'b' } },
    ])
    s.engine.inject(s.zone, s.door, utf8('x'))
    await s.engine.runUntil(0)
    expect(s.sentByDoor()).toEqual(['0 Zone a', '0 Zone r1', '0 Zone b'])
  })
})

describe('stubBehaviors', () => {
  it('ルールのないノードと、ライブラリを紐付けたテスト対象のノードには振る舞いを付けない', () => {
    const s = system(() => [])
    const config: SimConfig = { nodes: [createDeviceNode({ name: 'T', x: 0, y: 0, role: 'target' })], connections: [] }
    config.nodes[0].device.stub = [{ type: 'reply', reply: { text: 'x' } }]
    config.nodes[0].device.library = { path: 'lib/a.a' }
    expect(Object.keys(stubBehaviors(config))).toEqual([])
    expect(s.sentByDoor()).toEqual([])
  })

  it('テスト対象のノードにルールを設定すると、モデルとして動く（#122）', async () => {
    const model = createDeviceNode({ name: 'Gw', x: 0, y: 0, role: 'target' })
    const ctrl = createDeviceNode({ name: 'Ctrl', x: 0, y: 0, role: 'external' })
    model.device.stub = [{ type: 'reply', when: { text: 'PING' }, reply: { text: 'PONG' } }]
    const config: SimConfig = JSON.parse(JSON.stringify({ nodes: [model, ctrl], connections: [createConnection(model.id, ctrl.id)] }))
    expect(Object.keys(stubBehaviors(config))).toEqual([model.id])
    const engine = new VirtualEngine(config, stubBehaviors(config))
    const got: string[] = []
    engine.on('event', e => { if (e.type === 'sent' && e.from === model.id) got.push(text(e.bytes)) })
    engine.inject(ctrl.id, model.id, utf8('PING'))
    await engine.runUntil(0)
    expect(got).toEqual(['PONG'])
  })
})
