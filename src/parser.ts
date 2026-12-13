import { database, type Files } from './database.ts'

type Doc = Record<string, any>
const num = (x: unknown, fallback = 0) => (typeof x === 'number' && Number.isFinite(x) ? x : fallback)
const positive = (x: unknown, fallback: number) => (num(x) > 0 ? Number(x) : fallback)
const sizes: Record<string, number> = { tiny: 0.5, sm: 1, med: 1, lg: 2, huge: 3, grg: 4 }

function pathOf(doc: Doc, folders: Map<string, Doc>, warnings: string[]) {
  const path: string[] = [],
    seen = new Set<string>()
  let id = doc.folder
  while (id) {
    const folder = folders.get(id)
    if (!folder || seen.has(id) || path.length >= 32) {
      warnings.push('目录引用异常')
      break
    }
    seen.add(id)
    path.unshift(folder.name)
    id = folder.folder ?? folder.parent
  }
  return path
}

function actor(a: Doc, system: string, art: Doc) {
  const sys = a.system ?? a.data ?? {},
    token = a.prototypeToken ?? a.token ?? {}
  const hp = sys.attributes?.hp ?? sys.attribs?.hp ?? sys.health ?? sys.hp
  const size = sys.traits?.size
  const linked = system === 'pf2e' && token.flags?.pf2e?.linkToActorSize !== false
  const dim = linked && sizes[size?.value ?? size]
  const source = (a._stats?.compendiumSource || a.flags?.core?.sourceId || '').split('.')
  const mapping = art[source[2]]?.[source.at(-1)]
  const portrait = a.img || mapping?.actor
  return {
    kind: 'token' as const,
    type: a.type || 'other',
    width: dim || positive(token.width, 1),
    height: dim || positive(token.height, 1),
    hp: Number.isFinite(hp?.value ?? hp?.max)
      ? {
          value: hp.value ?? hp.max,
          max: hp.max ?? hp.value,
          temp: num(hp.temp),
        }
      : null,
    paths: [token.texture?.src || token.img, mapping?.token?.img, portrait, mapping?.actor],
    portrait,
    art: mapping?.actor,
  }
}

function scene(s: Doc, warnings: string[]) {
  const g = s.grid ?? {},
    bg = s.background ?? {}
  const width = positive(s.width, 0),
    height = positive(s.height, 0)
  const size = positive(g.size ?? g, 100),
    padding = Math.max(0, num(s.padding, 0.25))
  const distance = positive(g.distance ?? s.gridDistance, 5)
  const dx = num(bg.offsetX ?? s.shiftX),
    dy = num(bg.offsetY ?? s.shiftY)
  const x = Math.ceil((width * padding) / size) * size + dx
  const y = Math.ceil((height * padding) / size) * size + dy
  const type = ['none', 'square', 'hexHorizontal', 'hexHorizontal', 'hexVertical', 'hexVertical'][
    g.type ?? s.gridType ?? 1
  ]
  if (!type || type.startsWith('hex')) warnings.push('特殊网格需复核偏移')
  const grid = { type: type || 'none', size, x: -dx, y: -dy, distance, unit: g.units || s.gridUnits || 'ft' }
  const tile = s.tiles?.find((t: Doc) => t.width >= width && t.height >= height)
  const path = bg.src || s.img || tile?.texture?.src || tile?.img
  if (!bg.src && !s.img && path) warnings.push('使用瓦片作为底图')
  const walls = (s.walls || []).flatMap((w: Doc) => {
    if (w.c?.length !== 4 || !w.c.every(Number.isFinite)) {
      warnings.push('无效墙体')
      return []
    }
    const [a, b, c, d] = w.c
    const sight = w.sight ?? (w.sense === 0 ? 0 : w.sense === 2 ? 10 : 20)
    if (!sight && !w.move && !w.door && !w.light) return []
    if (w.dir || ![0, 20].includes(sight) || w.door === 2 || w.ds === 2 || (w.light != null && w.light !== sight))
      warnings.push('特殊墙体或门锁按普通遮挡近似')
    return [[a - x, b - y, c - x, d - y, w.door ? 1 : !sight ? 2 : 0, w.ds === 1 || !sight ? 1 : 0]]
  }) as number[][]
  const lights = (s.lights || []).map((l: Doc) => {
    const config = l.config || l
    const negative = config.negative || config.luminosity < 0 || config.dim < 0 || config.bright < 0
    if (negative) warnings.push('负光源已停用')
    if (l.walls === false || l.t === 'u') warnings.push('穿墙光按普通光源处理')
    const color = config.color || l.tintColor
    return {
      x: l.x - x,
      y: l.y - y,
      bright: Math.abs(num(config.bright)) / distance,
      dim: Math.abs(num(config.dim)) / distance,
      color: typeof color === 'string' && /^#[0-9a-f]{6}$/i.test(color) ? color : '#ffffff',
      alpha: num(config.alpha ?? l.tintAlpha, 0.5),
      angle: positive(config.angle, 360),
      rotation: (num(l.rotation) + 180) % 360,
      off: !!(negative || l.hidden),
    }
  }) as Light[]
  const placements = (s.tokens || []).map((t: Doc) => ({
    actor: t.actorId,
    x: t.x - x + (positive(t.width, 1) * size) / 2,
    y: t.y - y + (positive(t.height, 1) * size) / 2,
    hidden: !!t.hidden,
    rotation: num(t.rotation),
    name: t.name,
  })) as Placement[]
  return {
    kind: 'map' as const,
    type: '地图',
    width,
    height,
    grid,
    walls,
    lights,
    placements,
    dark:
      !(s.environment?.globalLight?.enabled ?? s.globalLight) &&
      (lights.length > 0 || (s.environment?.darknessLevel ?? s.darkness) > 0),
    paths: [path],
    foreground: s.foreground,
    transform: { sx: num(bg.scaleX, 1), sy: num(bg.scaleY, 1), rotation: num(bg.rotation) },
  }
}
export type Light = {
  x: number
  y: number
  bright: number
  dim: number
  angle: number
  rotation: number
  color: string
  alpha: number
  off: boolean
}
type Placement = { actor: string; x: number; y: number; hidden: boolean; rotation: number; name: string }
export type Item = (ReturnType<typeof scene> | ReturnType<typeof actor>) & {
  key: string
  id: string
  source: string
  group: string
  name: string
  path: string[]
  warnings: string[]
  duplicate: boolean
}

