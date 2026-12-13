// Legacy worlds sometimes store JPEG bytes under a .png name.
export async function imageFile(file: File) {
  const bytes = new Uint8Array(await file.slice(0, 12).arrayBuffer())
  const signature = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')
  const type = signature.startsWith('89504e470d0a1a0a')
    ? 'png'
    : signature.startsWith('ffd8ff')
      ? 'jpeg'
      : /^47494638(37|39)61/.test(signature)
        ? 'gif'
        : /^52494646.{8}57454250/.test(signature)
          ? 'webp'
          : ''
  if (!type) throw Error(`图片格式不支持：${file.name}`)
  const mime = `image/${type}`
  return file.type === mime ? file : new File([file], `${file.name.replace(/\.[^.]+$/, '')}.${type}`, { type: mime })
}

async function staticImage(file: File, retry: boolean) {
  if (file.type === 'image/webp' && retry) {
    const header = new DataView(await file.slice(0, 21).arrayBuffer())
    if (header.byteLength < 21) return false
    const chunk = header.getUint32(12)
    // VP8 and VP8L are still images. Extended WebP stores the animation flag in VP8X.
    return chunk === 0x56503820 || chunk === 0x5650384c || (chunk === 0x56503858 && !(header.getUint8(20) & 2))
  }
  if ((!retry && file.size < 100 * 1024) || !['image/png', 'image/jpeg'].includes(file.type)) return false
  const data = new DataView(await file.slice(0, 65536).arrayBuffer())
  if (file.type === 'image/jpeg') return data.getUint16(0) === 0xffd8
  if (data.getUint32(0) !== 0x89504e47 || data.getUint32(4) !== 0x0d0a1a0a) return false
  // APNG places acTL before IDAT. Keep the original if the bounded scan is inconclusive.
  for (let i = 8; i + 8 <= data.byteLength; i += data.getUint32(i) + 12) {
    const type = data.getUint32(i + 4)
    if (type === 0x6163544c) return false // acTL
    if (type === 0x49444154) return true // IDAT
  }
  return false
}

export async function prepareImage(file: File, map: boolean, compress: boolean, onEncode: () => void, retry = false) {
  const bitmap = await createImageBitmap(file)
  const original = { file, width: bitmap.width, height: bitmap.height }
  const longest = Math.max(bitmap.width, bitmap.height)
  let canvas: HTMLCanvasElement | undefined
  try {
    if (bitmap.width * bitmap.height > 64 * 1024 * 1024) throw Error('图片超过 64 MP')
    if (map && (Math.min(bitmap.width, bitmap.height) < 64 || longest > 16384))
      throw Error('地图边长需在 64 到 16384 像素之间')
    const pixels = bitmap.width * bitmap.height
    if (!compress || (!retry && pixels > 32 * 1024 * 1024)) return original
    try {
      if (!(await staticImage(file, retry))) return original
      onEncode()
      // Only the texture shrinks, never the scene or its geometry.
      const scale = Math.min(map ? 1 : 2048 / longest, retry ? Math.sqrt((16 * 1024 * 1024) / pixels) : 1)
      canvas = document.createElement('canvas')
      const width = (canvas.width = Math.max(1, Math.round(bitmap.width * scale)))
      const height = (canvas.height = Math.max(1, Math.round(bitmap.height * scale)))
      const ctx = canvas.getContext('2d')
      if (!ctx) return original
      ctx.imageSmoothingQuality = 'high'
      ctx.drawImage(bitmap, 0, 0, width, height)
      const blob = await new Promise<Blob | null>((resolve) =>
        canvas!.toBlob(resolve, 'image/webp', retry ? 0.78 : map ? 0.9 : 0.85),
      )
      if (blob?.type !== 'image/webp' || !blob.size || blob.size >= file.size) return original
      const name = file.name.replace(/\.[^.]+$/, '') + '.webp'
      return { file: new File([blob], name, { type: blob.type }), width, height }
    } catch {
      return original
    }
  } finally {
    bitmap.close()
    if (canvas) canvas.width = canvas.height = 0
  }
}
