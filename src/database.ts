export type Files = Map<string, File>
const utf8 = new TextDecoder('utf-8', { fatal: true })
const limit = 64 * 1024 * 1024
function check(valid: unknown): asserts valid {
  if (!valid) throw Error('数据库记录损坏或超出安全限制')
}

class Reader {
  data: Uint8Array
  pos = 0
  constructor(data: Uint8Array) {
    this.data = data
  }
  get left() {
    return this.data.length - this.pos
  }
  take(n: number) {
    check(n >= 0 && n <= this.left)
    const start = this.pos
    this.pos += n
    return this.data.subarray(start, this.pos)
  }
  byte() {
    check(this.left)
    return this.data[this.pos++]
  }
  uint(n: number) {
    let value = 0
    for (let i = 0; i < n; i++) value += this.byte() * 256 ** i
    return value
  }
  long() {
    const b = this.take(8)
    return new DataView(b.buffer, b.byteOffset, 8).getBigUint64(0, true)
  }
  variable() {
    let v = 0n
    for (let i = 0n; i < 64n; i += 7n) {
      const b = this.byte()
      v |= BigInt(b & 127) << i
      if (b < 128) return v
    }
    throw Error('无效的变长整数')
  }
  number() {
    const v = Number(this.variable())
    check(Number.isSafeInteger(v))
    return v
  }
  slice() {
    return this.take(this.number())
  }
}

export function snappy(data: Uint8Array) {
  const r = new Reader(data),
    size = r.number()
  check(size <= limit)
  const out = new Uint8Array(size)
  let p = 0
  while (r.left) {
    const tag = r.byte(),
      kind = tag & 3,
      n = tag >> 2
    if (!kind) {
      const len = 1 + (n < 60 ? n : r.uint(n - 59))
      check(p + len <= size)
      out.set(r.take(len), p)
      p += len
    } else {
      const len = kind === 1 ? 4 + (n & 7) : 1 + n
      const offset = kind === 1 ? ((tag & 224) << 3) + r.byte() : r.uint(kind === 2 ? 2 : 4)
      check(offset > 0 && offset <= p && p + len <= size)
      // Overlapping copies refer to bytes produced by the same instruction.
      for (let i = 0; i < len; i++, p++) out[p] = out[p - offset]
    }
  }
  check(p === size)
  return out
}

function* records(data: Uint8Array) {
  let parts: Uint8Array[] = [],
    length = 0
  for (let start = 0; start < data.length; start += 32768) {
    const r = new Reader(data.subarray(start, start + 32768))
    while (r.left >= 7) {
      r.take(4)
      const n = r.uint(2),
        type = r.byte()
      if (!type && !n) break
      const bytes = r.take(n)
      if (type === 1) {
        check(!parts.length)
        yield new Reader(bytes)
        continue
      }
      check(type === 2 ? !parts.length : (type === 3 || type === 4) && parts.length)
      parts.push(bytes)
      length += bytes.length
      check(length <= limit)
      if (type === 4) {
        const batch = new Uint8Array(length)
        let p = 0
        for (const part of parts) {
          batch.set(part, p)
          p += part.length
        }
        yield new Reader(batch)
        parts = []
        length = 0
      }
    }
  }
  check(!parts.length)
}

function version(bytes: Uint8Array) {
  const tables = new Set<number>()
  let log = 0,
    prev = -1
  for (const r of records(bytes))
    while (r.left) {
      switch (r.number()) {
        case 1:
          r.slice()
          break
        case 2:
          log = r.number()
          break
        case 3:
        case 4:
          r.variable()
          break
        case 5:
          r.number()
          r.slice()
          break
        case 6:
          r.number()
          tables.delete(r.number())
          break
        case 7:
          r.number()
          tables.add(r.number())
          r.variable()
          r.slice()
          r.slice()
          break
        case 9:
          prev = r.number()
          break
        default:
          throw Error('未知的 LevelDB 版本记录')
      }
    }
  return { tables, log, prev }
}

