import {expect,test} from 'vitest'
import sharp from 'sharp'
const {gifToSmallerWebp}=require('../electron/utils/animatedArtwork')

import {gifFixture} from './fixtures/animated-artwork.js'

test('lossless animated WebP keeps every visible RGBA pixel, frame, delay, loop and alpha',async()=>{
  const gif=await gifFixture()
  const converted=await gifToSmallerWebp(gif)
  expect(converted).not.toBeNull()
  expect(converted.bytes.length).toBeLessThan(gif.length*.95)
  expect(converted.meta).toMatchObject({format:'webp',width:240,pageHeight:160,pages:4,loop:3,delay:[90,120,170,230],hasAlpha:true})
  const raw=bytes=>sharp(bytes,{animated:true}).ensureAlpha().raw().toBuffer()
  const [a,b]=await Promise.all([raw(gif),raw(converted.bytes)])
  expect(b.length).toBe(a.length)
  expect(a.every((value,i)=>i%4!==3&&a[i-i%4+3]===0||value===b[i])).toBe(true)
  expect(await gifToSmallerWebp(converted.bytes)).toBeNull()
  expect(await gifToSmallerWebp(gif.subarray(0,60))).toBeNull()
  const tiny=Buffer.from('47494638396101000100800000000000ffffff'+'21f904000a0000002c0000000001000100000202440100'.repeat(2)+'3b','hex')
  expect(await gifToSmallerWebp(tiny)).toBeNull()
  const abort=new AbortController();abort.abort()
  await expect(gifToSmallerWebp(gif,abort.signal)).rejects.toThrow()
})
