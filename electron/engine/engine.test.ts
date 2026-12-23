import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { VirtualEngine, type NodeBehavior } from './engine'
import { LogWriter } from '../sim/logWriter'
import type { SimConfig, SimEvent } from '../../src/shared/model'

// 仮想時間の実行エンジン（#31）。同じ構成・同じ振る舞いなら毎回同じ順序・同じ結果になることを守る

const node = (id: string, name: string) =>
  ({ id, name, role: 'target' as const, x: 0, y: 0, device: { kind: 'Device', host: '127.0.0.1', port: 0 } })
const conn = (id: string, from: string, to: string) => ({ id, from, to, transport: 'tcp' as const })
const enc = (s: string) => new TextEncoder().encode(s)
const dec = (b: Uint8Array) => new TextDecoder().decode(b)

/**
 * Sensor（100ms 周期で値を送る）→ ECU（受けたら ACK を返す。250ms 周期で Controller へ状態を送る）
 */
const config: SimConfig = {
  nodes: [node('sensor', 'Sensor'), node('ecu', 'ECU'), node('ctrl', 'Controller')],
  connections: [conn('c1', 'sensor', 'ecu'), conn('c2', 'ecu', 'ctrl')],
}
const behaviors = (): Record<string, NodeBehavior> => {
  let value = 0
  let last = ''
  return {
    sensor: { start: ctx => { ctx.every(100, () => ctx.send('ecu', enc(`v=${value++}`))) } },
    ecu: {
      start: ctx => { ctx.every(250, () => ctx.send('ctrl', enc(`state=${last}`))) },
      receive: (ctx, m) => {
        last = dec(m.bytes)
        ctx.send(m.from, enc('ACK'))
      },
    },
  }
}

/** イベントを「時刻 種類 送信元→送信先 内容」の文字列にする */
const describeEvent = (e: SimEvent): string => {
  switch (e.type) {
    case 'sent':
    case 'received':
      return `${e.vt} ${e.type} ${e.from}->${e.to} ${dec(e.bytes)}`
    case 'error':
      return `${e.vt} error ${e.message}`
    default:
      return `${e.vt} ${e.type}`
  }
}

