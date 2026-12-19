import type { DeviceNode, SimConfig } from '../../src/shared/model'
import type { Cancel, NodeBehavior, NodeContext } from '../engine/engine'
import { buildDeviceHost, envWithPath, fileStemsOf, gccBinDir, removeStaleHosts } from './build'
import { DeviceHost, WAIT_DEBUGGER_ENV, type HostAction } from './deviceHost'

export type LibraryOptions = {
  /** gcc（MSYS2 UCRT64）の場所 */
  gcc: string
  /** デバイスホストの実行ファイルを置くフォルダ（保存済みのプロジェクトなら、プロジェクトの隣の .testro2/host。#67） */
  buildDir: string
  /**
   * ノードの「起動時にデバッガを待つ」（#69）を使うか。画面からの実行だけ true にする
   * （コマンドラインからの実行では、アタッチする人がいないので待たない）
   */
  allowWaitDebugger?: boolean
  /** デバッガのアタッチを待つ時間の上限（ms。#104）。既定 DEBUGGER_WAIT_TIMEOUT_MS（テストで短くするため） */
  debuggerWaitTimeoutMs?: number
  /** カバレッジを取る（#70。Settings の値）。リンクに -lgcov を足し、Stop のときに1つずつ正常終了させる */
  coverage?: boolean
}

/**
 * 「起動時にデバッガを待つ」ノードで、アタッチを待つ時間の上限（#104 で案 C に決定）。
 * アタッチしなくても、放っておけば Start が失敗として終わる。ブレークポイントを置く準備には足りる長さにする
 */
export const DEBUGGER_WAIT_TIMEOUT_MS = 10 * 60_000

/** カバレッジを取るとき、ホストの正常終了を待つ時間（.gcda の書き出しを待つ。強制終了すると .gcda が出ないため） */
export const COVERAGE_QUIT_TIMEOUT_MS = 30_000

/** 待ち時間の表示（10 分・500ms など） */
const formatMinutes = (ms: number) => (ms % 60_000 === 0 ? `${ms / 60_000} 分` : `${ms}ms `)

export type LibraryNodes = {
  /** ノードID → エンジンに渡す振る舞い */
  behaviors: Record<string, NodeBehavior>
  /** ライブラリを動かしているノードの数 */
  count: number
  /** すべてのデバイスホストを正常終了させる */
  stop(): Promise<void>
}

/** ライブラリを載せて動かすノード（テスト対象で、ライブラリが指定されているもの） */
export const libraryTargets = (config: SimConfig): DeviceNode[] =>
  config.nodes.filter(n => n.role === 'target' && !!n.device.library?.path)

/**
 * デバイスホストを、エンジンのノードの振る舞いにする。
 * - 開始時に testro2_init、受信時に on_receive、タイマーの時刻に登録された関数を呼ぶ
 * - 呼び出しの中でライブラリが行った送信・タイマーの登録と取り消しを、呼んだ順にエンジンに反映する
 * - on_receive の応答は、それらのあとで送信元へ返す
 */
export const createLibraryBehavior = (host: DeviceHost, config: SimConfig): NodeBehavior => {
  const names = new Map(config.nodes.map(n => [n.id, n.name]))
  /** タイマー ID → エンジンでの取り消し */
  const timers = new Map<number, Cancel>()

  /** あて先のノード名からノードID を探す。見つからない・同じ名前が複数あるときはエラー */
  const resolve = (name: string): string => {
    const ids = config.nodes.filter(n => n.name === name).map(n => n.id)
    if (ids.length === 0) throw new Error(`あて先「${name}」というノードがありません`)
    if (ids.length > 1) throw new Error(`あて先「${name}」という名前のノードが複数あります（ノード名を重ならないようにしてください）`)
    return ids[0]
  }

  const apply = (ctx: NodeContext, actions: HostAction[]) => {
    const errors: string[] = []
    for (const action of actions) {
      try {
        switch (action.type) {
          case 'send':
            ctx.send(resolve(action.to), action.data)
            break
          case 'timerSet': {
            const fire = async () => {
              if (!action.repeat) timers.delete(action.id)
              apply(ctx, (await host.timer(ctx.now, action.id)).actions)
            }
            timers.set(action.id, action.repeat ? ctx.every(action.ms, fire) : ctx.after(action.ms, fire))
            break
          }
          case 'timerCancel':
            timers.get(action.id)?.()
            timers.delete(action.id)
            break
        }
      } catch (err) {
        errors.push(err instanceof Error ? err.message : String(err))
      }
    }
    // 1つの指示が失敗しても残りは反映し、エラーはまとめて通知する
    if (errors.length > 0) throw new Error(errors.join(' / '))
  }

  return {
    start: async ctx => {
      apply(ctx, (await host.init(ctx.now)).actions)
    },
    receive: async (ctx, message) => {
      const result = await host.receive(ctx.now, names.get(message.from) ?? message.from, message.bytes)
      apply(ctx, result.actions)
      if (result.ret > 0) ctx.send(message.from, result.resp)
      else if (result.ret < 0) throw new Error(`on_receive がエラーを返しました（戻り値 ${result.ret}）`)
    },
  }
}

