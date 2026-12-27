import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { VirtualEngine, type NodeBehavior, type NodeContext } from '../engine/engine'
import { runScenario } from './scenarioRunner'
import { createSimHandlers } from './handlers'
import { createConnection, createDeviceNode, type SimConfig, type SimEvent } from '../../src/shared/model'
import { type Scenario, type ScenarioRunResult, errorsOf, validateScenario } from '../../src/shared/scenario'

// シナリオの実行（#23）。ライブラリの代わりに JavaScript の振る舞いで、仮想時間のエンジンを動かす

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes)
const utf8 = (s: string) => new TextEncoder().encode(s)

/** ctrl（外部）— gw（テスト対象）— alarm（外部） */
const system = () => {
  const ctrl = createDeviceNode({ name: 'ctrl', x: 0, y: 0, role: 'external' })
  const gw = createDeviceNode({ name: 'gw', x: 0, y: 0, role: 'target' })
  const alarm = createDeviceNode({ name: 'alarm', x: 0, y: 0, role: 'external' })
  const config: SimConfig = JSON.parse(JSON.stringify({
    nodes: [ctrl, gw, alarm],
    connections: [createConnection(ctrl.id, gw.id), createConnection(gw.id, alarm.id)],
  }))
  return { config, ctrl: config.nodes[0].id, gw: config.nodes[1].id, alarm: config.nodes[2].id }
}

/**
 * gw の振る舞い：PING には PONG、DELAY には 300ms 後・SLOW には 1500ms 後に LATE、ALARM には alarm へ通知、
 * LOOP には ctrl との無限往復（同じ時刻）を起こす
 */
const gwBehavior = (ids: ReturnType<typeof system>): NodeBehavior => ({
  receive(ctx, m) {
    const t = text(m.bytes)
    if (t === 'PING') ctx.send(m.from, utf8('PONG'))
    if (t === 'DELAY') ctx.after(300, () => ctx.send(m.from, utf8('LATE')))
    if (t === 'SLOW') ctx.after(1500, () => ctx.send(m.from, utf8('LATE')))
    if (t === 'ALARM') ctx.send(ids.alarm, utf8('FIRE'))
    if (t === 'LOOP') ctx.send(m.from, utf8('LOOP'))
    if (t === '{"cmd":"start"}') ctx.send(m.from, utf8('{"status":"running","id":7,"extra":true}'))
  },
})

/** ctrl の振る舞い（LOOP を送り返して無限往復にする） */
const ctrlBehavior: NodeBehavior = {
  receive(ctx, m) {
    if (text(m.bytes) === 'LOOP') ctx.send(m.from, utf8('LOOP'))
  },
}

const scenarioOf = (config: SimConfig, steps: { when: unknown[]; then: unknown[]; given?: unknown[] }): Scenario => {
  const { scenario, issues } = validateScenario({ version: 1, id: 'id-1', name: 'テスト', req: ['REQ-1'], ...steps }, config)
  // 注意（#92。expect の後の expect_none）は、ここでは見ない（実行の動きを確かめるため、あえて書く場合がある）
  expect(errorsOf(issues)).toEqual([])
  return scenario!
}

type RunOptions = { signal?: AbortSignal; onProgress?: (r: ScenarioRunResult) => void; ctrl?: NodeBehavior; gw?: NodeBehavior }
const run = async (steps: { when: unknown[]; then: unknown[]; given?: unknown[] }, options: RunOptions = {}) => {
  const ids = system()
  const engine = new VirtualEngine(ids.config, { [ids.gw]: options.gw ?? gwBehavior(ids), ...(options.ctrl ? { [ids.ctrl]: options.ctrl } : {}) })
  return runScenario(engine, ids.config, scenarioOf(ids.config, steps), {
    file: 'a.yaml',
    logFile: null,
    signal: options.signal,
    onProgress: options.onProgress,
  })
}