function collection(db: Map<string, Doc>, name: string) {
  const results: Doc[] = []
  for (const [key, doc] of db) {
    if (key.startsWith('!') && !key.startsWith(`!${name}!`)) continue
    if (name === 'scenes')
      for (const field of ['walls', 'lights', 'tokens', 'tiles']) {
        doc[field] = (doc[field] || []).map((v: any) =>
          typeof v === 'string' ? db.get(`!scenes.${field}!${doc._id}.${v}`) : v,
        )
        if (doc[field].some((v: any) => !v)) throw Error(`${doc.name}：缺少 ${field} 子文档`)
      }
    results.push(doc)
  }
  return results
}

export async function parse(files: Files) {
  const json = async (path: string) => {
    const file = files.get(path)
    if (file && file.size > 8 * 1024 * 1024) throw Error(`清单过大：${path}`)
    return file && JSON.parse((await file.text()).replace(/^\uFEFF/, ''))
  }
  const world = await json('world.json'),
    mod = await json('module.json'),
    manifest = world || mod
  if (!manifest) throw Error('未找到 world.json 或 module.json')
  const pkg = String(manifest.id || manifest.name || manifest.title)
  const system = manifest.system || manifest.relationships?.systems?.[0]?.id
  const art = (await json('image-mapping.json')) || {}
  const items: Item[] = [],
    warnings: string[] = [],
    worldKeys = new Set<string>()
  function add(source: string, group: string, data: Doc) {
    const folders = new Map<string, Doc>((data.folders || []).map((f: Doc) => [f._id, f]))
    for (const field of ['scenes', 'actors']) {
      for (const doc of (data[field] || []).sort((a: Doc, b: Doc) => num(a.sort) - num(b.sort))) {
        const issues: string[] = []
        const detail = field === 'scenes' ? scene(doc, issues) : actor(doc, system, art)
        const id = String(doc._id),
          local = `${field}:${id}`
        const path = pathOf(doc, folders, issues)
        items.push({
          ...detail,
          group,
          source,
          name: String(doc.name || id),
          id,
          path,
          key: JSON.stringify([pkg, source, field, id]),
          warnings: [...new Set(issues)],
          duplicate: worldKeys.has(local),
        })
        if (source === 'world') worldKeys.add(local)
      }
    }
  }
  if (world) {
    const data: Doc = {}
    for (const name of ['folders', 'scenes', 'actors']) {
      const path = 'data/' + name
      const modern = [...files.keys()].some((k) => k.startsWith(path + '/'))
      if (modern || files.has(path + '.db'))
        data[name] = collection(await database(files, modern ? path : path + '.db', warnings), name)
    }
    add('world', '世界数据', data)
  }
  const seen = new Set<string>()
  for (const pack of [...(world?.packs || []), ...(mod?.packs || [])]) {
    const field = ({ Scene: 'scenes', Actor: 'actors', Adventure: 'adventures' } as Record<string, string>)[
      pack.type || pack.entity
    ]
    const path = pack.path?.replace(/^\.\/|\/$/g, '')
    if (!field || !path?.startsWith('packs/') || seen.has(path)) continue
    seen.add(path)
    try {
      const db = await database(files, path, warnings)
      const docs = collection(db, field)
      if (field === 'adventures') for (const a of docs) add(`${path}/${a._id}`, a.name, a)
      else
        add(path, pack.label || path, {
          [field]: docs,
          folders: path.endsWith('.db') ? [] : collection(db, 'folders'),
        })
    } catch (e) {
      warnings.push(`${path}：${e}`)
    }
  }
  if (!items.length) throw Error(warnings.join('；') || '未找到场景或角色')
  return { pkg, title: String(manifest.title || pkg), system, items, warnings }
}

export function resolver(files: Files, pkg: string) {
  const lower = new Map([...files.keys()].map((path) => [path.toLowerCase(), path]))
  return (raw: unknown) => {
    if (!raw || typeof raw !== 'string') return
    let path: string
    try {
      path = decodeURIComponent(raw.split(/[?#]/)[0])
        .replaceAll('\\', '/')
        .replace(/^\.?\//, '')
    } catch {
      return
    }
    if (path.includes(':') || path.split('/').includes('..') || !/\.(?:png|jpe?g|webp|gif)$/i.test(path)) return
    const parts = path.split('/')
    const candidates = [path]
    if (['modules', 'worlds'].includes(parts[0]) && parts[1] === pkg) candidates.unshift(parts.slice(2).join('/'))
    for (const key of candidates) {
      const star = key.indexOf('*')
      const match =
        star < 0
          ? lower.get(key.toLowerCase())
          : [...files.keys()].find((k) => k.startsWith(key.slice(0, star)) && k.endsWith(key.slice(star + 1)))
      const file = files.get(key) || (match && files.get(match))
      if (file) return file
    }
  }
}
