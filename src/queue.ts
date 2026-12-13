import type { ChannelEmbedClient } from '@sealchat/channel-app-sdk'
import { imageFile, prepareImage } from './imageCompression.ts'
import type { Row } from './source'

export type Options = {
  compress: boolean
  overlay: boolean
  placements: boolean
  placeholder: boolean
  vision: boolean
  root: string
}
export type Control = { paused: boolean; cancelled: boolean }
export const appId = 'sealchat.app.sealchat-vtt'
export function selection(rows: Row[], all: Row[], placements: boolean) {
  const needed = new Set<string>()
  if (placements)
    for (const row of rows)
      if (row.kind === 'map') for (const p of row.placements) needed.add(JSON.stringify([row.source, p.actor]))
  return [
    ...new Set([...rows, ...all.filter((r) => r.kind === 'token' && needed.has(JSON.stringify([r.source, r.id])))]),
  ]
}
async function hash(input: string | ArrayBuffer) {
  const data = typeof input === 'string' ? new TextEncoder().encode(input) : input
  if (!crypto.subtle) throw Error('请在 HTTPS 或 localhost 打开应用')
  const digest = await crypto.subtle.digest('SHA-256', data)
  return Array.from(new Uint8Array(digest), (n) => n.toString(16).padStart(2, '0')).join('')
}
async function compose(row: Row, file: File, overlay: boolean) {
  if (row.kind !== 'map') return file
  const { sx, sy, rotation } = row.transform
  if (sx === 1 && sy === 1 && !rotation && !(overlay && row.overlay)) return file
  if (row.width * row.height > 64 * 1024 * 1024) throw Error('合成图超过 64 MP')
  const canvas = document.createElement('canvas')
  const w = (canvas.width = row.width),
    h = (canvas.height = row.height)
  const ctx = canvas.getContext('2d')!
  try {
    for (const source of [file, overlay && row.overlay && (await imageFile(row.overlay))]) {
      if (!source) continue
      const img = await createImageBitmap(source)
      ctx.save()
      ctx.translate(w / 2, h / 2)
      ctx.rotate((rotation * Math.PI) / 180)
      ctx.scale(sx, sy)
      ctx.drawImage(img, -w / 2, -h / 2, w, h)
      ctx.restore()
      img.close()
    }
    const blob = await new Promise<Blob>((ok, fail) =>
      canvas.toBlob((b) => (b ? ok(b) : fail(Error('合成失败'))), 'image/webp', 0.92),
    )
    return new File([blob], 'map.webp', { type: blob.type })
  } finally {
    canvas.width = canvas.height = 0
  }
}

export function uploader(client: ChannelEmbedClient) {
  const uploads = new Map<string, Promise<string>>()
  let processing: Promise<void> = Promise.resolve()
  function serial<T>(prepare: () => Promise<T>) {
    const work = processing.then(prepare)
    processing = work.then(
      () => {},
      () => {},
    )
    return work
  }
  return async (row: Row, file: File, options: Options, wait: () => Promise<void>, stage: (s: string) => void) => {
    const primary = row.kind === 'map' && row.file === file
    const label = file === row.file ? '图片' : '立绘'
    const limit = 16 * 1024 * 1024
    const send = async (ready: File) => {
      stage('上传' + label)
      if (ready.size > limit) throw Object.assign(Error('图片超过 16 MiB'), { code: 'PAYLOAD_TOO_LARGE' })
      const bytes = await ready.arrayBuffer()
      const id = await hash(bytes)
      await wait()
      let url = uploads.get(id)
      if (!url) {
        // Pass exactly the hashed bytes across the sandbox, not a directory-backed File.
        const snapshot = new File([bytes], ready.name, { type: ready.type })
        url = client.attachments.uploadFile(snapshot, { filename: snapshot.name }).then((a) => a.url)
        uploads.set(id, url)
        url.catch(() => uploads.delete(id))
      }
      return url
    }
    const ready = await serial(async () => {
      await wait()
      stage('检查' + label)
      if (file.size > 128 * 1024 * 1024) throw Error('原图超过 128 MiB')
      const image = await imageFile(file)
      const source = primary ? await compose(row, image, options.overlay) : image
      return (await prepareImage(source, primary, options.compress, () => stage('压缩' + label))).file
    })
    try {
      return await send(ready)
    } catch (e: any) {
      if (!options.compress || e?.code !== 'PAYLOAD_TOO_LARGE') throw e
      const smaller = await serial(async () => {
        await wait()
        return (await prepareImage(ready, primary, true, () => stage('重新压缩' + label), true)).file
      })
      if (smaller === ready) throw e
      return send(smaller)
    }
  }
}

