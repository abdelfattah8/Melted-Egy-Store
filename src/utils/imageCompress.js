/**
 * Re-encodes an image in the browser as a JPEG at most `maxWidth` px wide and under
 * `maxBytes`. Lowers the quality first, then the size. Throws if the file can't be decoded.
 */
export async function compressImage(file, { maxWidth = 1200, maxBytes = 500 * 1024 } = {}) {
  const url = URL.createObjectURL(file)
  try {
    const img = await new Promise((resolve, reject) => {
      const i = new Image()
      i.onload  = () => resolve(i)
      i.onerror = () => reject(new Error('decode_failed'))
      i.src = url
    })
    let width = Math.min(maxWidth, img.naturalWidth)
    const canvas = document.createElement('canvas')
    const ctx    = canvas.getContext('2d')
    while (width >= 200 || width === img.naturalWidth) {
      canvas.width  = Math.max(1, Math.round(width))
      canvas.height = Math.max(1, Math.round(img.naturalHeight * width / img.naturalWidth))
      ctx.fillStyle = '#fff'   // transparent PNGs → white, not black
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height)
      for (const quality of [0.85, 0.72, 0.6]) {
        const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality))
        if (blob && blob.size < maxBytes) return blob
      }
      width = Math.floor(width * 0.8)
    }
    throw new Error('too_large')
  } finally {
    URL.revokeObjectURL(url)
  }
}
