import {useId} from 'react'

export const EMPTY_MOD_FIELDS={name:'',type:'Other',url:''}
const defaultTypes=['Walkthrough','Cheat','Patch','Translation','UI','Accessibility','Other']

// Shared by Settings and per-title editors. These fields always describe the
// reusable record; the title-specific URL lives outside this component.
export default function ModMetadataFields({draft,onChange,catalog=[],fieldClassName}){
  const typesId=useId()
  const field=fieldClassName||'block w-full border border-border rounded bg-primary text-text px-2 py-1'
  const types=[...new Set([...defaultTypes,...catalog.map(mod=>mod.type)])]
  return <>
    <label className="block text-xs">Mod name<input className={field} maxLength={160} value={draft.name} onChange={e=>onChange('name',e.target.value)}/></label>
    <label className="block text-xs">Mod type<input className={field} maxLength={80} list={typesId} value={draft.type} onChange={e=>onChange('type',e.target.value)}/></label>
    <datalist id={typesId}>{types.map(type=><option key={type} value={type}/>)}</datalist>
    <label className="block text-xs">Global mod URL (optional)<input className={field} maxLength={2048} value={draft.url} onChange={e=>onChange('url',e.target.value)} placeholder="https://…"/></label>
  </>
}
