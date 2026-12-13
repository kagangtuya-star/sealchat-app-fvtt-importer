import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import { parse, resolver } from '../src/parser.ts'
import { snappy } from '../src/database.ts'
import { imageFile } from '../src/imageCompression.ts'
import { transfer, uploader } from '../src/queue.ts'

test('upload uses the hashed bytes and deduplicates retries without a VTT write probe', async (t) => {
  globalThis.createImageBitmap = async () => ({ width: 100, height: 100, close() {} })
  t.after(() => delete globalThis.createImageBitmap)
  const file = new File([Uint8Array.of(255, 216, 255, 224)], 'token.jpg', { type: 'image/jpeg' })
  const rows = ['one', 'two'].map((key) => ({ kind: 'token', key, name: key, path: [], file }))
  const calls = [], uploaded = [], results = new Map()
  const client = {
    apps: { resolve: async () => ({
      call: async (method) => {
        calls.push(method)
        return { maxDepth: 5, ids: method === 'import.tokens' ? ['ok'] : [] }
      },
    }) },
    attachments: {
      uploadFile: async (snapshot) => {
        uploaded.push(snapshot)
        if (uploaded.length === 1) throw Object.assign(Error('Embed request failed'), { code: 'INTERNAL_ERROR' })
        return { url: 'https://example.invalid/api/v1/attachment/picture' }
      },
    },
  }
  const upload = uploader(client)
  const run = (items) => transfer(client, 'target', items, { root: '' }, {}, upload, (r, s) => results.set(r.key, s))
  await run(rows.slice(0, 1))
  assert.equal(results.get('one'), '失败：上传图片 · INTERNAL_ERROR')
  assert.deepEqual(calls, ['import.inspect', 'import.prepare'])
  assert.notEqual(uploaded[0], file)
  assert.equal(uploaded[0].name, file.name)
  assert.equal(uploaded[0].type, file.type)
  assert.deepEqual(await uploaded[0].arrayBuffer(), await file.arrayBuffer())
  await run(rows)
  assert.deepEqual([...results.values()], ['完成', '完成'])
  assert.equal(uploaded.length, 2)
})

test('only retry oversize static textures when compression is enabled', async (t) => {
  globalThis.createImageBitmap = async () => ({ width: 6000, height: 4000, close() {} })
  const draws = []
  globalThis.document = {
    createElement: () => ({
      getContext: () => ({ drawImage: (_, x, y, width, height) => draws.push([width, height]) }),
      toBlob: (done, type) => done(new Blob(['small'], { type })),
    }),
  }
  t.after(() => {
    delete globalThis.createImageBitmap
    delete globalThis.document
  })
  const uploads = []
  const upload = uploader({ attachments: {
    uploadFile: async (image) => {
      uploads.push(image.size)
      if (image.size > 5) throw Object.assign(Error('PAYLOAD_TOO_LARGE'), { code: 'PAYLOAD_TOO_LARGE' })
      return { url: 'ok' }
    },
  } })
  const run = (flags, compress) => {
    const file = new File(['RIFF....WEBPVP8X....', Uint8Array.of(flags)], 'map.webp', { type: 'image/webp' })
    const row = { file, kind: 'map', transform: { sx: 1, sy: 1, rotation: 0 } }
    return upload(row, file, { compress }, async () => {}, () => {})
  }
  await assert.rejects(run(0, false), { code: 'PAYLOAD_TOO_LARGE' })
  await assert.rejects(run(2, true), { code: 'PAYLOAD_TOO_LARGE' })
  assert.equal(await run(0, true), 'ok')
  assert.deepEqual(uploads, [21, 21, 21, 5])
  assert.equal(draws.length, 1)
  const [w, h] = draws[0]
  assert.ok(w < 6000 && Math.abs(w / h - 1.5) < 0.001)
})

