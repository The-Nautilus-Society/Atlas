'use strict'

const sharp = require('sharp')
const maxPixels = 16 * 1024 * 1024
const options = { animated: true, limitInputPixels: maxPixels, failOn: 'warning' }

// Use the installed libvips/WebP encoder only. GIF frames are already
// palette-limited; lossless WebP avoids another generation of image loss.
// Keep the GIF if the encode offers no savings or cannot retain animation.
async function gifToSmallerWebp(bytes, signal) {
  try {
    signal?.throwIfAborted()
    const image = sharp(bytes, options)
    const meta = await image.metadata()
    if (meta.format !== 'gif' || !(meta.pages > 1) || !Number.isInteger(meta.loop) || meta.delay?.length!==meta.pages ||
        meta.width * (meta.pageHeight || meta.height) * meta.pages > maxPixels) return null
    const webp = await image.webp({ lossless: true, effort: 4, loop: meta.loop, delay: meta.delay }).toBuffer()
    signal?.throwIfAborted()
    if (webp.length > bytes.length * 0.95) return null
    const decoded = sharp(webp, options)
    const out = await decoded.metadata()
    if (out.format !== 'webp' || out.pages !== meta.pages || out.width !== meta.width ||
        out.pageHeight !== meta.pageHeight || out.loop !== meta.loop ||
        !!out.hasAlpha !== !!meta.hasAlpha || JSON.stringify(out.delay) !== JSON.stringify(meta.delay)) return null
    // Compare all decoded frame pixels. Invisible RGB under fully transparent
    // pixels is immaterial, but alpha and every visible color must be exact.
    const inputPixels = await sharp(bytes, options).ensureAlpha().raw().toBuffer()
    const outputPixels = await decoded.ensureAlpha().raw().toBuffer()
    signal?.throwIfAborted()
    if (inputPixels.length !== outputPixels.length) return null
    if(!inputPixels.equals(outputPixels))for(let i=0;i<inputPixels.length;i+=4) {
      if(inputPixels[i+3]!==outputPixels[i+3])return null
      if(inputPixels[i+3]&&(inputPixels[i]!==outputPixels[i]||inputPixels[i+1]!==outputPixels[i+1]||inputPixels[i+2]!==outputPixels[i+2]))return null
    }
    signal?.throwIfAborted()
    return { bytes: webp, meta: out }
  } catch (error) {
    if (signal?.aborted) throw error
    return null
  }
}

module.exports = { gifToSmallerWebp }
