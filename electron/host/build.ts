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

/**
 * デバイスホストのビルド先（#67）。保存済みのプロジェクトなら、プロジェクトファイルと同じフォルダの `.testro2/host`。
 * 未保存なら fallback（アプリのデータフォルダなど）
 */
export const hostBuildDir = (projectFile: string | null, fallback: string): string =>
  (projectFile ? path.join(path.dirname(projectFile), '.testro2', 'host') : fallback)

/** 実行ファイル名の先頭（`host-<ノード名>`） */
const HOST_PREFIX = 'host-'

/** ノード名を、ファイル名・フォルダ名に使える形にする（Windows で使えない文字・末尾の点と空白を _ にする） */
export const fileStemOf = (name: string): string =>
  // eslint-disable-next-line no-control-regex
  name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').replace(/[. ]+$/, m => '_'.repeat(m.length)) || '_'

/**
 * ノードごとの、ビルドに使う名前（ノードID → 名前）。ノード名から作る（#67。gdb でアタッチするときに、どのノードか分かるように）。
 * ノード名は重ならないが、置き換えた結果が重なる場合（`a/b` と `a_b` など。Windows は大文字・小文字も区別しない）は、
 * 後のノードにノードID を足して重ならないようにする（同じファイルを並行にビルドしないため）
 */
export const fileStemsOf = (nodes: { id: string; name: string }[]): Map<string, string> => {
  const stems = new Map<string, string>()
  const used = new Set<string>()
  for (const n of nodes) {
    let stem = fileStemOf(n.name)
    if (used.has(stem.toLowerCase())) stem = `${stem}-${fileStemOf(n.id)}`
    used.add(stem.toLowerCase())
    stems.set(n.id, stem)
  }
  return stems
}

/** 実行ファイルのパス（`<outDir>/host-<名前>.exe`。Windows 以外は拡張子なし） */
export const hostExePath = (outDir: string, stem: string): string =>
  path.join(outDir, `${HOST_PREFIX}${stem}${process.platform === 'win32' ? '.exe' : ''}`)

/**
 * 今のノードのものではない、前に作った実行ファイルとソースのフォルダを消す（ノード名を変えた・ノードを消したとき）。
 * 消せないもの（ほかで使用中など）はそのままにする
 */
export const removeStaleHosts = (outDir: string, stems: Iterable<string>): void => {
  const keep = new Set([...stems].map(s => s.toLowerCase()))
  const stemOfExe = (file: string) => file.slice(HOST_PREFIX.length).replace(/\.exe$/i, '').toLowerCase()
  const remove = (p: string) => {
    try {
      fs.rmSync(p, { recursive: true, force: true })
    } catch {
      // 使用中などで消せなければ残す（ビルドには影響しない）
    }
  }
  const list = (dir: string) => {
    try {
      return fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return []
    }
  }
  for (const e of list(outDir)) {
    if (e.isFile() && e.name.startsWith(HOST_PREFIX) && !keep.has(stemOfExe(e.name))) remove(path.join(outDir, e.name))
  }
  for (const e of list(path.join(outDir, 'src'))) {
    if (e.isDirectory() && !keep.has(e.name.toLowerCase())) remove(path.join(outDir, 'src', e.name))
  }
}

export type BuildOptions = {
  /** gcc の場所 */
  gcc: string
  /** 実行ファイルなどを置くフォルダ */
  outDir: string
  /** 実行ファイル名・ソースのフォルダ名に使う名前（fileStemsOf で作る。ファイル名に使える形） */
  fileStem: string
  /** 表示用のノード名（エラーメッセージに使う） */
  nodeName: string
  /** ユーザーのライブラリ（.a / .dll） */
  libraryPath: string
  /** カバレッジを取る（#70）。gcov の実行時ライブラリ（-lgcov）をリンクする */
  coverage?: boolean
}

const isSharedLibrary = (p: string) => /\.(so|dll)$/i.test(p)

/**
 * デバイスホストのソースとヘッダーを、ノードごとのフォルダ（<outDir>/src/<名前>）に書き出し、そのフォルダを返す。
 * ノードごとのビルドは並行に動くので、共有のファイルに書くと、ほかのノードの gcc が読んでいる最中に
 * ファイルを書き直して壊してしまう（#89）。ノードごとに分けて、同じファイルを同時に扱わないようにする
 */
export const writeHostSources = (outDir: string, fileStem: string): string => {
  const dir = path.join(outDir, 'src', fileStemOf(fileStem))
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
  const { gcc, outDir, fileStem, nodeName, libraryPath, coverage } = options
  const label = `「${nodeName}」のライブラリ`

  if (!libraryPath || !fs.existsSync(libraryPath)) {
    throw new Error(`${label}が見つかりません: ${libraryPath}`)
  }
  if (path.isAbsolute(gcc) && !fs.existsSync(gcc)) {
    throw new Error(`gcc が見つかりません: ${gcc}。Settings で MSYS2（UCRT64）の gcc の場所を設定してください`)
  }

  const srcDir = writeHostSources(outDir, fileStem)
  const exe = hostExePath(outDir, fileStemOf(fileStem))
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
    // カバレッジ（#70）：ホストのソースは計測せず、ユーザーの計測コード（--coverage でビルドした .a）が使う実行時ライブラリだけを足す。
    // --coverage なしのライブラリでは、使われないので何も変わらない
    ...(coverage ? ['-lgcov'] : []),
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