describe('runScenario', () => {
  it('PING / PONG のシナリオは、すべてのステップが成功して「成功」になる', async () => {
    const result = await run({
      when: [{ send: { from: 'ctrl', to: 'gw', text: 'PING' } }],
      then: [{ expect: { from: 'gw', to: 'ctrl', text: 'PONG' } }],
    })
    expect(result.outcome).toBe('passed')
    expect(result.steps.map(s => [s.section, s.label, s.status])).toEqual([
      ['when', 'send ctrl → gw text "PING"', 'passed'],
      ['then', 'expect gw → ctrl text "PONG"', 'passed'],
    ])
    expect(result).toMatchObject({ file: 'a.yaml', id: 'id-1', name: 'テスト', req: ['REQ-1'] })
  })

  it('期待値を変えると、そのステップが失敗し、期待値と実際の値が残る。残りは実行しない', async () => {
    const result = await run({
      when: [{ send: { from: 'ctrl', to: 'gw', text: 'PING' } }],
      then: [
        { expect: { from: 'gw', to: 'ctrl', text: 'PONG!' } },
        { expect: { to: 'ctrl' } },
      ],
    })
    expect(result.outcome).toBe('failed')
    const [, failed, skipped] = result.steps
    expect(failed.status).toBe('failed')
    expect(failed.expected).toBe('gw → ctrl text "PONG!"')
    expect(failed.actual).toEqual([{ vt: 0, from: 'gw', to: 'ctrl', bytes: Array.from(utf8('PONG')) }])
    expect(failed.message).toMatch(/1000ms 以内に/)
    // 範囲の終わりまで待ってから失敗にする
    expect(failed.endVt).toBe(1000)
    expect(skipped.status).toBe('skipped')
  })

  it('遅れて届く受信は、時刻を進めて待つ（待つのは仮想時間だけ）', async () => {
    const started = Date.now()
    const result = await run({
      when: [{ send: { from: 'ctrl', to: 'gw', text: 'DELAY' } }],
      then: [{ expect: { from: 'gw', to: 'ctrl', text: 'LATE' } }],
    })
    expect(result.outcome).toBe('passed')
    expect(result.steps[1]).toMatchObject({ startVt: 0, endVt: 300 })
    expect(Date.now() - started).toBeLessThan(1000)
  })

  it('範囲を過ぎてから届く受信では失敗する', async () => {
    const result = await run({
      when: [{ send: { from: 'ctrl', to: 'gw', text: 'SLOW' } }],
      then: [{ expect: { to: 'ctrl', text: 'LATE' } }],
    })
    expect(result.outcome).toBe('failed')
    expect(result.steps[1]).toMatchObject({ status: 'failed', endVt: 1000, actual: [] })
  })

  it('受信は書いた順に使う。前の expect で使った受信より後のものだけを見る', async () => {
    const ok = await run({
      when: [
        { send: { from: 'ctrl', to: 'gw', text: 'PING' } },
        { send: { from: 'ctrl', to: 'gw', text: 'ALARM' } },
      ],
      then: [
        { expect: { to: 'ctrl', text: 'PONG' } },
        { expect: { from: 'gw', to: 'alarm', text: 'FIRE' } },
      ],
    })
    expect(ok.outcome).toBe('passed')

    // PONG は1回しか届かないので、2回目の expect は失敗する
    const twice = await run({
      when: [{ send: { from: 'ctrl', to: 'gw', text: 'PING' } }],
      then: [{ expect: { to: 'ctrl', text: 'PONG' } }, { expect: { to: 'ctrl', text: 'PONG' } }],
    })
    expect(twice.outcome).toBe('failed')
    expect(twice.steps[2].status).toBe('failed')
  })

  it('データを書かない expect は、to に届いた受信なら何でもよい', async () => {
    const result = await run({
      when: [{ send: { from: 'ctrl', to: 'gw', text: 'ALARM' } }],
      then: [{ expect: { to: 'alarm' } }],
    })
    expect(result.outcome).toBe('passed')
  })

  it('bytes の ** で1バイトを問わない', async () => {
    const result = await run({
      when: [{ send: { from: 'ctrl', to: 'gw', bytes: '50 49 4e 47' } }],
      then: [{ expect: { to: 'ctrl', bytes: '50 4f ** 47' } }],
    })
    expect(result.outcome).toBe('passed')
  })

  it('json は書いたキーだけを比べ、失敗したら違ったキーと期待値・実際の値を添える（#35）', async () => {
    const steps = (expected: unknown) => ({
      when: [{ send: { from: 'ctrl', to: 'gw', json: { cmd: 'start' } } }],
      then: [{ expect: { from: 'gw', to: 'ctrl', json: expected } }],
    })
    expect((await run(steps({ status: 'running', id: '*' }))).outcome).toBe('passed')

    const ng = await run(steps({ status: 'idle', id: '*' }))
    expect(ng.outcome).toBe('failed')
    expect(ng.steps[1].actual?.map(m => m.diff)).toEqual([['$.status: 期待値 "idle" / 実際の値 "running"']])
  })

  describe('expect_none（#36）', () => {
    it('範囲内に該当する受信がなければ成功（範囲の終わりまで進める）', async () => {
      const result = await run({
        when: [{ send: { from: 'ctrl', to: 'gw', text: 'PING' } }],
        then: [{ expect: { to: 'ctrl', text: 'PONG' } }, { expect_none: { to: 'alarm' } }],
      })
      expect(result.outcome).toBe('passed')
      expect(result.steps[2]).toMatchObject({ label: 'expect_none → alarm', status: 'passed', startVt: 0, endVt: 1000 })
    })

    it('範囲内に該当する受信があれば失敗し、届いた受信を表示する', async () => {
      const result = await run({
        when: [{ send: { from: 'ctrl', to: 'gw', text: 'ALARM' } }],
        then: [{ expect_none: { from: 'gw', to: 'alarm' } }],
      })
      expect(result.outcome).toBe('failed')
      expect(result.steps[1]).toMatchObject({
        status: 'failed',
        endVt: 0,
        expected: '届かないこと: gw → alarm （データは問わない）',
        actual: [{ vt: 0, from: 'gw', to: 'alarm', bytes: Array.from(utf8('FIRE')) }],
      })
      expect(result.steps[1].message).toMatch(/来ないはずの受信が alarm に届きました/)
    })

    it('遅れて届いても範囲内なら失敗、範囲を過ぎてからなら成功', async () => {
      const late = (text: string) => run({
        when: [{ send: { from: 'ctrl', to: 'gw', text } }],
        then: [{ expect_none: { to: 'ctrl', text: 'LATE' } }],
      })
      const inRange = await late('DELAY')
      expect(inRange.outcome).toBe('failed')
      expect(inRange.steps[1].endVt).toBe(300)
      expect((await late('SLOW')).outcome).toBe('passed')
    })

    it('データの条件に合わない受信は数えない。受信を使わないので、後の expect はそれを見られる', async () => {
      const result = await run({
        when: [{ send: { from: 'ctrl', to: 'gw', text: 'PING' } }],
        then: [{ expect_none: { to: 'ctrl', text: 'ERROR' } }, { expect: { to: 'ctrl', text: 'PONG' } }],
      })
      expect(result.outcome).toBe('passed')
    })
  })

  describe('判定範囲 within / until（#37）', () => {
    const delayed = (range: Record<string, unknown>, op: 'expect' | 'expect_none' = 'expect', when = ['DELAY']) => run({
      when: when.map(t => ({ send: { from: 'ctrl', to: 'gw', text: t } })),
      then: [{ [op]: { to: 'ctrl', text: 'LATE', ...range } }],
    })

    it('within（ms・s）：範囲内に届いたものだけで判定する', async () => {
      expect((await delayed({ within: '500ms' })).outcome).toBe('passed')
      const short = await delayed({ within: '200ms' })
      expect(short.outcome).toBe('failed')
      expect(short.steps[1]).toMatchObject({ label: 'expect → ctrl text "LATE" within 200ms', endVt: 200 })
      expect(short.steps[1].message).toMatch(/^200ms 以内に、条件に合う受信が/)
      // 既定（1000ms）では届かない SLOW も、2s なら届く
      expect((await delayed({ within: '2s' }, 'expect', ['SLOW'])).outcome).toBe('passed')
      // expect_none も範囲内だけを見る
      expect((await delayed({ within: '200ms' }, 'expect_none')).outcome).toBe('passed')
      expect((await delayed({ within: '300ms' }, 'expect_none')).outcome).toBe('failed')
    })

    it('until：区切りの受信が届くまでの間だけで判定する', async () => {
      // 区切り（alarm への受信）が来ないので、LATE（300ms）まで待てる
      expect((await delayed({ until: { to: 'alarm' } })).outcome).toBe('passed')
      // 区切りが先に（0ms に）届くので、LATE は範囲の外
      const cut = await delayed({ until: { to: 'alarm' } }, 'expect', ['ALARM', 'DELAY'])
      expect(cut.outcome).toBe('failed')
      expect(cut.steps[2]).toMatchObject({ label: 'expect → ctrl text "LATE" until → alarm', endVt: 0 })
      expect(cut.steps[2].message).toMatch(/「→ alarm」が届くまでに、条件に合う受信が/)
      // expect_none：区切りより後に届く LATE は数えない
      expect((await delayed({ until: { from: 'gw', to: 'alarm', text: 'FIRE' } }, 'expect_none', ['ALARM', 'DELAY'])).outcome).toBe('passed')
    })

    it('until の区切りが上限までに届かなければ失敗', async () => {
      const result = await run({
        when: [{ send: { from: 'ctrl', to: 'gw', text: 'PING' } }],
        then: [{ expect_none: { to: 'alarm', until: { from: 'gw', text: 'STOP' } } }],
      })
      expect(result.outcome).toBe('failed')
      expect(result.steps[1].endVt).toBe(60_000)
      expect(result.steps[1].message).toMatch(/区切りの受信（gw → text "STOP"）が 60000ms 以内に届きませんでした/)
    })

    it('within の cycles は、動いている周期タイマーの最も長い周期を1周期とする', async () => {
      // gw は 100ms と 250ms の周期タイマーを持ち、250ms ごとに ctrl へ TICK を送る
      const ids = system()
      const periodic: NodeBehavior = {
        start(ctx) {
          ctx.every(100, () => {})
          ctx.every(250, () => ctx.send(ids.ctrl, utf8('TICK')))
        },
      }
      const engine = new VirtualEngine(ids.config, { [ids.gw]: periodic })
      const steps = (within: string) => ({
        when: [{ send: { from: 'ctrl', to: 'gw', text: 'x' } }],
        then: [{ expect: { from: 'gw', to: 'ctrl', text: 'TICK', within } }],
      })
      const one = await runScenario(engine, ids.config, scenarioOf(ids.config, steps('1 cycle')), { file: 'a.yaml', logFile: null })
      expect(one.outcome).toBe('passed')
      expect(one.steps[1]).toMatchObject({ endVt: 250 })

      const engine2 = new VirtualEngine(ids.config, { [ids.gw]: periodic })
      const tooShort = { when: steps('1 cycle').when, then: [{ expect: { to: 'ctrl', text: 'NONE', within: '2 cycles' } }] }
      const two = await runScenario(engine2, ids.config, scenarioOf(ids.config, tooShort), { file: 'a.yaml', logFile: null })
      expect(two.steps[1]).toMatchObject({ status: 'failed', endVt: 500 })
      expect(two.steps[1].message).toMatch(/^2 周期（500ms）以内に/)
    })

    it('省略時は、最も長い周期の 3 周期分。ただし 1000ms より短くはしない（#43）', async () => {
      const ids = system()
      const withTimer = (period: number) => ({
        [ids.gw]: { start: (ctx: NodeContext) => void ctx.every(period, () => {}) } as NodeBehavior,
      })
      const steps = { when: [{ send: { from: 'ctrl', to: 'gw', text: 'x' } }], then: [{ expect: { to: 'ctrl', text: 'NONE' } }] }
      const endOf = async (behaviors: Record<string, NodeBehavior>) => {
        const r = await runScenario(new VirtualEngine(ids.config, behaviors), ids.config, scenarioOf(ids.config, steps), { file: 'a.yaml', logFile: null })
        return [r.steps[1].endVt, r.steps[1].message]
      }
      expect(await endOf(withTimer(500))).toEqual([1500, '1500ms 以内に、条件に合う受信が ctrl に届きませんでした'])
      // 3 周期（300ms）は短すぎるので 1000ms
      expect((await endOf(withTimer(100)))[0]).toBe(1000)
      // 周期タイマーがなければ 1000ms
      expect((await endOf({}))[0]).toBe(1000)
    })

    it('周期タイマーがないときに cycles を使うとエラー', async () => {
      const result = await delayed({ within: '3 cycles' })
      expect(result.outcome).toBe('error')
      expect(result.error).toMatch(/cycles は、周期処理/)
    })
  })

  describe('順不同グループ unordered（#42）', () => {
    /** BOTH は ctrl へ A → alarm へ B、REVERSE はその逆順、ONE は ctrl へ A だけ、AX は ctrl へ A → X、LATER は 1500ms 後に B */
    const gw = (ids: ReturnType<typeof system>): NodeBehavior => ({
      receive(ctx, m) {
        const t = text(m.bytes)
        const a = () => ctx.send(ids.ctrl, utf8('A'))
        const b = () => ctx.send(ids.alarm, utf8('B'))
        if (t === 'BOTH') { a(); b() }
        if (t === 'REVERSE') { b(); a() }
        if (t === 'ONE') a()
        if (t === 'AX') { a(); ctx.send(ids.ctrl, utf8('X')) }
        if (t === 'LATER') { a(); ctx.after(1500, b) }
        if (t === 'DONE') ctx.send(ids.ctrl, utf8('DONE'))
      },
    })
    const runGroup = (send: string, then: unknown[]) => {
      const ids = system()
      const engine = new VirtualEngine(ids.config, { [ids.gw]: gw(ids) })
      return runScenario(engine, ids.config, scenarioOf(ids.config, {
        when: [{ send: { from: 'ctrl', to: 'gw', text: send } }],
        then,
      }), { file: 'a.yaml', logFile: null })
    }
    const both = (extra: Record<string, unknown> = {}) => ({
      unordered: [
        { expect: { from: 'gw', to: 'ctrl', text: 'A' } },
        { expect: { from: 'gw', to: 'alarm', text: 'B' } },
      ],
      ...extra,
    })

    it('A → B の順でも B → A の順でも成功する（issue の完了条件）', async () => {
      for (const send of ['BOTH', 'REVERSE']) {
        const result = await runGroup(send, [both()])
        expect(result.outcome).toBe('passed')
        expect(result.steps[1]).toMatchObject({ status: 'passed', label: 'unordered [expect gw → ctrl text "A"; expect gw → alarm text "B"]' })
      }
    })

    it('片方しか来なければ失敗し、届かなかった条件を示す（issue の完了条件）', async () => {
      const result = await runGroup('ONE', [both()])
      expect(result.outcome).toBe('failed')
      expect(result.steps[1]).toMatchObject({
        status: 'failed',
        endVt: 1000,
        expected: 'gw → alarm text "B"',
        actual: [{ vt: 0, from: 'gw', to: 'ctrl', bytes: Array.from(utf8('A')) }],
      })
      expect(result.steps[1].message).toMatch(/1000ms 以内に、順不同グループの 2 件のうち 1 件の受信が届きませんでした/)
    })

    it('範囲はグループに書いたものを使う', async () => {
      expect((await runGroup('LATER', [both()])).outcome).toBe('failed')
      const result = await runGroup('LATER', [both({ within: '2s' })])
      expect(result.outcome).toBe('passed')
      expect(result.steps[1]).toMatchObject({ startVt: 0, endVt: 1500 })
    })

    it('1つの受信は1つの expect にしか使わない。条件が重なっても、全体として割り当てられれば成功', async () => {
      // 1つ目は何でもよく、2つ目は A。届くのは A → X。A を1つ目に使うと2つ目が足りないが、X を1つ目に回せばよい
      const loose = { unordered: [{ expect: { to: 'ctrl' } }, { expect: { to: 'ctrl', text: 'A' } }] }
      expect((await runGroup('AX', [loose])).outcome).toBe('passed')
      // 同じ A を2回期待しても、A は1回しか届かないので失敗
      const twice = { unordered: [{ expect: { to: 'ctrl', text: 'A' } }, { expect: { to: 'ctrl', text: 'A' } }] }
      expect((await runGroup('AX', [twice])).outcome).toBe('failed')
    })

    it('グループのあとの expect は、グループで使った最後の受信より後から探す', async () => {
      const result = await runGroup('AX', [
        { unordered: [{ expect: { to: 'ctrl', text: 'X' } }] },
        { expect: { to: 'ctrl', text: 'A' } },
      ])
      // A は X より前に届いているので、後の expect には使えない
      expect(result.outcome).toBe('failed')
      expect(result.steps.map(s => s.status)).toEqual(['passed', 'passed', 'failed'])
    })
  })

  it('given で失敗したら「失敗」ではなく「前提エラー」（#40）', async () => {
    const result = await run({
      given: [{ send: { from: 'ctrl', to: 'gw', text: 'PING' } }, { expect: { to: 'ctrl', text: 'READY' } }],
      when: [{ send: { from: 'ctrl', to: 'gw', text: 'PING' } }],
      then: [{ expect: { to: 'ctrl', text: 'PONG' } }],
    })
    expect(result.outcome).toBe('precondition')
    expect(result.steps.map(s => s.status)).toEqual(['passed', 'failed', 'skipped', 'skipped'])

    // when / then での失敗は、これまでどおり「失敗」
    const failed = await run({
      given: [{ send: { from: 'ctrl', to: 'gw', text: 'PING' } }, { expect: { to: 'ctrl', text: 'PONG' } }],
      when: [{ send: { from: 'ctrl', to: 'gw', text: 'PING' } }],
      then: [{ expect: { to: 'ctrl', text: 'READY' } }],
    })
    expect(failed.outcome).toBe('failed')
  })

  it('進捗を、ステップの状態が変わるたびに通知する', async () => {
    const progress: ScenarioRunResult[] = []
    await run({
      when: [{ send: { from: 'ctrl', to: 'gw', text: 'PING' } }],
      then: [{ expect: { to: 'ctrl', text: 'PONG' } }],
    }, { onProgress: r => progress.push(r) })
    expect(progress.map(p => [p.outcome, ...p.steps.map(s => s.status)])).toEqual([
      ['running', 'running', 'pending'],
      ['running', 'passed', 'running'],
      ['passed', 'passed', 'passed'],
    ])
  })

  it('中断すると、そこで止まって「中断」になる', async () => {
    const abort = new AbortController()
    const result = await run({
      when: [{ send: { from: 'ctrl', to: 'gw', text: 'PING' } }],
      then: [{ expect: { to: 'alarm' } }, { expect: { to: 'ctrl' } }],
    }, {
      signal: abort.signal,
      // 2つ目のステップ（範囲の終わりまで待つ expect）を始めたら中断する
      onProgress: r => {
        if (r.steps[1].status === 'running') abort.abort()
      },
    })
    expect(result.outcome).toBe('cancelled')
    expect(result.steps.map(s => s.status)).toEqual(['passed', 'skipped', 'skipped'])
    expect(result.vt).toBeLessThan(1000)
  })

  it('同じ時刻の無限往復などでエンジンが止まったら「エラー」', async () => {
    const result = await run({
      when: [{ send: { from: 'ctrl', to: 'gw', text: 'LOOP' } }],
      then: [{ expect: { to: 'ctrl' } }],
    }, { ctrl: ctrlBehavior })
    expect(result.outcome).toBe('error')
    expect(result.error).toMatch(/無限に往復/)
    expect(result.steps.map(s => s.status)).toEqual(['failed', 'skipped'])
  })
})