test('only ambiguous writes need status recovery, and errors identify their stage', async () => {
  const row = { kind: 'map', key: 'one', name: 'map', file: {}, path: [], width: 640, height: 480, walls: [[]], lights: [] }
  let failure, status, result
  const client = { apps: { resolve: async () => ({
    call: async (method) => {
      if (method === failure) throw Object.assign(Error('请求超时'), { code: 'TIMEOUT' })
      return { maxDepth: 5, maxGeometry: 10, ids: method === 'import.status' ? [status] : [], draft: 'draft' }
    },
  }) } }
  const run = () => transfer(client, 'vtt', [row], { root: '' }, {}, async () => 'url', (_, s) => (result = s))
  for (const [op, label] of [['map', '创建地图'], ['geometry', '写入墙体和光照'], ['commit', '提交地图']]) {
    failure = 'import.' + op
    await run()
    assert.equal(result, `失败：${label} · TIMEOUT：请求超时`)
  }
  status = 'saved'
  await run()
  assert.equal(result, '完成')
})

test('local paths, wildcard images, and mismatched legacy extensions', async () => {
  const image = new File([Uint8Array.of(255, 216, 255, 224)], 'Start.png', { type: 'image/png' })
  const resolve = resolver(
    new Map([
      ['a b/Start.png', image],
      ['world.json', image],
    ]),
    'world',
  )
  assert.equal(resolve('worlds/world/a%20b/Start.png?v=2'), image)
  assert.equal(resolve('a b/S*.png'), image)
  for (const p of ['world.json', '../a b/Start.png', 'https://example.invalid/Start.png'])
    assert.equal(resolve(p), undefined)
  const fixed = await imageFile(image)
  assert.equal(fixed.type, 'image/jpeg')
  assert.equal(fixed.name, 'Start.jpeg')
  await assert.rejects(imageFile(new File(['abc'], 'wrong.png')))
})

test('overlapping Snappy copies and malformed input', () => {
  assert.deepEqual([...snappy(Uint8Array.of(6, 0, 65, 5, 1))], Array(6).fill(65))
  assert.throws(() => snappy(Uint8Array.of(6, 0, 65, 5, 0)))
})

for (const [name, maps, tokens] of [
  ['stss', 29, 56],
  ['s1313-xiewuwuxia', 32, 32],
  ['pf2e-ap204-stage-fright', 31, 89],
]) {
  test(name, { skip: !process.env.FVTT_SAMPLES }, async () => {
    const root = process.env.FVTT_SAMPLES + '/' + name
    const files = new Map()
    for (const f of fs.readdirSync(root, { recursive: true, withFileTypes: true })) {
      if (!f.isFile()) continue
      const path = f.parentPath + '/' + f.name
      files.set(path.slice(root.length + 1).replaceAll('\\', '/'), await fs.openAsBlob(path))
    }
    const { items, pkg, warnings } = await parse(files)
    assert.deepEqual(warnings, [])
    const scenes = items.filter((i) => i.kind === 'map'),
      actors = items.filter((i) => i.kind === 'token')
    assert.equal(scenes.length, maps)
    assert.equal(actors.length, tokens)
    const resolve = resolver(files, pkg)
    console.log(
      name,
      'missing',
      items.filter((i) => !i.paths.some(resolve)).length,
      'depth',
      Math.max(...items.map((i) => i.path.length)),
    )
    if (name === 'stss') {
      assert.equal(scenes.find((i) => i.name === 'Troglodyte Caverns').walls.length, 440)
      const walls = scenes.find((i) => i.name === 'Start').walls
      assert.equal(Math.min(...walls.flatMap((w) => [w[0], w[2]])), 0)
    } else if (name.startsWith('s1313')) {
      assert.equal(items.filter((i) => i.duplicate).length, 32)
      const engine = scenes.find((i) => i.name.includes('引擎室') && !i.duplicate)
      assert.equal(engine.lights.length, 1)
      assert.equal(engine.walls.length, 11)
    } else {
      assert.equal(actors.find((i) => i.name === 'Honor Guard').width, 2)
      assert.equal(actors.filter((i) => i.type === 'loot' && !i.hp).length, 23)
      assert.ok(scenes.some((i) => i.lights.some((l) => l.angle === 180)))
    }
  })
}
