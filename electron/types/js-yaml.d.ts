// js-yaml（4.x）の型。使う関数だけを宣言する（@types/js-yaml を入れずに済ませるため）
declare module 'js-yaml' {
  /** YAML を読む。書き方の誤りは YAMLException（reason と mark.line（0 始まり）を持つ）を投げる */
  export function load(text: string, options?: { filename?: string; json?: boolean }): unknown
}
