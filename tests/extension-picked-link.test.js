import { describe, expect, test, vi } from 'vitest'
import { createRequire } from 'node:module'
const require=createRequire(import.meta.url)
const { preparePickedMirror,directMirror }=require('../electron/downloads/extensionPickedLink')
const { queuePickedDownload }=require('../electron/rpc/extensionServer')
const f95='https://f95zone.to/threads/34/'
const lc='https://lewdcorner.com/threads/34/'
const file='https://pixeldrain.com/u/Fixture_42'
const mask='https://f95zone.to/masked/pixeldrain.com/mock/42'
const record={recordId:7}
const fixture=(target=record)=>({
  find:vi.fn().mockResolvedValue(null),resolveTarget:vi.fn().mockResolvedValue(target),
  titleFor:vi.fn().mockResolvedValue({title:'Harmless fixture',creator:'QA'}),
  enqueue:vi.fn().mockResolvedValue({success:true,item:{id:12}}),
  resolveMask:vi.fn().mockResolvedValue({ok:true,url:file}),
  probe:vi.fn().mockResolvedValue({ok:true,directUrl:'https://store1.gofile.io/download/web/mock/archive.zip'}),
})
describe('explicit extension-picked mirrors',()=>{
  test('recognizes only supported public file shapes; LC wraps a selected URL, F95 needs the normal gate',()=>{
    expect(preparePickedMirror(f95,file+'?session=not-forwarded')).toMatchObject({url:file,kind:'file',source:'f95'})
    const wrapped='https://lewdcorner.com/masked/out?t='+Buffer.from(JSON.stringify({u:file,thread:34})).toString('base64url')+'.public-signature'
    expect(preparePickedMirror(lc,wrapped)).toMatchObject({url:file,source:'lewdcorner'})
    expect(preparePickedMirror(f95,mask)).toMatchObject({kind:'masked',source:'f95'})
    expect(preparePickedMirror(lc,mask)).toBeNull()
    expect(preparePickedMirror(f95,'https://f95zone.to/masked/evil.invalid/mock')).toBeNull()
    expect(preparePickedMirror('https://evil.invalid/threads/34/',file)).toBeNull()
    for(const url of ['http://pixeldrain.com/u/Mock','https://pixeldrain.com.evil.invalid/u/Mock','https://evil.invalid/?url='+file,
      'https://pixeldrain.com@evil.invalid/u/Mock','https://person:password@pixeldrain.com/u/Mock','https://pixeldrain.com:8443/u/Mock',
      'https://pixeldrain.com/login','https://127.0.0.1/u/Mock','https://f95zone.to/threads/35/','file:///tmp/file','javascript:alert(1)']){
      expect(preparePickedMirror(f95,url)).toBeNull()
    }
    expect(directMirror('https://mega.nz/file/Fixture#'+'A'.repeat(43)).url).toContain('#'+'A'.repeat(43))
    expect(directMirror('https://mega.nz/folder/Fixture#'+'A'.repeat(22)).kind).toBe('choice')
    expect(directMirror('https://gofile.io/d/Mock123').kind).toBe('gofile')
    expect(directMirror('https://bzzhr.to/Mock123').kind).toBe('file')
  })
  test('queues exactly the mapped title, unknown version and add-only disposition after commit',async()=>{
    const d=fixture()
    expect(await queuePickedDownload(f95,record,preparePickedMirror(f95,file),()=>true,d)).toMatchObject({state:'queued',id:12})
    expect(d.enqueue).toHaveBeenCalledWith({recordId:7,catalogRef:null,title:'Harmless fixture',creator:'QA',version:'',url:file,host:'pixeldrain.com',source:'f95',onComplete:'add'})
    const browse={catalogRef:'catalog:81'},b=fixture(browse)
    expect(await queuePickedDownload(lc,browse,preparePickedMirror(lc,file),()=>true,b)).toMatchObject({state:'queued',id:12})
    expect(b.enqueue.mock.calls[0][0]).toMatchObject({recordId:null,catalogRef:'catalog:81',source:'lewdcorner'})
    d.enqueue.mockResolvedValue({success:true}) // no committed receipt
    expect(await queuePickedDownload(f95,record,preparePickedMirror(f95,file),()=>true,d)).toMatchObject({state:'error'})
  })
  test('same-title active duplicate returns actual id; different title and failed rows are not green checks',async()=>{
    const d=fixture()
    d.find.mockResolvedValue({recordId:7,id:11,state:'paused'})
    expect(await queuePickedDownload(f95,record,preparePickedMirror(f95,file),()=>true,d)).toMatchObject({state:'already_queued',id:11})
    d.find.mockResolvedValue({recordId:8,id:11,state:'queued'})
    expect(await queuePickedDownload(f95,record,preparePickedMirror(f95,file),()=>true,d)).toMatchObject({state:'error'})
    d.find.mockResolvedValue({recordId:7,id:11,state:'failed'})
    expect(await queuePickedDownload(f95,record,preparePickedMirror(f95,file),()=>true,d)).toMatchObject({state:'error'})
    expect(d.enqueue).not.toHaveBeenCalled()
    d.find.mockResolvedValueOnce(null).mockResolvedValue({recordId:7,id:13,state:'queued'})
    d.enqueue.mockResolvedValue({success:false})
    expect(await queuePickedDownload(f95,record,preparePickedMirror(f95,file),()=>true,d)).toMatchObject({state:'already_queued',id:13})
  })
  test('masked links use the existing resolver, reject arbitrary redirects, and stop on changed pairing or identity',async()=>{
    const d=fixture()
    expect(await queuePickedDownload(f95,record,preparePickedMirror(f95,mask),()=>true,d)).toMatchObject({state:'queued',id:12})
    expect(d.resolveMask).toHaveBeenCalledWith(mask,'Harmless fixture')
    d.enqueue.mockClear()
    d.resolveMask.mockResolvedValue({ok:true,url:'https://127.0.0.1/file'})
    expect(await queuePickedDownload(f95,record,preparePickedMirror(f95,mask),()=>true,d)).toMatchObject({state:'error'})
    d.resolveMask.mockResolvedValue({ok:false,canceled:true})
    expect(await queuePickedDownload(f95,record,preparePickedMirror(f95,mask),()=>true,d)).toMatchObject({state:'needs_input'})
    d.resolveTarget.mockResolvedValue({recordId:8})
    expect(await queuePickedDownload(f95,record,preparePickedMirror(f95,file),()=>true,d)).toMatchObject({state:'error'})
    expect(await queuePickedDownload(f95,record,preparePickedMirror(f95,file),()=>false,d)).toMatchObject({state:'error'})
    expect(d.enqueue).not.toHaveBeenCalled()
  })
  test('folder choices and host authentication do not pretend to queue a file',async()=>{
    const d=fixture(), share=preparePickedMirror(lc,'https://gofile.io/d/Mock123')
    d.probe.mockResolvedValueOnce({ok:true,choices:[{name:'file1'},{name:'file2'}]})
    expect(await queuePickedDownload(lc,record,share,()=>true,d)).toMatchObject({state:'needs_choice'})
    d.probe.mockResolvedValueOnce({ok:false,kind:'auth'})
    expect(await queuePickedDownload(lc,record,share,()=>true,d)).toMatchObject({state:'needs_input'})
    expect(d.enqueue).not.toHaveBeenCalled()
    expect(await queuePickedDownload(lc,record,share,()=>true,d)).toMatchObject({state:'queued',id:12})
    expect(d.enqueue.mock.calls[0][0].url).toBe('https://store1.gofile.io/download/web/mock/archive.zip')
  })
})

  test('#662 F95 /dl/ bot-gate links keep their query and reject malformed gates',()=>{
    const gate='https://f95zone.to/dl/598927/?u=45151&k=d8624d9b00d7&r=1792649814&t=peKLZ2fKKguzZ9Hs'
    expect(preparePickedMirror(f95,gate)).toEqual({url:gate,host:'f95zone.to',kind:'masked',source:'f95'})
    expect(preparePickedMirror(f95,'https://www.f95zone.to/dl/598927?u=45151&k=d8624d9b00d7&r=1792649814&t=peKLZ2fKKguzZ9Hs')).toMatchObject({kind:'masked',url:expect.stringContaining('/dl/598927')})
    for(const url of [
      'https://f95zone.to/dl/abc/?u=45151&k=d8624d9b00d7&r=1792649814&t=peKLZ2fKKguzZ9Hs',
      'https://f95zone.to/dl/598927/?u=45151&k=d8624d9b00d7&r=1792649814',
      'https://f95zone.to/dl/598927/?u=45151&k=d8624d9b00d7&r=1792649814&t=peKLZ2fKKguzZ9Hs&next=https://evil.invalid',
      'https://f95zone.to/dl/598927/?u=45151&k=d8624d9b00d7&r=1792649814&t=peKLZ2fKKguzZ9Hs#continue',
      'http://f95zone.to/dl/598927/?u=45151&k=d8624d9b00d7&r=1792649814&t=peKLZ2fKKguzZ9Hs',
      'https://evil.invalid/dl/598927/?u=45151&k=d8624d9b00d7&r=1792649814&t=peKLZ2fKKguzZ9Hs',
      'https://lewdcorner.com/dl/598927/?u=45151&k=d8624d9b00d7&r=1792649814&t=peKLZ2fKKguzZ9Hs',
      'https://f95zone.to/dl/598927/extra/?u=45151&k=d8624d9b00d7&r=1792649814&t=peKLZ2fKKguzZ9Hs',
    ]) expect(preparePickedMirror(f95,url)).toBeNull()
    expect(preparePickedMirror(lc,gate)).toBeNull()
    const wrapped='https://lewdcorner.com/masked/out?t='+Buffer.from(JSON.stringify({u:file,thread:34})).toString('base64url')+'.public-signature'
    expect(preparePickedMirror(lc,wrapped)).toMatchObject({url:file,source:'lewdcorner'})
  })
  test('#662 a /dl/ pick uses the existing resolver and names an unsupported resolved host',async()=>{
    const gate='https://f95zone.to/dl/598927/?u=45151&k=d8624d9b00d7&r=1792649814&t=peKLZ2fKKguzZ9Hs'
    const d=fixture()
    expect(await queuePickedDownload(f95,record,preparePickedMirror(f95,gate),()=>true,d)).toMatchObject({state:'queued',id:12})
    expect(d.resolveMask).toHaveBeenCalledWith(gate,'Harmless fixture')
    d.resolveMask.mockResolvedValue({ok:true,url:'https://mixdrop.ag/f/Fixture'})
    expect(await queuePickedDownload(f95,record,preparePickedMirror(f95,gate),()=>true,d)).toMatchObject({
      state:'error',message:expect.stringMatching(/mixdrop\.ag/i),
    })
    expect(d.enqueue).toHaveBeenCalledTimes(1)
  })