describe('createSimHandlers().runScenario', () => {
  const setup = () => {
    const ids = system()
    // テスト対象 gw には振る舞いがない（ライブラリなし）ので、受信しても何も返さない
    const events: SimEvent[] = []
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'testro2-scenario-log-'))
    const sim = createSimHandlers(e => events.push(e), { logDir: () => dir })
    return { ...ids, events, sim, dir }
  }

  it('故障（#124）を起こして、要求どおりの振る舞いを確かめる。recover で元に戻る', async () => {
    const { config, sim, ctrl } = setup()
    const door = createDeviceNode({ name: 'door', x: 0, y: 0, role: 'external',
      device: { stub: [{ type: 'reply', when: { text: 'UNLOCK' }, reply: { text: 'UNLOCKED' } }] } })
    config.nodes.push(JSON.parse(JSON.stringify(door)))
    config.connections.push(createConnection(ctrl, door.id))
    const send = { send: { from: 'ctrl', to: 'door', text: 'UNLOCK' } }
    const reply = { from: 'door', to: 'ctrl', text: 'UNLOCKED', within: '100ms' }
    const scenario = scenarioOf(config, {
      when: [{ fault: { connection: ['ctrl', 'door'], drop: 'all' } }, send],
      then: [
        { expect_none: reply },                       // 欠落：返事は来ない
        { recover: { connection: ['ctrl', 'door'] } },
        { fault: { node: 'door', stop: true } }, send,
        { expect_none: reply },                       // 停止：返事は来ない
        { recover: {} }, send,
        { expect: reply },                            // 元に戻る
      ],
    })
    const result = await sim.runScenario(config, scenario, 'fault.yaml')
    expect(result.steps.map(s => `${s.status} ${s.label}`)).toEqual([
      'passed fault ctrl — door 欠落（すべて）',
      'passed send ctrl → door text "UNLOCK"',
      'passed expect_none door → ctrl text "UNLOCKED" within 100ms',
      'passed recover ctrl — door',
      'passed fault door 停止',
      'passed send ctrl → door text "UNLOCK"',
      'passed expect_none door → ctrl text "UNLOCKED" within 100ms',
      'passed recover すべて',
      'passed send ctrl → door text "UNLOCK"',
      'passed expect door → ctrl text "UNLOCKED" within 100ms',
    ])
    expect(result.outcome).toBe('passed')
  })

  it('コネクションの遅延（#125）を含めて、範囲の中に届くかを確かめる', async () => {
    const { config, sim, ctrl } = setup()
    const door = createDeviceNode({ name: 'door', x: 0, y: 0, role: 'external',
      device: { stub: [{ type: 'reply', when: { text: 'UNLOCK' }, reply: { text: 'UNLOCKED' } }] } })
    config.nodes.push(JSON.parse(JSON.stringify(door)))
    config.connections.push({ ...createConnection(ctrl, door.id), delayMs: 40 })
    const check = (within: string) => scenarioOf(config, {
      when: [{ send: { from: 'ctrl', to: 'door', text: 'UNLOCK' } }],
      then: [{ expect: { from: 'door', to: 'ctrl', text: 'UNLOCKED', within } }],
    })
    // 往復で 80ms かかる
    const ok = await sim.runScenario(config, check('100ms'), 'delay.yaml')
    expect(ok.outcome).toBe('passed')
    expect(ok.vt).toBe(80)
    expect((await sim.runScenario(config, check('50ms'), 'delay.yaml')).outcome).toBe('failed')
  })

  it('外部のノードのスタブ（#111）も動かす。スタブの応答をシナリオで確かめられる', async () => {
    const { config, sim, ctrl } = setup()
    // ctrl — door（外部・スタブ）を足す
    const door = createDeviceNode({ name: 'door', x: 0, y: 0, role: 'external',
      device: { stub: [{ type: 'reply', when: { text: 'UNLOCK' }, reply: { text: 'UNLOCKED' } }] } })
    config.nodes.push(JSON.parse(JSON.stringify(door)))
    config.connections.push(createConnection(ctrl, door.id))
    const scenario = scenarioOf(config, {
      when: [{ send: { from: 'ctrl', to: 'door', text: 'UNLOCK' } }],
      then: [{ expect: { from: 'door', to: 'ctrl', text: 'UNLOCKED' } }],
    })
    expect((await sim.runScenario(config, scenario, 'door.yaml')).outcome).toBe('passed')
  })

  it('スタブを設定した構成は、TCP 方式では開始できない（#111）', async () => {
    const { config, sim, alarm } = setup()
    config.nodes.find(n => n.id === alarm)!.device.stub = [{ type: 'reply', reply: { text: 'x' } }]
    for (const c of config.connections) c.transport = 'tcp'
    await expect(sim.start(config)).rejects.toThrow(/スタブ・モデル（ルール）を設定した構成は、内部キュー方式でだけ動かせます/)
  })

  it('実行し、送受信を通常のシミュレーションと同じように通知・記録する', async () => {
    const { config, sim, events } = setup()
    const scenario = scenarioOf(config, {
      when: [{ send: { from: 'ctrl', to: 'gw', text: 'PING' } }],
      then: [{ expect: { to: 'alarm' } }],
    })
    const result = await sim.runScenario(config, scenario, 'a.yaml')
    // gw は何も返さないので失敗する
    expect(result.outcome).toBe('failed')
    expect(result.logFile).not.toBeNull()
    expect(events.filter(e => e.type === 'sent').length).toBe(1)
    expect(events.filter(e => e.type === 'linkState').map(e => e.type === 'linkState' && e.state)).toEqual(['open', 'open', 'closed', 'closed'])
    const lines = fs.readFileSync(result.logFile!, 'utf8').trim().split('\n').map(l => JSON.parse(l))
    expect(lines.some(l => l.type === 'sent')).toBe(true)
    expect(sim.scenarioRunning).toBe(false)
  })

  it('手動のシミュレーションの実行中は実行できず、シナリオの実行中は手動で開始できない', async () => {
    const { config, sim } = setup()
    const scenario = scenarioOf(config, {
      when: [{ send: { from: 'ctrl', to: 'gw', text: 'PING' } }],
      then: [{ expect: { to: 'alarm' } }],
    })
    await sim.start(config)
    await expect(sim.runScenario(config, scenario, 'a.yaml')).rejects.toThrow(/Stop してください/)
    await sim.stop()

    const running = sim.runScenario(config, scenario, 'a.yaml')
    await expect(sim.start(config)).rejects.toThrow(/シナリオの実行中/)
    sim.cancelScenario()
    expect((await running).outcome).toBe('cancelled')
  })

  it('TCP のコネクションがある構成では実行できない', async () => {
    const { config, sim } = setup()
    const scenario = scenarioOf(config, {
      when: [{ send: { from: 'ctrl', to: 'gw', text: 'PING' } }],
      then: [{ expect: { to: 'alarm' } }],
    })
    const tcp = { ...config, connections: config.connections.map(c => ({ ...c, transport: 'tcp' as const })) }
    await expect(sim.runScenario(tcp, scenario, 'a.yaml')).rejects.toThrow(/内部キュー方式の構成でだけ/)
  })
})
