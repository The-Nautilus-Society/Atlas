import {test,expect} from 'vitest'
import sqlite3 from 'sqlite3'
const {TAG_PREFERENCES_DDL,saveTagPreference,readTagPreferenceSnapshot,explicitTagSignal}=require('../electron/db/tagPreferences')
const exec=(db,sql)=>new Promise((resolve,reject)=>db.exec(sql,err=>err?reject(err):resolve()))

test('#601 stores normalized aliases, bounds signed values, preserves notes and clears empty rows',async()=>{
  const db=new sqlite3.Database(':memory:')
  try {
    await exec(db,TAG_PREFERENCES_DDL)
    const blank=await readTagPreferenceSnapshot(db)
    await saveTagPreference(db,{tag:' Quiet__Scenes ',favorite:true,rating:100,description:'  QA note  '})
    const positive=await readTagPreferenceSnapshot(db)
    expect(positive.rows).toEqual([{tag:'quiet scenes',favorite:1,rating:5,description:'QA note'}])
    expect(positive.key).not.toEqual(blank.key)
    expect(explicitTagSignal(['quiet scenes','unknown'],positive.scores)).toBe(1)
    await saveTagPreference(db,{tag:'QUIET-scenes',favorite:true,rating:5,description:'Revised'})
    expect((await readTagPreferenceSnapshot(db)).key).toEqual(positive.key)
    await saveTagPreference(db,{tag:'quiet scenes',favorite:true,rating:-100})
    expect(explicitTagSignal(['quiet scenes'],(await readTagPreferenceSnapshot(db)).scores)).toBe(-1)
    await saveTagPreference(db,{tag:'quiet scenes',favorite:true})
    expect(explicitTagSignal(['quiet scenes'],(await readTagPreferenceSnapshot(db)).scores)).toBe(.5)
    await saveTagPreference(db,{tag:'quiet scenes',description:'Note only'})
    expect((await readTagPreferenceSnapshot(db)).key).toEqual(blank.key)
    await saveTagPreference(db,{tag:'quiet-scenes'})
    expect((await readTagPreferenceSnapshot(db)).rows).toEqual([])
    await expect(saveTagPreference(db,{tag:'a,b'})).rejects.toThrow('one valid tag')
  } finally {await new Promise(resolve=>db.close(resolve))}
})

test('signal is bounded even in a large dense catalog with multiple tag votes',()=>{
  const scores=new Map(Array.from({length:500},(_,i)=>['tag'+i,i%2?-1:1]))
  const tokens=[...scores.keys(),'unknown']
  expect(explicitTagSignal(tokens,scores)).toBe(0)
  expect(explicitTagSignal(['unknown'],scores)).toBe(0)
  const start=Date.now()
  for(let i=0;i<75000;i++) {
    const candidate=tokens.slice(i%400,i%400+20)
    const vote=explicitTagSignal(candidate,scores)
    if(vote < -1 || vote > 1)throw Error('Unbounded vote')
  }
  expect(Date.now()-start).toBeLessThan(3000)
})
