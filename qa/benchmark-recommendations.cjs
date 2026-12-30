/* Disposable synthetic SQLite benchmark, using the actual Browse entry point. */
const fs=require('node:fs')
const os=require('node:os')
const path=require('node:path')
const {performance}=require('node:perf_hooks')
const assert=require('node:assert/strict')
const dbIndex=require('../electron/db/index')
const {getCatalogGames}=require('../electron/db/versions')
const {rebuildCatalogIndex}=require('../electron/db/catalogIndex')
const {requestRecommendationCache}=require('../electron/db/catalogRecommendationCache')
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'atlas-recommendations-benchmark-'))
const query=(sql,params=[])=>new Promise((resolve,reject)=>
  dbIndex.db.all(sql,params,(error,rows)=>error?reject(error):resolve(rows||[])))
const seq = count => `WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x<${count})`
const dense=process.argv.includes('--dense')
const catalogTitles=dense?30936:75071
const samples=[]
const measure=async(name,fn)=>{
  const started=performance.now(),result=await fn(),ms=Math.round(performance.now()-started)
  samples.push({name,ms,rows:result.games?.length??null,first:result.games?.[0]?.catalogKey??null})
  return result
}
;(async()=>{
 try{
  dbIndex.initializeDatabase(dir)
  for(let i=0;i<200;i++){
   if(dbIndex.db&&(await query("SELECT name FROM sqlite_master WHERE name='catalog_index'").catch(()=>[])).length)break
   await new Promise(resolve=>setTimeout(resolve,25))
  }
  await query(`${seq(catalogTitles)} INSERT INTO atlas_data(atlas_id,title,creator,tags)
    SELECT x,printf('Fixture %06d',x),printf('Creator %04d',x%731),
      ${dense?"'universal,' || (WITH RECURSIVE k(j) AS (SELECT 1 UNION ALL SELECT j+1 FROM k WHERE j<23) SELECT GROUP_CONCAT('tag-'||((x*73+j*17+(x%23)*j*j)%157)) FROM k)":"'universal,tag-'||(x%113)||',tag-'||((x*7)%193)||',genre-'||(x%47)"} FROM n`)
  await query(`${seq(5000)} INSERT INTO games(record_id,title,creator,is_favorite)
    SELECT x,printf('Fixture %06d',x),printf('Creator %04d',x%731),x%13=0 FROM n`)
  await query(`${seq(5000)} INSERT INTO atlas_mappings(record_id,atlas_id) SELECT x,x FROM n`)
  await query(`${seq(9500)} INSERT INTO versions(record_id,version,game_path)
    SELECT ((x-1)%5000)+1,printf('%d',x),? FROM n`,[dir])
  await query(`${seq(1200)} INSERT INTO game_personal_ratings(record_id,story)
    SELECT x,CASE WHEN x%3=0 THEN 2 ELSE 9 END FROM n`)
  await query(`${seq(250)} INSERT INTO wishlist_entries(identity_key,source,atlas_id,title,flagged_at)
    SELECT 'atlas:'||(x+5000),'atlas',x+5000,'Wishlisted '||x,1 FROM n`)
  const started=performance.now()
  await rebuildCatalogIndex()
  const indexed=Math.round(performance.now()-started)
  const browse=options=>getCatalogGames(dir,false,{
    filters:{installState:'discovery',browseSort:'titleAsc'},limit:50,includeTotal:true,...options})
  const ordinary=await measure('Browse-order first page',()=>browse({}))
  const recommended=await measure('Recommended cold profile + first page',()=>browse({recommendedOrder:true,refreshAffinity:true}))
  const next=await measure('Recommended warm profile + Skip',()=>browse({recommendedOrder:true,discoveryExcludedKeys:[recommended.games[0].catalogKey]}))
  assert.equal(ordinary.total,recommended.total)
  assert.notEqual(next.games[0].catalogKey,recommended.games[0].catalogKey)
  const window=await measure('Recommended cold profile + queued keys',()=>browse({recommendedOrder:true,refreshAffinity:true,discoveryQueue:true}))
  assert.deepEqual(window.candidateKeys,recommended.games.map(game=>game.catalogKey))
  assert.equal(window.games.length,1)
  const queuedNext=await measure('Recommended queued Skip (exact live key)',()=>browse({hydrateKeys:[window.candidateKeys[1]],includeTotal:false}))
  assert.equal(queuedNext.games[0].catalogKey,next.games[0].catalogKey)
  const cache=await requestRecommendationCache(dbIndex.db)
  await measure('Background score generation (remaining)',async()=>{await cache.refreshing;return {games:[]}})
  const gallery=await measure('Cached Recommended gallery page',()=>browse({filters:{installState:'discovery',browseSort:'recommended'}}))
  const warmQueue=await measure('Cached Recommended queue window',()=>browse({recommendedOrder:true,discoveryQueue:true}))
  assert.deepEqual(warmQueue.candidateKeys,gallery.games.map(game=>game.catalogKey))
  const cacheRows=(await query('SELECT COUNT(*) AS rows FROM catalog_recommendation_scores'))[0].rows
  const cacheBytes=(await query("SELECT COALESCE(SUM(pgsize),0) AS bytes FROM dbstat WHERE name='catalog_recommendation_scores'").catch(()=>[{bytes:null}]))[0].bytes
  const same=await measure('Detail Same creator',()=>getCatalogGames(dir,false,{relatedTo:{recordId:13},relatedMode:'creator'}))
  const similar=await measure('Detail Similar titles',()=>getCatalogGames(dir,false,{relatedTo:{recordId:13},relatedMode:'similar'}))
  assert(same.games.length&&same.games.length<=12&&similar.games.length&&similar.games.length<=12)
  assert(same.games.every(a=>!similar.games.some(b=>b.catalogKey===a.catalogKey)))
  const result={catalogTitles,localTitles:5000,versions:9500,wishlist:250,indexBuildMs:indexed,cacheRows,cacheBytes,samples,peakRssMiB:Math.round(process.resourceUsage().maxRSS/1024)}
  console.log('BENCHMARK',JSON.stringify(result))
 }finally{
  if(dbIndex.db)await new Promise(resolve=>dbIndex.db.close(resolve))
  fs.rmSync(dir,{recursive:true,force:true})
 }
})().catch(error=>{console.error(error);process.exitCode=1})
