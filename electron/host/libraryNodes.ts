import type { DeviceNode, SimConfig } from '../../src/shared/model'
import type { NodeBehavior } from '../engine/engine'
import { buildDeviceHost, envWithPath, gccBinDir } from './build'
import { DeviceHost } from './deviceHost'

export type LibraryOptions = {
  /** gcc（MSYS2 UCRT64）の場所 */
  gcc: string
  /** デバイスホストの実行ファイルを置くフォルダ */
  buildDir: string
}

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
 * ライブラリを紐付けたノードごとに、デバイスホストをビルドして起動し、エンジンの振る舞いを返す。
 * 1つでも失敗したら、起動済みのものを止めてエラーを投げる（エラーはまとめて1つのメッセージにする）
 * @param onOutput ユーザーのコードの出力（1行ずつ）
 */
export const startLibraryNodes = async (
  config: SimConfig,
  options: LibraryOptions,
  onOutput: (nodeId: string, text: string) => void,
): Promise<LibraryNodes> => {
  const targets = libraryTargets(config)
  const names = new Map(config.nodes.map(n => [n.id, n.name]))
  const hosts: DeviceHost[] = []
  const stopAll = async () => {
    await Promise.all(hosts.map(h => h.quit()))
  }

  // ビルドはまとめて行い、失敗したものをすべて報告する
  const builds = await Promise.allSettled(targets.map(node => buildDeviceHost({
    gcc: options.gcc,
    outDir: options.buildDir,
    id: node.id,
    nodeName: node.name,
    libraryPath: node.device.library!.path,
  })))
  const failures = builds.flatMap(b => (b.status === 'rejected' ? [(b.reason as Error).message] : []))
  if (failures.length > 0) throw new Error(failures.join('\n'))

  const behaviors: Record<string, NodeBehavior> = {}
  try {
    for (const [i, node] of targets.entries()) {
      const exe = (builds[i] as PromiseFulfilledResult<string>).value
      const libDir = node.device.library!.path.replace(/[\\/][^\\/]*$/, '')
      // ユーザーの DLL と gcc の実行時の DLL を見つけられるよう、PATH にそれぞれの場所を足して起動する
      const host = await DeviceHost.start(exe, { env: envWithPath([libDir, ...gccBinDir(options.gcc)]) }).catch(err => {
        throw new Error(`「${node.name}」のライブラリを起動できませんでした: ${(err as Error).message}`)
      })
      hosts.push(host)
      host.on('output', line => onOutput(node.id, line))

      behaviors[node.id] = {
        receive: async (ctx, message) => {
          const result = await host.receive(names.get(message.from) ?? message.from, message.bytes)
          if (result.ret > 0) ctx.send(message.from, result.resp)
          else if (result.ret < 0) throw new Error(`on_receive がエラーを返しました（戻り値 ${result.ret}）`)
        },
      }
    }
  } catch (err) {
    await stopAll()
    throw err
  }

  return { behaviors, count: hosts.length, stop: stopAll }
}
