import { describe, it, expect } from 'vitest'
import { parseHex, toBytes, toHex } from './payload'

describe('parseHex', () => {
  it('空白区切り・連続・0x 付きカンマ区切りを受け付ける', () => {
    expect(toHex(parseHex('01 02 ff'))).toBe('01 02 FF')
    expect(toHex(parseHex('0102ff'))).toBe('01 02 FF')
    expect(toHex(parseHex('0x01,0x02, 0xAB'))).toBe('01 02 AB')
  })

  it('空文字は 0 バイト', () => {
    expect(parseHex('').length).toBe(0)
  })

  it('16進以外の文字はエラー', () => {
    expect(() => parseHex('0g')).toThrow(/0-9/)
  })

  it('桁数が奇数ならエラー', () => {
    expect(() => parseHex('123')).toThrow(/奇数/)
  })
})

describe('toBytes', () => {
  it('テキストは UTF-8 にする', () => {
    expect(toHex(toBytes({ text: 'あ' }))).toBe('E3 81 82')
  })

  it('HEX はバイト列にする', () => {
    expect(toHex(toBytes({ hex: '7E 00' }))).toBe('7E 00')
  })
})