describe('VirtualEngine', () => {
  it('周期送信を含む構成を、実時間を待たずに指定した仮想時間まで実行できる', async () => {
    const engine = new VirtualEngine(config, behaviors())
    const events: SimEvent[] = []
    engine.on('event', e => events.push(e))

    const started = performance.now()
    const result = await engine.runUntil(10 * 60 * 1000) // 仮想時間 10 分
    const elapsed = performance.now() - started

    expect(result.now).toBe(600_000)
    expect(elapsed).toBeLessThan(5000)
    // Sensor 6000 回 + ACK 6000 回 + ECU→Controller 2400 回
    expect(events.filter(e => e.type === 'sent')).toHaveLength(6000 + 6000 + 2400)
    expect(events.filter(e => e.type === 'error')).toHaveLength(0)
  })

  it('処理順が決まっている（同じ時刻は予約順、受信への応答はその時刻のうちに処理）', async () => {
    const engine = new VirtualEngine(config, behaviors())
    const trace: string[] = []
    engine.on('event', e => trace.push(describeEvent(e)))
    engine.on('settled', ({ time }) => trace.push(`${time} settled`))

    await engine.runUntil(500)

    // 処理順を変えるとここが変わる（決定性の要なので、順序そのものを固定して確かめる）
    expect(trace.filter(l => /^(100|250|500) /.test(l))).toEqual([
      '100 sent sensor->ecu v=0',
      '100 received sensor->ecu v=0',
      '100 sent ecu->sensor ACK',
      '100 received ecu->sensor ACK',
      '100 settled',
      '250 sent ecu->ctrl state=v=1',
      '250 received ecu->ctrl state=v=1',
      '250 settled',
      // 500ms は Sensor（100ms 周期）と ECU（250ms 周期）が重なる。先に予約された方から処理する
      '500 sent ecu->ctrl state=v=3',
      '500 sent sensor->ecu v=4',
      '500 received ecu->ctrl state=v=3',
      '500 received sensor->ecu v=4',
      '500 sent ecu->sensor ACK',
      '500 received ecu->sensor ACK',
      '500 settled',
    ])
  })

  it('settled は時刻ごとに1回、その時刻のイベントがすべて終わってから通知される', async () => {
    const engine = new VirtualEngine(config, behaviors())
    const trace: { time: number; settled: boolean }[] = []
    engine.on('event', e => trace.push({ time: e.vt!, settled: false }))
    engine.on('settled', ({ time }) => trace.push({ time, settled: true }))

    await engine.runUntil(500)

    const settledTimes = trace.filter(t => t.settled).map(t => t.time)
    expect(settledTimes).toEqual([0, 100, 200, 250, 300, 400, 500])
    for (const time of settledTimes) {
      const index = trace.findIndex(t => t.settled && t.time === time)
      expect(trace.slice(index + 1).every(t => t.time > time)).toBe(true)
    }
  })

  it('同じ入力で2回実行すると、通信ログの内容と順序が一致する（1行目の実行日時を除く）', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'testro2-vt-'))
    const run = async (startedAt: number) => {
      const engine = new VirtualEngine(config, behaviors())
      const log = new LogWriter(dir, config, startedAt, { virtualTime: true })
      engine.on('event', e => log.event(e))
      await engine.runUntil(60_000)
      log.close(Date.now(), engine.now)
      return fs.readFileSync(log.filePath, 'utf8').trim().split('\n')
    }

    const first = await run(Date.now())
    const second = await run(Date.now() + 5000) // 別の日時に実行したことにする

    expect(first.length).toBeGreaterThan(1000)
    expect(second.slice(1)).toEqual(first.slice(1))
    expect(JSON.parse(first[0]).clock).toBe('virtual')
    expect(first[1]).toBe('{"vt":100,"type":"sent","from":"Sensor","to":"ECU","connectionId":"c1","size":3,"hex":"76 3D 30"}')
    expect(first[first.length - 1]).toBe('{"vt":60000,"type":"stop"}')
    expect(first.slice(1).every(line => !('at' in JSON.parse(line)))).toBe(true)
  })

  it('同じ時刻のうちにメッセージが無限に往復したら、検出して止める', async () => {
    const ping: SimConfig = { nodes: [node('a', 'A'), node('b', 'B')], connections: [conn('c', 'a', 'b')] }
    const engine = new VirtualEngine(ping, {
      a: { start: ctx => ctx.send('b', enc('x')), receive: (ctx, m) => ctx.send(m.from, m.bytes) },
      b: { receive: (ctx, m) => ctx.send(m.from, m.bytes) },
    }, { maxEventsPerInstant: 1000 })
    const errors: string[] = []
    engine.on('event', e => { if (e.type === 'error') errors.push(e.message) })

    await expect(engine.runUntil(10)).rejects.toThrow(/無限に往復/)
    expect(errors).toHaveLength(1)
  })

  it('コネクションのない相手への送信・振る舞いの例外は、エラーとして通知して実行を続ける', async () => {
    const cfg: SimConfig = { nodes: [node('a', 'A'), node('b', 'B'), node('z', 'Z')], connections: [conn('c', 'a', 'b')] }
    let ticks = 0
    const engine = new VirtualEngine(cfg, {
      a: {
        start: ctx => {
          ctx.send('z', enc('no route'))
          ctx.after(7, () => { throw new Error('boom') })
          ctx.every(10, () => { ticks++ })
        },
      },
    })
    const events: SimEvent[] = []
    engine.on('event', e => events.push(e))

    await engine.runUntil(50)

    expect(events.filter(e => e.type === 'error').map(e => (e as { message: string }).message))
      .toEqual(['A から Z へのコネクションがありません', 'boom'])
    expect(events.some(e => e.type === 'received')).toBe(false)
    expect(ticks).toBe(5)
  })

  it('every と after は取り消せる', async () => {
    const cfg: SimConfig = { nodes: [node('a', 'A')], connections: [] }
    let ticks = 0
    let afterCalled = false
    const engine = new VirtualEngine(cfg, {
      a: {
        start: ctx => {
          const stop = ctx.every(10, () => {
            ticks++
            if (ticks === 3) stop()
          })
          const cancel = ctx.after(5, () => { afterCalled = true })
          cancel()
        },
      },
    })

    await engine.runUntil(1000)

    expect(ticks).toBe(3)
    expect(afterCalled).toBe(false)
  })

  it('stopWhen で settled の時点で止め、続きから再開できる', async () => {
    const engine = new VirtualEngine(config, behaviors())

    const first = await engine.runUntil(10_000, { stopWhen: time => time >= 300 })
    expect(first).toEqual({ now: 300, stopped: true })

    const rest = await engine.runUntil(1000)
    expect(rest).toEqual({ now: 1000, stopped: false })
  })

  it('イベントがなくても時刻は終了時刻まで進み、過去には戻れない', async () => {
    const engine = new VirtualEngine({ nodes: [node('a', 'A')], connections: [] }, {})

    expect((await engine.runUntil(1000)).now).toBe(1000)
    expect((await engine.runFor(500)).now).toBe(1500)
    await expect(engine.runUntil(100)).rejects.toThrow(/より前/)
    await expect(engine.runFor(1.5)).rejects.toThrow(/整数/)
  })

  it('振る舞いが Promise を返したら、終わるまで次のイベントに進まない（別プロセスの返事を待つ）', async () => {
    const cfg: SimConfig = { nodes: [node('a', 'A'), node('b', 'B')], connections: [conn('c', 'a', 'b')] }
    const trace: string[] = []
    const engine = new VirtualEngine(cfg, {
      a: {
        start: ctx => {
          ctx.send('b', enc('1'))
          ctx.send('b', enc('2'))
        },
        receive: (_, m) => { trace.push(`A received ${dec(m.bytes)}`) },
      },
      b: {
        // ライブラリ（別プロセス）の呼び出しを想定して、実際に少し待ってから応答する
        receive: async (ctx, m) => {
          trace.push(`B start ${dec(m.bytes)}`)
          await new Promise(r => setTimeout(r, 20))
          trace.push(`B end ${dec(m.bytes)}`)
          ctx.send(m.from, enc(`ack${dec(m.bytes)}`))
        },
      },
    })

    await engine.runUntil(0)

    expect(trace).toEqual(['B start 1', 'B end 1', 'B start 2', 'B end 2', 'A received ack1', 'A received ack2'])
  })

  it('実行中に、もう1つ実行を始めることはできない', async () => {
    const engine = new VirtualEngine({ nodes: [node('a', 'A')], connections: [] }, {
      a: { start: () => new Promise(r => setTimeout(r, 30)) },
    })
    const first = engine.runUntil(10)
    await expect(engine.runUntil(20)).rejects.toThrow(/前の実行が終わる前/)
    expect((await first).now).toBe(10)
  })

  it('振る舞いの中での不正な時刻の指定は、エラーとして通知される', async () => {
    const engine = new VirtualEngine({ nodes: [node('a', 'A')], connections: [] }, {
      a: { start: ctx => { ctx.every(0, () => {}) } },
    })
    const errors: string[] = []
    engine.on('event', e => { if (e.type === 'error') errors.push(e.message) })

    await engine.runUntil(1)

    expect(errors[0]).toMatch(/周期 は 1 以上の整数/)
  })
})

