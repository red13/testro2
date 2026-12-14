import type { SendData } from './model'

/**
 * '01 02 FF' / '0102ff' / '0x01,0x02' のような HEX 文字列をバイト列にする。
 * 不正な入力はエラーを投げる。
 */
export const parseHex = (input: string): Uint8Array => {
  const digits = input.replace(/0x/gi, '').replace(/[\s,]/g, '')
  if (!/^[0-9a-fA-F]*$/.test(digits)) {
    throw new Error('HEX には 0-9, A-F, 空白, カンマ のみ使えます')
  }
  if (digits.length % 2 !== 0) {
    throw new Error('HEX の桁数が奇数です（1バイト = 2桁）')
  }
  const bytes = new Uint8Array(digits.length / 2)
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(digits.slice(i * 2, i * 2 + 2), 16)
  }
  return bytes
}

/** 送信データをバイト列にする */
export const toBytes = (data: SendData): Uint8Array =>
  'hex' in data ? parseHex(data.hex) : new TextEncoder().encode(data.text)

/** バイト列を '01 02 FF' 形式で表示する */
export const toHex = (bytes: Uint8Array): string =>
  Array.from(bytes, b => b.toString(16).padStart(2, '0').toUpperCase()).join(' ')