/**
 * ライブラリを紐付けたノードごとに、デバイスホストをビルドして起動し、エンジンの振る舞いを返す。
 * 1つでも失敗したら、起動済みのものを止めてエラーを投げる（エラーはまとめて1つのメッセージにする）
 * @param onOutput ユーザーのコードの出力（1行ずつ）
 * @param onWarning 警告（カバレッジを取っているのにホストが正常終了しなかったときなど。#70）
 * @param onStarted デバイスホストを起動したとき（プロセス ID と実行ファイルのパス。#68）。
 *   デバッガを待つノード（#69）は、プロセスを作った直後に waiting = true で、アタッチされて動き始めたら waiting = false で呼ぶ
 */
export const startLibraryNodes = async (
  config: SimConfig,
  options: LibraryOptions,
  onOutput: (nodeId: string, text: string) => void,
  onStarted: (nodeId: string, pid: number, exe: string, waiting: boolean) => void = () => {},
  onWarning: (nodeId: string, message: string) => void = () => {},
): Promise<LibraryNodes> => {
  const targets = libraryTargets(config)
  const hosts: { host: DeviceHost; nodeId: string }[] = []
  const coverage = options.coverage === true
  const noGcda = 'カバレッジのデータ（.gcda）は出力されません'
  const stopAll = async () => {
    if (!coverage) {
      await Promise.all(hosts.map(h => h.host.quit()))
      return
    }
    // カバレッジを取るときは1つずつ終了させる。同じライブラリを複数のノードで使うと、
    // 同時に終了したホストが同じ .gcda に同時に書き込んで壊すため
    for (const { host, nodeId } of hosts) {
      if (!host.running) continue
      if (!(await host.quit(COVERAGE_QUIT_TIMEOUT_MS))) {
        onWarning(nodeId, `警告: ライブラリのプロセスが ${COVERAGE_QUIT_TIMEOUT_MS / 1000} 秒以内に終了しなかったため、強制終了しました。${noGcda}`)
      }
    }
  }

  // 実行ファイルはノード名で名付ける（#67）。前に作った、今のノードにないものは消す
  const stems = fileStemsOf(targets)
  removeStaleHosts(options.buildDir, stems.values())

  // ビルドはまとめて行い、失敗したものをすべて報告する
  const builds = await Promise.allSettled(targets.map(node => buildDeviceHost({
    gcc: options.gcc,
    outDir: options.buildDir,
    fileStem: stems.get(node.id)!,
    nodeName: node.name,
    libraryPath: node.device.library!.path,
    coverage,
  })))
  const failures = builds.flatMap(b => (b.status === 'rejected' ? [(b.reason as Error).message] : []))
  if (failures.length > 0) throw new Error(failures.join('\n'))

  const behaviors: Record<string, NodeBehavior> = {}
  try {
    for (const [i, node] of targets.entries()) {
      const exe = (builds[i] as PromiseFulfilledResult<string>).value
      const libDir = node.device.library!.path.replace(/[\\/][^\\/]*$/, '')
      // ユーザーの DLL と gcc の実行時の DLL を見つけられるよう、PATH にそれぞれの場所を足して起動する
      const env = envWithPath([libDir, ...gccBinDir(options.gcc)])
      // デバッガを待つノードは、ホストに環境変数で伝え、起動の待ち時間の上限を長くする（#69・#104）
      const wait = options.allowWaitDebugger === true && node.device.library!.waitDebugger === true
      const waitMs = options.debuggerWaitTimeoutMs ?? DEBUGGER_WAIT_TIMEOUT_MS
      if (wait) env[WAIT_DEBUGGER_ENV] = '1'
      else delete env[WAIT_DEBUGGER_ENV]
      const host = await DeviceHost.start(exe, {
        env,
        ...(wait ? { startTimeoutMs: waitMs, onSpawn: (pid: number) => onStarted(node.id, pid, exe, true) } : {}),
      }).catch(err => {
        const timedOut = wait && /起動しませんでした（応答がありません）/.test((err as Error).message)
        throw new Error(timedOut
          ? `「${node.name}」のライブラリを起動できませんでした: ${formatMinutes(waitMs)}以内にデバッガがアタッチされませんでした`
          : `「${node.name}」のライブラリを起動できませんでした: ${(err as Error).message}`)
      })
      hosts.push({ host, nodeId: node.id })
      onStarted(node.id, host.pid, exe, false)
      host.on('output', line => onOutput(node.id, line))
      // 異常終了すると .gcda は出ない（#70）
      if (coverage) {
        host.on('exit', e => {
          if (!e.expected) onWarning(node.id, `警告: ライブラリのプロセスが異常終了したため、${noGcda}`)
        })
      }
      behaviors[node.id] = createLibraryBehavior(host, config)
    }
  } catch (err) {
    await stopAll()
    throw err
  }

  return { behaviors, count: hosts.length, stop: stopAll }
}
