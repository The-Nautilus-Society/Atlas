import { useEffect, useState } from 'react'
import { normalizeTagText } from '../../../utils/tagTokens.js'
import { effectiveTagDescription } from '../../../utils/tagDescriptions.js'
import TagEditor from '../../tags/TagEditor.jsx'
import ContextMenu from '../../ui/ContextMenu.jsx'
import TagPreferences from '../../settings/TagPreferences.jsx'
import PanelOptionsModal from './PanelOptionsModal.jsx'
import { searchTooltip } from '../../../utils/metadataSearch.js'

// Tags panel for the game detail page.
//
// Read-only by default so the whole chip is a search link: a search click can
// never delete a tag by accident. The pencil toggles the TagEditor (x
// buttons, input, reset) for the rare edit. Browse rows are never editable,
// so they never get the pencil.
export default function DetailTagsPanel({
  editable,
  tags = [],
  catalogTags = [],
  overridden = false,
  busy = false,
  loading = false,
  error = '',
  onApplyTags,
  onResetTags,
  readOnlyTags = [],
  canonicalTags = null,
  onSearchTag,
  defaultSearchMode = 'browse',
  hideHeading = false,
  showAllTags = false,
}) {
  const [preferences,setPreferences]=useState([])
  const [tagMenu,setTagMenu]=useState(null)
  const [preferenceTag,setPreferenceTag]=useState(null)
  // Notes are local prose only and enrich the existing tooltip, not the panel layout.
  useEffect(()=>{
    let active=true,changed=false
    window.electronAPI?.getTagPreferences?.().then(rows=>{if(active&&!changed)setPreferences(rows)}).catch(()=>{})
    const off=window.electronAPI?.onTagPreferencesChanged?.(rows=>{changed=true;setPreferences(rows)})
    const offMappings=window.electronAPI?.onCanonicalTagsChanged?.(()=>window.electronAPI.getTagPreferences().then(rows=>{if(active)setPreferences(rows)}).catch(()=>{}))
    return ()=>{active=false;off?.();offMappings?.()}
  },[])
  const [editing, setEditing] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const showEditor = editable && editing
  const chips = [...new Set(Array.isArray(canonicalTags) ? canonicalTags.map(entry=>entry.display) : editable ? tags : readOnlyTags)]
  const entryFor=display=>canonicalTags?.find(entry=>entry.display===display)
  const identity=display=>entryFor(display)?.tag || display
  // A tag can be both raw and rule-derived; provenance must not imply that
  // removing the raw tag from the editor also disables the rule.
  const ruleProvenance=display=>{
    const entry=entryFor(display)
    if(!entry?.ruleIds?.length)return ''
    return entry.derivedOnly?'Rule-derived tag · managed in Tags > Rules':'Rule-derived tag (also present in source or manual tags)'
  }
  // Keep the small overview scannable; the editor receives every tag.
  const previewLimit = 9
  const visibleChips = showAllTags || expanded ? chips : chips.slice(0, previewLimit)

  return (
    <section aria-label="Tags" className="bg-secondary border border-border p-2">
      {!hideHeading && <div className="mb-2 flex items-center justify-between gap-2">
        <h2 className="text-lg font-semibold">Tags</h2>
        {chips.length > 0 && <span className="text-xs text-muted">{chips.length} tags</span>}
      </div>}
      {showEditor ? (
        loading ? (
          <p className="text-xs text-muted">Loading tags…</p>
        ) : (
          <TagEditor
            tags={tags}
            catalogTags={catalogTags}
            overridden={overridden}
            busy={busy}
            onChange={onApplyTags}
            onReset={onResetTags}
          />
        )
      ) : (
        <div className="flex flex-wrap gap-1">
          {visibleChips.map((tag) => (
            <button
              key={tag}
              type="button"
              onClick={(event) => onSearchTag?.(identity(tag), event)}
              onContextMenu={event=>{event.preventDefault();event.stopPropagation();setTagMenu({tag:identity(tag),display:tag,x:event.clientX,y:event.clientY})}}
              title={[searchTooltip('tag', tag, defaultSearchMode),effectiveTagDescription(identity(tag),preferences.find(row=>row.tag===normalizeTagText(identity(tag)))?.description),ruleProvenance(tag),'Right-click to edit tag preference'].filter(Boolean).join('\n')}
              className="bg-primary border border-border px-1.5 py-0.5 text-xs text-left hover:border-accent hover:text-accent"
            >
              {tag}{ruleProvenance(tag)&&<span aria-hidden="true" className="ml-1 text-accent">✦</span>}
            </button>
          ))}
          {!showAllTags && chips.length > previewLimit && (
            <button
              type="button"
              aria-expanded={expanded}
              onClick={() => setExpanded(value => !value)}
              className="rounded-sm bg-accent/15 px-1.5 py-0.5 text-xs text-accent hover:bg-selected"
            >
              {expanded ? 'Show less' : `+${chips.length - previewLimit} more`}
            </button>
          )}
        </div>
      )}
      {tagMenu&&<ContextMenu open x={tagMenu.x} y={tagMenu.y} onClose={()=>setTagMenu(null)}
        items={[{label:'Edit tag preference',icon:'fa-star',onSelect:()=>setPreferenceTag({tag:tagMenu.tag,display:tagMenu.display})}]}/>}
      {preferenceTag&&<PanelOptionsModal title={preferenceTag.display+' preference'} onClose={()=>setPreferenceTag(null)}>
        <TagPreferences initialTag={preferenceTag.tag}/>
      </PanelOptionsModal>}
      {showEditor && chips.some(tag=>ruleProvenance(tag)) && (
        <p className="mt-1 text-xs text-muted">Rule-derived tags are managed in Tags &gt; Rules.</p>
      )}
      {showEditor && error && (
        <p className="mt-1 text-xs text-danger">{error}</p>
      )}
      {editable && <div className="flex items-center justify-end gap-2 mt-1">
        {overridden && <span className="rounded bg-accent/15 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-accent">Custom</span>}
        <button type="button" onClick={()=>setEditing(value=>!value)} title={showEditor ? 'Done editing' : 'Edit tags'}
          aria-label={showEditor ? 'Done editing' : 'Edit tags'} aria-pressed={showEditor}
          className={`rounded px-2 py-1 text-xs ${showEditor ? 'bg-accent text-white' : 'bg-button text-text hover:bg-buttonHover'}`}>
          <i className="fas fa-pen" aria-hidden="true"/>
        </button>
      </div>}
    </section>
  )
}
