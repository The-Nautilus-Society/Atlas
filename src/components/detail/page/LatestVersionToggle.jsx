// "Use latest version" for the Library's Update / Import panel (#197). Browse
// installs already prefill the catalog's latest version string; Library
// updates parsed the file name instead, so an installed version's label could
// drift from the string the update check compares against. Ticking this
// files the import under the catalog's string exactly, so the update badge
// clears. Hidden when the title has no known latest version.
export default function LatestVersionToggle({ latestVersion, checked, disabled, onChange }) {
  const latest = String(latestVersion || '').trim()
  if (!latest) return null
  return (
    <label style={{ display: 'flex', alignItems: 'center', gap: 7, fontSize: 13 }} title={`Name this version "${latest}"`}>
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked, latest)}
      />
      Use latest version ({latest})
    </label>
  )
}
