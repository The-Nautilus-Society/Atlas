import { expect, test } from 'vitest'
import { createRequire } from 'node:module'
const require_ = createRequire(import.meta.url)
const { RULE_FIELDS, normalizeMetadataTagRules, createMetadataTagEvaluator } = require_('../electron/db/metadataTagRules')
const heuristic = {
  id:'jp-example',tag:'Japanese Game',enabled:true,match:'all',
  conditions:[{field:'language',value:'Japanese'},{field:'censored',value:'Yes'}],
}

// A user-chosen heuristic, not a claim of nationality, and no enabled default.
test('explicit opt-in and exact known multi-value metadata, no substring or implicit matches',()=>{
  const match=createMetadataTagEvaluator([heuristic])
  expect(createMetadataTagEvaluator()({language:'Japanese',censored:'Yes',censoredSource:'atlas'})).toEqual([])
  expect(createMetadataTagEvaluator([{...heuristic,enabled:undefined}])({language:'Japanese',censored:'Yes',censoredSource:'atlas'})).toEqual([])
  expect(createMetadataTagEvaluator([{...heuristic,enabled:false}])({language:'Japanese',censored:'Yes',censoredSource:'local'})).toEqual([])
  expect(match({language:' English, JApanese  ',censored:' YES ',censoredSource:'atlas'})).toEqual([{tag:'japanese game',ruleIds:['jp-example']}])
  expect(match({language:'Not Japanese',censored:'yes',censoredSource:'atlas'})).toEqual([])
  expect(match({language:'Japanese transcription',censored:'yes',censoredSource:'atlas'})).toEqual([])
  expect(match({language:'Japanese',censored:'no',censoredSource:'local'})).toEqual([])
  expect(match({language:'Japanese',censored:'unknown',censoredSource:'atlas'})).toEqual([])
  expect(match({language:'Japanese'})).toEqual([])
})

test('storefront age or content descriptors never satisfy a censorship condition',()=>{
  const match=createMetadataTagEvaluator([heuristic])
  for(const censoredSource of ['steam','gog','inferred',undefined]){
    expect(match({language:'Japanese',censored:'yes',censoredSource})).toEqual([])
  }
  expect(match({language:'Japanese',censored:'yes',censoredSource:'local'})).toHaveLength(1)
})

test('AND requires all known conditions, OR matches any true known condition; rule provenance deduplicates',()=>{
  const alternatives={id:'category-example',tag:'Japanese_Game',enabled:true,match:'any',conditions:[{field:'category',value:'VN'},{field:'engine',value:'Ren\'Py'}]}
  const match=createMetadataTagEvaluator([heuristic,alternatives])
  expect(match({category:'RPG, VN',engine:null,language:'Japanese',censored:'unknown'})).toEqual([{tag:'japanese game',ruleIds:['category-example']}])
  const row={category:'RPG, VN',engine:'Unknown',language:'Japanese',censored:'yes',censoredSource:'atlas'}
  expect(match(row)).toEqual([{tag:'japanese game',ruleIds:['jp-example','category-example']}])
  expect(match({category:'Unknown',engine:'N/A'})).toEqual([])
  expect(match({category:'VNovel',engine:'Other'})).toEqual([])
})

test('re-evaluation retracts only derived tags; raw tags and inputs are untouched',()=>{
  const rules=[heuristic],match=createMetadataTagEvaluator(rules)
  const original={language:'Japanese',censored:'yes',censoredSource:'atlas',tags:'Japanese Game, manual tag',tag_override:'manual tag',atlas_tags:'raw provider'}
  const row=Object.freeze({...original})
  expect(match(row)).toHaveLength(1)
  expect(row).toEqual(original)
  expect(match({...row,language:'English'})).toEqual([])
  expect(createMetadataTagEvaluator([{...heuristic,enabled:false}])(row)).toEqual([])
  expect(createMetadataTagEvaluator([])(row)).toEqual([])
  expect(rules).toEqual([heuristic])
  // Compiled revision cannot be silently changed by its caller's mutable draft.
  const draft=structuredClone(rules),compiled=createMetadataTagEvaluator(draft)
  draft[0].conditions[0].value='English'
  expect(compiled(row)).toHaveLength(1)
})

test('schema only accepts bounded whitelisted operands, exact values and safe user tag identities',()=>{
  expect(RULE_FIELDS).toEqual(['language','censored','engine','category','status'])
  expect(normalizeMetadataTagRules([{...heuristic,tag:' JAPANESE-game ',enabled:undefined}])).toEqual([{
    id:'jp-example',tag:'japanese game',enabled:false,match:'all',conditions:[{field:'language',value:'japanese'},{field:'censored',value:'yes'}],
  }])
  for(const invalid of [
    {...heuristic,match:'not'}, {...heuristic,conditions:[]}, {...heuristic,enabled:'true'},
    {...heuristic,id:'bad id'}, {...heuristic,tag:'tag, another'}, {...heuristic,tag:'unknown'},
    {...heuristic,conditions:[{field:'description',value:'Japanese'}]},
    {...heuristic,conditions:[{field:'language',value:'unknown'}]},
    {...heuristic,conditions:[{field:'language',value:'Japanese',operator:'regex'}]},
    {...heuristic,conditions:[{field:'censored',value:'partial'}]},
    {...heuristic,conditions:Array.from({length:13},()=>({field:'status',value:'Completed'}))},
    {...heuristic,expression:'return true'},
  ]) expect(()=>createMetadataTagEvaluator([invalid])).toThrow()
  expect(()=>createMetadataTagEvaluator([heuristic,heuristic])).toThrow(/duplicate/i)
  expect(()=>createMetadataTagEvaluator(Array.from({length:101},(_,i)=>({...heuristic,id:`test-${i}`})))).toThrow()
})

test('contains matches multi-language fields with non-comma separators without changing legacy equals',()=>{
  const rule={...heuristic,conditions:[{field:'language',operator:'contains',value:'Japanese'},{field:'censored',value:'yes'}]}
  const row={language:'English / Japanese',censored:'yes',censoredSource:'atlas'}
  expect(createMetadataTagEvaluator([rule])(row)).toHaveLength(1)
  expect(createMetadataTagEvaluator([heuristic])(row)).toHaveLength(0)
  expect(createMetadataTagEvaluator([rule])({...row,censoredSource:'steam'})).toHaveLength(0)
  expect(createMetadataTagEvaluator([rule])({...row,language:'unknown'})).toHaveLength(0)
  expect(normalizeMetadataTagRules([rule])[0].conditions[0]).toEqual({field:'language',value:'japanese',operator:'contains'})
  expect(()=>normalizeMetadataTagRules([{...rule,conditions:[{field:'censored',value:'yes',operator:'contains'}]}])).toThrow()
})