function* block(file: Uint8Array, handle: Reader) {
  const start = handle.number(),
    end = start + handle.number()
  check(end + 5 <= file.length && file[end] <= 1)
  const raw = file.subarray(start, end)
  const data = file[end] ? snappy(raw) : raw
  const restarts = new Reader(data.subarray(-4)).uint(4)
  check(data.length >= (restarts + 1) * 4)
  const r = new Reader(data.subarray(0, data.length - 4 * (restarts + 1)))
  let key = new Uint8Array(0)
  while (r.left) {
    const shared = r.number(),
      extra = r.number(),
      size = r.number()
    check(shared <= key.length && shared + extra <= 65536)
    const next = new Uint8Array(shared + extra)
    next.set(key.subarray(0, shared))
    next.set(r.take(extra), shared)
    key = next
    yield { key, value: r.take(size) }
  }
}

async function bytes(file?: File) {
  check(file && file.size <= limit)
  return new Uint8Array(await file.arrayBuffer())
}

export async function database(files: Files, path: string, warnings: string[]) {
  const docs = new Map<string, any>()
  if (path.endsWith('.db')) {
    for (const line of utf8.decode(await bytes(files.get(path))).split('\n')) {
      if (!line.trim()) continue
      try {
        const doc = JSON.parse(line)
        if (doc._id) doc.$$deleted ? docs.delete(doc._id) : docs.set(doc._id, doc)
      } catch {
        warnings.push(`${path}：跳过无效记录`)
      }
    }
    return docs
  }
  const prefix = path + '/'
  const current = files.get(prefix + 'CURRENT')
  let active: ReturnType<typeof version> | undefined
  if (current) {
    const name = utf8.decode(await bytes(current)).trim()
    check(/^MANIFEST-\d+$/.test(name))
    active = version(await bytes(files.get(prefix + name)))
  } else warnings.push(`${path}：缺少 CURRENT，已扫描全部数据文件，请核对结果`)
  const latest = new Map<string, { seq: bigint; value?: Uint8Array }>()
  function put(key: Uint8Array, seq: bigint, value?: Uint8Array) {
    const name = utf8.decode(key)
    const old = latest.get(name)
    if (!old || old.seq < seq) latest.set(name, { seq, value: value?.slice() })
  }
  let found = false
  for (const [name, file] of files) {
    if (!name.startsWith(prefix)) continue
    const match = /^(\d+)\.(log|ldb|sst)$/.exec(name.slice(prefix.length))
    if (!match) continue
    const id = Number(match[1])
    if (match[2] === 'log') {
      if (active && id < active.log && id !== active.prev) continue
      for (const r of records(await bytes(file))) {
        let seq = r.long()
        const count = r.uint(4)
        for (let i = 0; i < count; i++) {
          const op = r.byte()
          check(op <= 1)
          put(r.slice(), seq++, op ? r.slice() : undefined)
        }
        check(!r.left)
      }
    } else {
      if (active && !active.tables.delete(id)) continue
      const data = await bytes(file)
      check(new Reader(data.subarray(-8)).long() === 0xdb4775248b80fb57n)
      const footer = new Reader(data.subarray(-48, -8))
      footer.variable()
      footer.variable()
      for (const index of block(data, footer)) {
        for (const { key, value } of block(data, new Reader(index.value))) {
          const tag = new Reader(key.subarray(-8)).long()
          check((tag & 255n) <= 1n)
          put(key.subarray(0, -8), tag >> 8n, tag & 1n ? value : undefined)
        }
      }
    }
    found = true
  }
  if (!found || active?.tables.size) throw Error(`缺少数据文件：${path}`)
  for (const [key, row] of latest) {
    if (!row.value || !/^!(scenes(?:\.(walls|lights|tokens|tiles))?|actors|folders|adventures)!/.test(key)) continue
    docs.set(key, JSON.parse(utf8.decode(row.value)))
  }
  return docs
}