export async function transfer(
  client: ChannelEmbedClient,
  instanceId: string,
  rows: Row[],
  options: Options,
  control: Control,
  upload: ReturnType<typeof uploader>,
  report: (r: Row, s: string) => void,
) {
  const wait = async () => {
    while (control.paused && !control.cancelled) await new Promise((r) => setTimeout(r, 100))
    if (control.cancelled) throw Error('已取消')
  }
  const target = await client.apps.resolve({ appId, instanceId })
  const call = async (method: string, input: unknown, write = false) => {
    await wait()
    const requestId = write ? crypto.randomUUID() : undefined
    return target.call<any>('import.' + method, JSON.parse(JSON.stringify(input)), { requestId })
  }
  const limits = await call('inspect', {})
  const ids = new Map<string, string>()
  const tasks = await Promise.all(
    rows.map(async (row) => {
      const key = await hash(row.key)
      const path = [...(options.root.trim() ? [options.root.trim()] : []), ...row.path]
      if (!path.length) path.push('未分类')
      return { row, key, path }
    }),
  )
  for (let i = 0; i < tasks.length; i += 200) {
    const batch = tasks.slice(i, i + 200)
    const known = await call('prepare', { keys: batch.map((t) => t.key) })
    batch.forEach(({ row }, j) => {
      if (known.ids[j]) {
        ids.set(row.key, known.ids[j])
        report(row, '已存在')
      }
    })
  }
  // Keep CAS writes ordered, while up to three files are in flight.
  let writes: Promise<void> = Promise.resolve()
  const tokens = new Map(rows.filter((r) => r.kind === 'token').map((r) => [JSON.stringify([r.source, r.id]), r.key]))
  async function run({ row, key, path }: (typeof tasks)[number]) {
    if (ids.has(row.key) || control.cancelled) return
    let step = '检查数据'
    let writing = false
    const stage = (s: string) => {
      step = s
      report(row, s)
    }
    try {
      if (!row.file && (row.kind === 'map' || !options.placeholder)) return stage('跳过：缺图')
      if (path.length > limits.maxDepth || path.some((n) => n.length > 64))
        throw Error('目录超过五层或目录名超过 64 字')
      if (row.name.length > 64) throw Error('名称超过 64 字')
      if (
        row.kind === 'map' &&
        (row.width < 64 ||
          row.height < 64 ||
          Math.max(row.width, row.height) > 16384 ||
          row.walls.length + row.lights.length > limits.maxGeometry)
      )
        throw Error('地图尺寸或几何数量超过限制')
      const url = row.file ? await upload(row, row.file, options, wait, stage) : ''
      const portrait =
        row.portraitFile && row.portraitFile !== row.file
          ? await upload(row, row.portraitFile, options, wait, stage)
          : undefined
      const base = { key, path, name: row.name, url, width: row.width, height: row.height }
      const commit = writes.then(async () => {
        writing = true
        if (row.kind === 'token') {
          stage('写入角色')
          const result = await call(
            'tokens',
            { items: [{ ...base, category: row.type, portrait, hp: row.hp }] },
            true,
          )
          ids.set(row.key, result.ids[0])
        } else {
          stage('创建地图')
          const pieces = options.placements
            ? row.placements.flatMap((p) => {
                const asset = ids.get(tokens.get(JSON.stringify([row.source, p.actor])) || '')
                return asset && p.x >= 0 && p.y >= 0 && p.x <= row.width && p.y <= row.height ? [{ ...p, asset }] : []
              })
            : []
          const items = [...row.walls, ...row.lights]
          const result = await call(
            'map',
            { ...base, grid: row.grid, dark: row.dark, vision: options.vision, pieces, count: items.length },
            true,
          )
          if (!result.id) {
            if (items.length) stage('写入墙体和光照')
            for (let offset = 0; offset < items.length; offset += 160)
              await call('geometry', { draft: result.draft, offset, items: items.slice(offset, offset + 160) }, true)
            stage('提交地图')
            await call('commit', { draft: result.draft }, true)
          }
          if (options.placements && pieces.length < row.placements.length)
            return stage(`完成，跳过 ${row.placements.length - pieces.length} 枚缺失或越界棋子`)
        }
        stage('完成')
      })
      writes = commit.catch(() => {})
      await commit
    } catch (e: any) {
      if (control.cancelled) return stage('已取消')
      // A timeout may follow a successful commit. Never blindly replay the write.
      if (writing) {
        try {
          const status = await call('status', { keys: [key] })
          if (status.ids[0]) {
            ids.set(row.key, status.ids[0])
            return stage('完成')
          }
        } catch {
          /* Keep the original error for the operator. */
        }
      }
      const code = typeof e?.code === 'string' ? e.code : ''
      const message = e?.message || String(e)
      const detail = code && (message === 'Embed request failed' || message === code) ? '' : message
      stage(`失败：${step} · ${[code, detail].filter(Boolean).join('：')}`)
    }
  }
  for (const kind of ['token', 'map']) {
    const remaining = tasks.filter((t) => t.row.kind === kind)
    await Promise.all(
      Array.from({ length: 3 }, async () => {
        while (remaining.length && !control.cancelled) await run(remaining.shift()!)
      }),
    )
  }
}
