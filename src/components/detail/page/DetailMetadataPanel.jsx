import { useState } from 'react'
import SearchableDetailValue from './SearchableDetailValue.jsx'
import { getCategoryIcon } from './gameDetailUtils.js'

export const DEFAULT_DETAIL_METADATA_FIELDS = ['Total Playtime', 'Developer', 'Release Date', 'Engine', 'Language', 'OS']

// Include fields absent from the current title so the allowlist is global, not
// limited by whatever provider or game happened to be open when it was edited.
const KNOWN_FIELDS = [
  'Total Playtime', 'Developer', 'Publisher', 'Release Date', 'Status', 'Engine', 'Genre', 'Language',
  'Translations', 'Voice', 'OS', 'Censored', 'Rating', 'Likes', 'Views', 'LewdCorner Tier', 'LewdCorner Prefixes', 'Category',
]

// An empty list is an intentional preference; preserve future/unknown labels
// rather than silently deleting them when a different title is opened.
export function normalizeDetailMetadataFields(fields) {
  if (!Array.isArray(fields)) return [...DEFAULT_DETAIL_METADATA_FIELDS]
  const valid = [...new Set(fields.filter(field => typeof field === 'string' && field.trim()).map(field => field.trim()))]
  return fields.length && !valid.length ? [...DEFAULT_DETAIL_METADATA_FIELDS] : valid
}

// Embedded in the layout editor's Details options popup.
export function DetailMetadataFieldsControl({ metadataRows = [], fields, onFieldsChange }) {
  const selected = normalizeDetailMetadataFields(fields)
  const options = [...new Set([...KNOWN_FIELDS, ...metadataRows.map(([label]) => label).filter(Boolean), ...selected])]

  return (
    <fieldset className="min-w-0 space-y-2 text-xs">
      <legend className="font-semibold text-sm">Visible fields</legend>
      <p className="text-muted">Choose which fields are always visible. All other fields remain available with Show all.</p>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-1">
        {options.map(field => (
          <label key={field} className="flex min-w-0 items-start gap-2 px-1 py-1">
            <input type="checkbox" checked={selected.includes(field)} className="mt-0.5 accent-accent"
              onChange={event => onFieldsChange(event.target.checked ? [...selected, field] : selected.filter(value => value !== field))} />
            <span className="break-words min-w-0">{field}</span>
          </label>
        ))}
      </div>
      <button type="button" onClick={() => onFieldsChange([...DEFAULT_DETAIL_METADATA_FIELDS])}
        className="rounded border border-border px-2 py-1 hover:bg-tertiary">Reset fields to defaults</button>
    </fieldset>
  )
}

// Keep the existing searchable value and category semantics; only the visible
// field set changes, and Show all exposes values that were previously hidden.
export default function DetailMetadataPanel({
  metadataRows = [], steam = false, categories = [], defaultSearchMode = 'browse', onSearchDetail,onOpenCreator,
  fields, hideHeading = false,
}) {
  const selected = normalizeDetailMetadataFields(fields)
  const currentFields = JSON.stringify(selected)
  const [expandedFields, setExpandedFields] = useState(null)
  const showAll = expandedFields === currentFields
  const categoryList = steam ? [...new Set(categories.filter(Boolean))] : []
  const hasSteamCategories = categoryList.length > 0
  const rows = metadataRows.filter(([label, value]) => label && value !== undefined && value !== null && value !== '' && !(label === 'Category' && hasSteamCategories))
  const visibleRows = showAll ? rows : rows.filter(([label]) => selected.includes(label))
  const showSteamCategories = hasSteamCategories && (showAll || selected.includes('Category'))
  const total = rows.length + Number(hasSteamCategories)
  const hidden = total - visibleRows.length - Number(showSteamCategories)

  return (
    <section className="bg-secondary border border-border p-2" aria-label="Details">
      {!hideHeading && (
        <h2 className="mb-2 text-lg font-semibold">Details</h2>
      )}
      <div className="space-y-1 text-xs">
        {visibleRows.map(([label, value]) => (
          <div key={label} className="flex items-baseline justify-between gap-3 border-b border-border/50 py-1.5">
            <span className="max-w-[48%] shrink-0 break-words text-muted">{label}</span>
            {label==='Developer'&&onOpenCreator?<button type="button" title="Open creator page (Shift-click to search)" className="text-right break-words hover:underline text-accent" onClick={event=>event.shiftKey?onSearchDetail?.(label,value,event):onOpenCreator()}>{value}</button>:<SearchableDetailValue label={label} value={value} defaultSearchMode={defaultSearchMode} onSearch={onSearchDetail} />}
          </div>
        ))}
        {showSteamCategories && (
          <div className="pt-1">
            <div className="mb-1 text-muted">Category</div>
            <div className="flex flex-col gap-1">
              {categoryList.map(cat => (
                <div key={cat} className="flex min-w-0 items-center gap-2">
                  <i className={getCategoryIcon(cat)} style={{ width: 16, textAlign: 'center', color: 'var(--color-muted)', flexShrink: 0, fontSize: 13 }} aria-hidden="true" />
                  <SearchableDetailValue label="Category" value={cat} align="left" defaultSearchMode={defaultSearchMode} onSearch={onSearchDetail} />
                </div>
              ))}
            </div>
          </div>
        )}
        {total === 0 && <p className="py-1 text-muted">No metadata available</p>}
        {total > 0 && !visibleRows.length && !showSteamCategories && <p className="py-1 text-muted">No selected fields available</p>}
      </div>
      {(hidden > 0 || showAll) && (
        <button type="button" onClick={() => setExpandedFields(showAll ? null : currentFields)} aria-expanded={showAll}
          className="mt-2 text-xs text-accent underline underline-offset-2 hover:text-text">
          {showAll ? 'Show fewer fields' : hideHeading ? 'Show all fields' : `Show all ${total} field${total === 1 ? '' : 's'}`}
        </button>
      )}
    </section>
  )
}
