import Reader from './read.worker?worker&inline'
import { parse, resolver, type Item } from './parser.ts'
import type { Files } from './database.ts'

export type Row = Item & { file?: File; overlay?: File; portraitFile?: File }
export function link(items: Item[], files: Files, pkg: string, manual: Map<string, File>): Row[] {
  const get = resolver(files, pkg)
  return items.map((i) => ({
    ...i,
    file: manual.get(i.key) || i.paths.map(get).find(Boolean),
    overlay: i.kind === 'map' ? get(i.foreground) : undefined,
    portraitFile: i.kind === 'token' ? get(i.portrait) || get(i.art) : undefined,
  }))
}

export async function scan(input: Files) {
  const roots = [
    ...new Set(
      [...input.keys()]
        .filter((p) => /(^|\/)(world|module)\.json$/.test(p))
        .map((p) => p.slice(0, p.lastIndexOf('/') + 1)),
    ),
  ].sort((a, b) => a.split('/').length - b.split('/').length)
  if (!roots.length) throw Error('没有找到 world.json 或 module.json')
  const root = roots[0]
  if (roots.some((p) => !p.startsWith(root))) throw Error('发现多个包，请只选择一个世界或模组目录')
  const files: Files = new Map()
  for (const [path, file] of input) if (path.startsWith(root)) files.set(path.slice(root.length), file)
  const data: Files = new Map(
    [...files].filter(([p]) =>
      /^(world\.json|module\.json|image-mapping\.json|data\/(scenes|actors|folders)[./]|packs\/)/.test(p),
    ),
  )
  const result = await new Promise<Awaited<ReturnType<typeof parse>>>((resolve, reject) => {
    let worker: Worker | undefined
    const fallback = () => {
      worker?.terminate()
      parse(data).then(resolve, reject)
    }
    try {
      worker = new Reader()
      worker.onerror = (e) => {
        e.preventDefault()
        fallback()
      }
      worker.onmessage = ({ data }) => {
        worker?.terminate()
        if (data.error) reject(Error(data.error))
        else resolve(data.result)
      }
      worker.postMessage(data)
    } catch {
      fallback()
    }
  })
  return { ...result, files }
}

export async function dropped(entries: FileSystemEntry[]) {
  const files: Files = new Map()
  async function walk(entry: FileSystemEntry) {
    if (entry.isFile) {
      const file = await new Promise<File>((ok, fail) => (entry as FileSystemFileEntry).file(ok, fail))
      files.set(entry.fullPath.slice(1), file)
    } else {
      const reader = (entry as FileSystemDirectoryEntry).createReader()
      while (true) {
        const batch = await new Promise<FileSystemEntry[]>((ok, fail) => reader.readEntries(ok, fail))
        if (!batch.length) break
        for (const child of batch) await walk(child)
      }
    }
  }
  for (const entry of entries) await walk(entry)
  return files
}

export function folders(rows: Row[]) {
  type Node = { id: string; name: string; parents: string[]; items: Row[] }
  const nodes = new Map<string, Node>()
  for (const row of rows) {
    const parents: string[] = []
    for (const name of [row.group, row.kind === 'map' ? '场景地图' : '角色', ...row.path]) {
      const id = JSON.stringify([row.source, ...parents.map((k) => nodes.get(k)!.name), name])
      const node = nodes.get(id) || { id, name, parents: [...parents], items: [] as Row[] }
      node.items.push(row)
      nodes.set(id, node)
      parents.push(id)
    }
  }
  return [...nodes.values()].sort((a, b) => {
    const left = [...a.parents, a.id],
      right = [...b.parents, b.id]
    for (let i = 0; i < Math.min(left.length, right.length); i++)
      if (left[i] !== right[i]) return left[i].localeCompare(right[i], 'zh')
    return left.length - right.length
  })
}
