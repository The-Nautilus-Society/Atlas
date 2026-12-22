const inputClass = 'w-full rounded border border-border bg-primary p-2'

// The text field remains editable so portable or locally built runners work too.
export default function LinuxRunnerField({ runner, value, versions = [], onChange, inherited = false }) {
  const wine = runner === 'wine'
  const manual = value && value !== 'system' && !versions.some(item => item.path === value)
  const label = wine ? 'Wine executable' : 'Installed Proton folder'
  return (
    <div className="grid gap-2">
      <label className="grid gap-1">
        {wine ? 'Wine version' : 'Proton version'}
        <select className={inputClass} value={value} onChange={event => onChange(event.target.value)}>
          <option value="">{inherited ? 'Use global default' : wine ? 'System Wine' : 'Choose Proton or enter its path below'}</option>
          {wine && inherited && <option value="system">System Wine (override default)</option>}
          {manual && <option value={value}>Custom: {value}</option>}
          {versions.map(item => <option key={item.path} value={item.path}>{item.label}</option>)}
        </select>
      </label>
      <label className="grid gap-1">
        {label}
        <input className={inputClass} value={value === 'system' ? '' : value}
          placeholder={wine ? 'Absolute path to Wine' : 'Absolute path to a Proton installation'}
          onChange={event => onChange(event.target.value)} />
      </label>
    </div>
  )
}