describe('periods（#37）', () => {
  it('動いている周期タイマーの周期を返し、取り消したものは除く', async () => {
    let cancel: (() => void) | undefined
    const behaviors: Record<string, NodeBehavior> = {
      a: {
        start(ctx) {
          ctx.every(100, () => {})
          cancel = ctx.every(250, () => {})
        },
      },
    }
    const engine = new VirtualEngine({ nodes: [{ id: 'a' } as never], connections: [] }, behaviors)
    expect(engine.periods()).toEqual([])
    await engine.runUntil(0)
    expect(engine.periods().sort()).toEqual([100, 250])
    cancel!()
    expect(engine.periods()).toEqual([100])
  })
})

describe('コネクションの遅延（#125）', () => {
  /** a —(delay)— b。b は受けたら ACK を返す */
  const delayed = (delayMs: number) => {
    const cfg: SimConfig = { nodes: [node('a', 'A'), node('b', 'B')], connections: [{ ...conn('c', 'a', 'b'), transport: 'queue', delayMs }] }
    const engine = new VirtualEngine(cfg, { b: { receive: (ctx, m) => ctx.send(m.from, enc(`ACK ${dec(m.bytes)}`)) } })
    const events: string[] = []
    engine.on('event', e => events.push(describeEvent(e)))
    return { engine, events }
  }

  it('送ったデータは遅延の分だけ後に届き、応答も同じだけ遅れる（両方の向きで同じ）', async () => {
    const { engine, events } = delayed(5)
    engine.inject('a', 'b', enc('x'))
    await engine.runUntil(20)
    expect(events).toEqual(['0 sent a->b x', '5 received a->b x', '5 sent b->a ACK x', '10 received b->a ACK x'])
  })

  it('同じ時刻に続けて送ったものは、送った順に届く', async () => {
    const { engine, events } = delayed(3)
    engine.inject('a', 'b', enc('1'))
    engine.inject('a', 'b', enc('2'))
    await engine.runUntil(3)
    expect(events.filter(e => e.includes('received a->b'))).toEqual(['3 received a->b 1', '3 received a->b 2'])
  })

  it('遅延 0（省略）は今までどおり同じ時刻に届く', async () => {
    const { engine, events } = delayed(0)
    engine.inject('a', 'b', enc('x'))
    await engine.runUntil(0)
    expect(events).toEqual(['0 sent a->b x', '0 received a->b x', '0 sent b->a ACK x', '0 received b->a ACK x'])
  })
})

