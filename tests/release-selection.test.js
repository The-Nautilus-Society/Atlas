import {test,expect,vi} from 'vitest'
const {selectedReleaseReason,verifyOfficialRelease,installSelectedRelease}=require('../electron/update/releaseSelection')
const context={supported:true,currentVersion:'0.9.22-nightly.611',branch:'nightly',baseline:'0.9.22-nightly.611'}
const target='0.9.22-nightly.612'
const latest='0.9.22-nightly.616'
const asset=(name,size)=>({name,size,state:'uploaded',browser_download_url:'https://example.invalid/ignore'})
const base='Atlas-'+target+'-windows-x64.zip'
const release={tag_name:'v'+target,draft:false,prerelease:true,published_at:'2027-01-01T00:00:00Z',assets:[
  asset(base,1024),asset(base+'.staged.json',512),asset(base+'.staged.sig',64)]}
const metadata=response=>vi.fn(async()=>new Response(JSON.stringify(response)))
const options={repoUrl:'https://github.com/fixture/Atlas',version:target,branch:'nightly'}

test('exact published asset metadata uses fixed repository/tag and ignores payload URLs',async()=>{
  const fetch=metadata(release)
  await verifyOfficialRelease({...options,fetch})
  expect(fetch).toHaveBeenCalledWith('https://api.github.com/repos/fixture/Atlas/releases/tags/v'+target,expect.objectContaining({redirect:'error',credentials:'omit'}))
  for(const bad of [
    {...release,tag_name:'v'+latest}, {...release,draft:true}, {...release,prerelease:false},
    {...release,assets:release.assets.slice(0,2)}, {...release,assets:[...release.assets,release.assets[0]]},
    {...release,assets:release.assets.map(a=>({...a,name:a.name.replace('windows-x64','linux-x64')}))},
    {...release,assets:release.assets.map(a=>a.name.endsWith('.sig')?{...a,size:63}:a)},
  ]) await expect(verifyOfficialRelease({...options,fetch:metadata(bad)})).rejects.toThrow(/complete official/)
})

test('old/current, untrusted tag, cross-channel, wrong platform and stale baseline never become install options',()=>{
  expect(selectedReleaseReason(context,target)).toBeNull()
  expect(selectedReleaseReason(context,'0.9.22-nightly.610')).toMatch(/Downgrades/)
  expect(selectedReleaseReason(context,context.currentVersion)).toMatch(/already installed/)
  expect(selectedReleaseReason(context,'0.9.23')).toMatch(/channel switch/)
  expect(selectedReleaseReason(context,'0.9.23-test.1.1')).toMatch(/official Atlas release/)
  expect(selectedReleaseReason(context,'https://example.invalid')).toMatch(/official Atlas release/)
  expect(selectedReleaseReason({...context,supported:false,reason:'Windows x64 required'},target)).toMatch(/Windows x64/)
  expect(selectedReleaseReason({...context,baseline:latest},target)).toMatch(/Downgrades/)
})

test('explicit non-latest target remains pinned; target substitution never activates',async()=>{
  const verify=vi.fn(),stage=vi.fn(async()=>({version:target,channel:'nightly'})),
    activate=vi.fn(async()=>({success:true})),isCurrent=vi.fn(()=>true)
  const input={context,version:target,verify,stage,activate,isCurrent}
  expect(await installSelectedRelease(input)).toEqual({success:true})
  expect(verify).toHaveBeenCalledWith(target,'nightly')
  expect(stage).toHaveBeenCalledWith(target,'nightly',context.baseline)
  expect(activate).toHaveBeenCalledWith({version:target,channel:'nightly'},context.baseline,isCurrent)
  activate.mockClear();stage.mockClear()
  stage.mockResolvedValueOnce({version:latest,channel:'nightly'})
  expect(await installSelectedRelease(input)).toMatchObject({success:false,error:expect.stringContaining('changed')})
  expect(activate).not.toHaveBeenCalled()
  stage.mockClear();verify.mockRejectedValueOnce(Error('missing official release'))
  expect(await installSelectedRelease(input)).toMatchObject({success:false,error:'missing official release'})
  expect(stage).not.toHaveBeenCalled()
  isCurrent.mockReturnValueOnce(true).mockReturnValueOnce(false)
  expect(await installSelectedRelease(input)).toMatchObject({success:false,error:expect.stringContaining('changed')})
  expect(stage).not.toHaveBeenCalled()
})

test('an explicit release-card request stages without a redundant confirmation callback',async()=>{
  const stage=vi.fn(async()=>({version:target,channel:'nightly'}))
  const activate=vi.fn(async()=>({success:true}))
  const result=await installSelectedRelease({context,version:target,verify:async()=>{},stage,activate,isCurrent:()=>true})
  expect(result).toEqual({success:true})
  expect(stage).toHaveBeenCalledWith(target,'nightly',context.baseline)
  expect(activate).toHaveBeenCalledOnce()
})
