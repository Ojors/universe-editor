import { describe, expect, it } from 'vitest'
import { TextSnapshotInput } from '../TextSnapshotInput.js'

describe('TextSnapshotInput', () => {
  it('is a read-only snapshot named by its title', () => {
    const input = new TextSnapshotInput('a.ts (abc1234)', 'const a = 1\n', 'src/a.ts', 'c1')
    expect(input.typeId).toBe(TextSnapshotInput.TYPE_ID)
    expect(input.getName()).toBe('a.ts (abc1234)')
    expect(input.label).toBe('a.ts (abc1234)')
    expect(input.isReadonly).toBe(true)
    expect(input.isDirty).toBe(false)
  })

  it('infers the language from the real file name', () => {
    expect(new TextSnapshotInput('a.ts', '', 'src/a.ts', 'k').language).toBe('typescript')
    expect(new TextSnapshotInput('a.unknown', '', 'src/a.unknown', 'k').language).toBe('plaintext')
  })

  it('dedupes by key but keeps different versions of the same file apart', () => {
    const a1 = new TextSnapshotInput('a.ts (v1)', 'one', 'src/a.ts', 'commit-1')
    const a2 = new TextSnapshotInput('a.ts (v1)', 'one', 'src/a.ts', 'commit-1')
    const b = new TextSnapshotInput('a.ts (v2)', 'two', 'src/a.ts', 'commit-2')

    expect(a1.id).toBe(a2.id)
    expect(a1.matches(a2)).toBe(true)
    expect(a1.resource.toString()).toBe(a2.resource.toString())

    // Same file, different commit: a shared resource would make Monaco share
    // one model and show the wrong content in the second tab.
    expect(a1.id).not.toBe(b.id)
    expect(a1.resource.toString()).not.toBe(b.resource.toString())
  })

  it('serves its content via resolve() and treats save as a no-op', async () => {
    const input = new TextSnapshotInput('a.ts', 'export {}\n', 'src/a.ts', 'k')
    expect(await input.resolve()).toBe('export {}\n')
    await expect(input.save()).resolves.toBe(true)
    expect(input.isDirty).toBe(false)
  })

  it('absorbs refreshed content when the tab is reused', async () => {
    const existing = new TextSnapshotInput('a.ts', 'old', 'src/a.ts', 'k')
    const fresh = new TextSnapshotInput('a.ts', 'new', 'src/a.ts', 'k')
    existing.updateFrom(fresh)
    expect(await existing.resolve()).toBe('new')
  })
})
