import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createDefaultArchitecture } from '../../src/shared/model'
import { formatIssue } from '../../src/shared/scenario'
import { parseScenarioText } from './scenarios'

// サンプルのシナリオ（samples/zonal/scenarios）が、新しいプロジェクトの構成（ゾーン型、#64）で
// 誤りなく読めることを確かめる。既定の構成のノード名・役割・コネクションを変えたときに、サンプルが壊れないように

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../samples/zonal/scenarios')
const files = fs.readdirSync(dir).filter(f => f.endsWith('.yaml')).sort()

describe('サンプルのシナリオ（samples/zonal）', () => {
  it('4つのシナリオがある', () => {
    expect(files).toEqual(['diag_version.yaml', 'door_unlock.yaml', 'lamp_on.yaml', 'unknown_data.yaml'])
  })

  it('既定の構成（ゾーン型）で、すべて誤りなく読める', () => {
    const architecture = createDefaultArchitecture()
    for (const file of files) {
      const { scenario, issues } = parseScenarioText(fs.readFileSync(path.join(dir, file), 'utf8'), architecture)
      expect(issues.map(i => `${file}: ${formatIssue(i)}`)).toEqual([])
      expect(scenario?.req.length).toBeGreaterThan(0)
    }
  })

  it('id が重ならない', () => {
    const ids = files.map(f => parseScenarioText(fs.readFileSync(path.join(dir, f), 'utf8'), createDefaultArchitecture()).scenario?.id)
    expect(new Set(ids).size).toBe(files.length)
  })
})