describe('故障の注入（#124）', () => {
  /** a — b — c（内部キュー）。b は受けたら ACK を返し、100ms ごとに c へ TICK を送る */
  const faulty = () => {
    const cfg: SimConfig = {
      nodes: [node('a', 'A'), node('b', 'B'), node('c', 'C')],
      connections: [{ ...conn('ab', 'a', 'b'), transport: 'queue' }, { ...conn('bc', 'b', 'c'), transport: 'queue' }],
    }
    const engine = new VirtualEngine(cfg, {
      b: {
        start: ctx => { ctx.every(100, () => ctx.send('c', enc('TICK'))) },
        receive: (ctx, m) => ctx.send(m.from, enc(`ACK ${dec(m.bytes)}`)),
      },
    })
    const events: string[] = []
    engine.on('event', e => events.push(e.type === 'fault' ? `${e.vt} fault ${e.message}` : describeEvent(e)))
    return { engine, events }
  }

  it('drop：次の N 件を捨て、そのあとは届く。all は解くまですべて捨てる', async () => {
    const { engine, events } = faulty()
    engine.setConnectionFault('a', 'b', { drop: 1 })
    engine.inject('a', 'b', enc('1'))
    engine.inject('a', 'b', enc('2'))
    await engine.runUntil(0)
    expect(events).toEqual(['0 sent a->b 1', '0 fault 欠落：A → B のデータを捨てました', '0 sent a->b 2', '0 received a->b 2', '0 sent b->a ACK 2', '0 received b->a ACK 2'])

    events.length = 0
    engine.setConnectionFault('b', 'a', { drop: 'all' })   // 向きは問わない
    engine.inject('a', 'b', enc('3'))
    await engine.runUntil(0)
    expect(events).toEqual(['0 sent a->b 3', '0 fault 欠落：A → B のデータを捨てました'])

    events.length = 0
    engine.clearFaults({ between: ['a', 'b'] })
    engine.inject('a', 'b', enc('4'))
    await engine.runUntil(0)
    expect(events.filter(e => e.includes('received'))).toEqual(['0 received a->b 4', '0 received b->a ACK 4'])
  })

  it('corrupt：届くデータの 1 バイト目の最下位ビットを反転する（送信の記録は元のまま）', async () => {
    const { engine, events } = faulty()
    engine.setConnectionFault('a', 'b', { corrupt: 1 })
    engine.inject('a', 'b', enc('a'))
    await engine.runUntil(0)
    expect(events.slice(0, 4)).toEqual(['0 sent a->b a', '0 fault 化け：A → B のデータの 1 バイト目の最下位ビットを反転しました', '0 received a->b `', '0 sent b->a ACK `'])
  })

  it('delay：コネクションの遅延に足す', async () => {
    const { engine, events } = faulty()
    engine.setConnectionFault('a', 'b', { delayMs: 30 })
    engine.inject('a', 'b', enc('x'))
    await engine.runUntil(60)
    expect(events.filter(e => e.includes('a->b') || e.includes('b->a'))).toEqual(['0 sent a->b x', '30 received a->b x', '30 sent b->a ACK x', '60 received b->a ACK x'])
  })

  it('ノードの停止：受信を捨て、タイマーも呼ばない。再開すると、状態はそのままで動き出す', async () => {
    const { engine, events } = faulty()
    await engine.runUntil(100)
    expect(events).toEqual(['100 sent b->c TICK', '100 received b->c TICK'])
    events.length = 0
    engine.setNodeStopped('b', true)
    engine.inject('a', 'b', enc('x'))
    await engine.runUntil(250)
    expect(events).toEqual(['100 sent a->b x', '100 fault 停止中の B に届いたデータを捨てました（A → B）'])
    events.length = 0
    engine.clearFaults({ node: 'b' })
    await engine.runUntil(300)
    expect(events).toEqual(['300 sent b->c TICK', '300 received b->c TICK'])
  })

  it('止まっているノードからは送れない。コネクションのないノードの間には故障を起こせない', async () => {
    const { engine, events } = faulty()
    engine.setNodeStopped('a', true)
    engine.inject('a', 'b', enc('x'))
    await engine.runUntil(0)
    expect(events).toEqual(['0 fault A は止まっているので送れません'])
    expect(() => engine.setConnectionFault('a', 'c', { drop: 'all' })).toThrow(/A と C の間にコネクションがありません/)
    engine.clearFaults()
  })
})
