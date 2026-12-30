import { useState, useEffect } from 'react'

const SOURCE_LABELS = {
  f95: 'F95Zone',
  lewdcorner: 'LewdCorner',
  steam: 'Steam',
  gog: 'GOG',
  atlas: 'Atlas',
  creator: 'Hidden creator',
}

// blacklisted_at is stored in seconds, like the wishlist's flagged_at.
const formatBlacklistedAt = (seconds) => {
  const value = Number(seconds)
  if (!Number.isFinite(value) || value <= 0) return ''
  return new Date(value * 1000).toLocaleDateString()
}

// Unhide titles or creators here, even when none of their tiles appear in Browse.
const BlacklistSettings = () => {
  const [entries, setEntries] = useState([])
  const [loaded, setLoaded] = useState(false)
  const [removingKey, setRemovingKey] = useState('')
  const [rules, setRules] = useState({ enabled: true, rules: [] })
  const [kind, setKind] = useState('tag')
  const [value, setValue] = useState('')
  const [ruleBusy, setRuleBusy] = useState(false)

  // Re-read rather than patch local state: blacklisting from the main window
  // while this window is open adds rows this list never saw being written.
  const reload = async () => {
    try {
      setEntries((await window.electronAPI.getBlacklistEntries?.()) || [])
      const result = await window.electronAPI.getBrowseBlacklistRules?.()
      if (result) setRules(result)
    } catch (err) {
      console.error('Error loading blacklist:', err)
    } finally {
      setLoaded(true)
    }
  }

  useEffect(() => {
    reload()
    const off = window.electronAPI.onBlacklistUpdated?.(() => { reload() })
    return () => { if (typeof off === 'function') off() }
  }, [])

  // Both titles and creators use the same exact stored identity_key.
  const handleRemove = async (entry) => {
    setRemovingKey(entry.identity_key)
    try {
      await window.electronAPI.removeBlacklistEntry(entry)
      await reload()
    } catch (err) {
      console.error('Error removing blacklist entry:', err)
      alert('Failed to remove this entry from the blacklist.')
    } finally {
      setRemovingKey('')
    }
  }

  // Send individual edits rather than replacing a possibly stale list.
  const editRule = async (action) => {
    setRuleBusy(true)
    try {
      const result = await window.electronAPI.editBrowseBlacklistRules(action)
      setRules(result)
      if (action.type === 'add') setValue('')
    } catch (err) {
      alert(err.message || 'Failed to update Browse exclusion rules.')
    } finally {
      setRuleBusy(false)
    }
  }

  return (
    <div className="p-5 text-text">
      <h2 className="text-xl font-bold mb-2 text-aliceblue">Blacklist</h2>
      <section className="mb-6 space-y-3">
        <h3 className="font-semibold">Global Browse exclusions</h3>
        <p className="text-sm">Hide titles matching any of these rules in Browse and Discovery, regardless of the selected filter preset. Library and Wishlist are unchanged.</p>
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" checked={rules.enabled} disabled={ruleBusy} onChange={e => editRule({ type: 'enable', enabled: e.target.checked })} />
          Enable global Browse exclusions
        </label>
        <form className="flex flex-wrap gap-2" onSubmit={e => { e.preventDefault(); editRule({ type: 'add', rule: { kind, value } }) }}>
          <select aria-label="Rule type" value={kind} onChange={e => setKind(e.target.value)} className="bg-primary border border-border rounded p-2">
            <option value="tag">Tag</option>
            <option value="engine">Engine</option>
            <option value="category">Category</option>
            <option value="status">Status</option>
          </select>
          <input aria-label="Rule value" value={value} onChange={e => setValue(e.target.value)} placeholder="Exact value" maxLength={250} className="flex-1 bg-primary border border-border rounded p-2" />
          <button type="submit" disabled={ruleBusy || !value.trim()} className="bg-accent text-white rounded px-3 disabled:opacity-60">Add rule</button>
        </form>
        {rules.rules.length === 0 ? <p className="text-sm opacity-70">No global exclusion rules.</p> : (
          <ul className="space-y-1">
            {rules.rules.map(rule => (
              <li key={JSON.stringify(rule)} className="flex justify-between gap-2 p-2 bg-primary border border-border rounded">
                <span className="break-words min-w-0"><span className="capitalize">{rule.kind}</span>: {rule.value}</span>
                <button type="button" disabled={ruleBusy} onClick={() => editRule({ type: 'remove', rule })} className="bg-danger rounded px-2 text-sm">Remove rule</button>
              </li>
            ))}
          </ul>
        )}
      </section>
      <h3 className="font-semibold mb-2">Games and creators</h3>
      <p className="text-sm text-text mb-4">
        Blacklisted games and creators are hidden from Browse, except titles already in your library. Remove an entry to show it again.
      </p>
      {loaded && entries.length === 0 ? (
        <p className="text-text">No blacklisted games or creators.</p>
      ) : (
        <ul className="space-y-2">
          {entries.map((entry) => {
            const details = [
              entry.creator,
              SOURCE_LABELS[entry.source] || entry.source,
              formatBlacklistedAt(entry.blacklisted_at),
            ].filter(Boolean).join(' · ')
            const removing = removingKey === entry.identity_key
            return (
              <li
                key={entry.identity_key}
                className="flex flex-col sm:flex-row sm:justify-between sm:items-center gap-2 p-2 bg-primary border border-border rounded"
              >
                <div className="flex items-center gap-3 min-w-0">
                  {entry.banner_url && (
                    <img
                      src={entry.banner_url}
                      alt=""
                      className="w-16 h-9 object-cover rounded shrink-0"
                      // A dead remote banner is common for old threads; an
                      // empty slot reads better than the broken-image glyph.
                      onError={(e) => { e.currentTarget.style.visibility = 'hidden' }}
                    />
                  )}
                  <div className="min-w-0 break-words">
                    <div className="font-medium">{entry.title}</div>
                    {details && <div className="text-[11px] opacity-70">{details}</div>}
                  </div>
                </div>
                <button
                  onClick={() => handleRemove(entry)}
                  disabled={removing}
                  className="p-1 bg-danger text-text rounded hover:bg-dangerHover shrink-0 self-start sm:self-auto disabled:opacity-60"
                >
                  {removing ? 'Removing…' : 'Remove'}
                </button>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

export default BlacklistSettings
