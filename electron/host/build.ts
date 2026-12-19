import fs from 'node:fs'
import path from 'node:path'
import { execFile } from 'node:child_process'
import hostSource from './testro2_host.c?raw'
import headerSource from './testro2.h?raw'

/** ビルドにかける時間の上限 */
const BUILD_TIMEOUT_MS = 120_000

/** 既定の gcc（MSYS2 の UCRT64 環境）。Windows 以外（開発・CI）では PATH の gcc */
export const defaultGccPath = (): string =>
  process.platform === 'win32' ? 'C:\\msys64\\ucrt64\\bin\\gcc.exe' : 'gcc'

export type BuildOptions = {
  /** gcc の場所 */
  gcc: string
  /** 実行ファイルなどを置くフォルダ */
  outDir: string
  /** 実行ファイル名に使う識別子（ノードID） */
  id: string
  /** 表示用のノード名（エラーメッセージに使う） */
  nodeName: string
  /** ユーザーのライブラリ（.a / .dll） */
  libraryPath: string
}

const isSharedLibrary = (p: string) => /\.(so|dll)$/i.test(p)

/** ノード ID をファイル名・フォルダ名に使える形にする */
const safeIdOf = (id: string) => id.replace(/[^A-Za-z0-9_-]/g, '_')

/**
 * デバイスホストのソースとヘッダーを、ノードごとのフォルダ（<outDir>/src/<ノードID>）に書き出し、そのフォルダを返す。
 * ノードごとのビルドは並行に動くので、共有のファイルに書くと、ほかのノードの gcc が読んでいる最中に
 * ファイルを書き直して壊してしまう（#89）。ノードごとに分けて、同じファイルを同時に扱わないようにする
 */
export const writeHostSources = (outDir: string, id: string): string => {
  const dir = path.join(outDir, 'src', safeIdOf(id))
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'testro2_host.c'), hostSource)
  fs.writeFileSync(path.join(dir, 'testro2.h'), headerSource)
  return dir
}

const run = (file: string, args: string[], env: NodeJS.ProcessEnv) =>
  new Promise<void>((resolve, reject) => {
    execFile(file, args, { timeout: BUILD_TIMEOUT_MS, env, windowsHide: true, maxBuffer: 10 * 1024 * 1024 }, (err, _stdout, stderr) => {
      if (err) reject(Object.assign(err, { stderr: String(stderr) }))
      else resolve()
    })
  })

/**
 * gcc の bin フォルダとライブラリのフォルダを PATH の先頭に足した環境変数を作る。
 * gcc が内部で使う道具や、ユーザーの DLL・gcc の実行時の DLL を見つけられるようにするため
 */
export const envWithPath = (dirs: string[], base: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv => {
  const env = { ...base }
  // Windows の環境変数名は大文字・小文字を区別しないので、既存の名前（Path など）に合わせる
  const key = Object.keys(env).find(k => k.toUpperCase() === 'PATH') ?? 'PATH'
  env[key] = [...dirs, env[key] ?? ''].filter(Boolean).join(path.delimiter)
  return env
}

/** gcc の bin フォルダ（gcc を名前だけで指定した場合はなし） */
export const gccBinDir = (gcc: string): string[] => (path.isAbsolute(gcc) ? [path.dirname(gcc)] : [])

/**
 * デバイスホストとユーザーのライブラリをリンクして実行ファイルを作り、そのパスを返す。
 * 失敗したら、原因が分かるメッセージのエラーを投げる
 */
export const buildDeviceHost = async (options: BuildOptions): Promise<string> => {
  const { gcc, outDir, id, nodeName, libraryPath } = options
  const label = `「${nodeName}」のライブラリ`

  if (!libraryPath || !fs.existsSync(libraryPath)) {
    throw new Error(`${label}が見つかりません: ${libraryPath}`)
  }
  if (path.isAbsolute(gcc) && !fs.existsSync(gcc)) {
    throw new Error(`gcc が見つかりません: ${gcc}。Settings で MSYS2（UCRT64）の gcc の場所を設定してください`)
  }

  const srcDir = writeHostSources(outDir, id)
  const exe = path.join(outDir, `host-${safeIdOf(id)}${process.platform === 'win32' ? '.exe' : ''}`)
  const libDir = path.dirname(path.resolve(libraryPath))

  const args = (withInit: boolean) => [
    '-g', '-O0',
    // gcc の実行時ライブラリを実行ファイルに含め、必要な DLL を減らす
    '-static-libgcc',
    ...(withInit ? ['-DTESTRO2_HAS_INIT'] : []),
    '-o', exe,
    path.join(srcDir, 'testro2_host.c'),
    path.resolve(libraryPath),
    `-I${srcDir}`,
    // Windows 以外では、実行時に共有ライブラリを見つけられるよう場所を埋め込む（Windows は起動時の PATH で探す）
    ...(isSharedLibrary(libraryPath) && process.platform !== 'win32' ? [`-Wl,-rpath,${libDir}`] : []),
  ]
  const env = envWithPath(gccBinDir(gcc))

  try {
    // testro2_init は任意なので、まずあるものとしてリンクし、ないと分かったら付けずにリンクし直す
    // （弱いシンボルは DLL と組み合わせると働かないことがあるため、この方法にしている）
    try {
      await run(gcc, args(true), env)
    } catch (err) {
      const stderr = (err as { stderr?: string }).stderr ?? ''
      if (!/testro2_init/.test(stderr) || /on_receive/.test(stderr)) throw err
      await run(gcc, args(false), env)
    }
  } catch (err) {
    const e = err as NodeJS.ErrnoException & { stderr?: string; killed?: boolean }
    if (e.code === 'ENOENT') {
      throw new Error(`gcc が見つかりません: ${gcc}。Settings で MSYS2（UCRT64）の gcc の場所を設定してください`)
    }
    if (e.killed) throw new Error(`${label}のビルドが時間内に終わりませんでした`)
    const detail = (e.stderr ?? '').trim()
    const hint = /on_receive/.test(detail) ? '（ライブラリに on_receive 関数がありません。testro2.h を参照してください）' : ''
    throw new Error(`${label}のビルドに失敗しました${hint}\n${detail}`)
  }
  return exe
}
