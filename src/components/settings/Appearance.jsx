import { useState, useEffect } from 'react'
import { useTheme } from '../../theme/ThemeProvider.jsx'
import { GRADIENT_ELIGIBLE_KEYS, resolveColorValue } from '../../theme/themes.js'
import { getBuiltInBannerLayoutOptions } from '../library/bannerLayout/defaultBannerLayouts.js'
import { normalizeBannerLayoutId } from '../library/bannerLayout/bannerLayoutSchema.js'
import BannerPresetGrid from './BannerPresetGrid.jsx'
import { BANNER_VIEW_SCOPES } from '../../theme/bannerViewScopes.js'

const SWATCH_KEYS = ['primary', 'tertiary', 'accent', 'text']

const backgroundStyleFor = (key, value) => {
  const { solid, gradient } = resolveColorValue(key, value)
  return GRADIENT_ELIGIBLE_KEYS.includes(key) && gradient !== 'none' ? gradient : solid
}

const ThemeSwatchCard = ({ theme, isActive, onSelect }) => (
  <button
    type="button"
    onClick={() => onSelect(theme)}
    className={`flex-none text-left rounded-cardTheme border-2 p-3 transition-colors ${
      isActive ? 'border-accent' : 'border-border hover:border-muted'
    }`}
    style={{ width: 225, background: backgroundStyleFor('secondary', theme.colors.secondary) }}
  >
    <div className="flex gap-1 mb-3">
      {SWATCH_KEYS.map((key) => (
        <span
          key={key}
          className="block w-6 h-6 rounded-themeSm border border-border"
          style={{ background: backgroundStyleFor(key, theme.colors[key]) }}
        />
      ))}
    </div>
    <div className="flex items-center justify-between">
      <span className="text-sm font-semibold" style={{ color: resolveColorValue('text', theme.colors.text).solid }}>
        {theme.name}
      </span>
      {isActive && <span className="text-xs text-accent font-medium">Active</span>}
    </div>
  </button>
)

const Appearance = () => {
  const { theme, setTheme, availableThemes } = useTheme()
  const builtInBannerLayouts = getBuiltInBannerLayoutOptions()
  const [selectedBannerPreset, setSelectedBannerPreset] = useState('classic')
  const [viewPresets, setViewPresets] = useState({})
  const [hasCustomLayout, setHasCustomLayout] = useState(false)
  const [userPresets, setUserPresets] = useState([])
  const [statusText, setStatusText] = useState('')

  const loadBannerSummary = async () => {
    try {
      const [selectedTemplate, presets, customLayout, ...overrides] = await Promise.all([
        window.electronAPI.getSelectedBannerTemplate(),
        window.electronAPI.getUserBannerLayouts?.(),
        window.electronAPI.getCustomBannerLayout?.(),
        ...BANNER_VIEW_SCOPES.map(scope => window.electronAPI.getSelectedBannerTemplate(scope)),
      ])
      const userBannerPresets = Array.isArray(presets) ? presets : []
      const selectedId = normalizeBannerLayoutId(selectedTemplate)
      const knownIds = new Set([...builtInBannerLayouts.map((layout) => layout.id), ...userBannerPresets.map((preset) => preset.id), 'custom'])
      const validCustom = Array.isArray(customLayout?.fields)
      setHasCustomLayout(validCustom)
      setViewPresets(Object.fromEntries(BANNER_VIEW_SCOPES.map((scope, index) => {
        const id = overrides[index] ? normalizeBannerLayoutId(overrides[index]) : ''
        return [scope, knownIds.has(id) && (id !== 'custom' || validCustom) ? id : '']
      })))
      setUserPresets(userBannerPresets)
      setSelectedBannerPreset(knownIds.has(selectedId) ? selectedId : 'classic')
    } catch (err) {
      console.error('Failed to load banner preset summary:', err)
      setStatusText('Failed to load banner presets')
    }
  }

  useEffect(() => {
    loadBannerSummary()
    const handleVisibilityChange = () => {
      if (!document.hidden) loadBannerSummary()
    }
    window.addEventListener('focus', loadBannerSummary)
    document.addEventListener('visibilitychange', handleVisibilityChange)
    const removeBannerLayoutListener = window.electronAPI.onBannerLayoutUpdated?.(loadBannerSummary)
    return () => {
      window.removeEventListener('focus', loadBannerSummary)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
      if (typeof removeBannerLayoutListener === 'function') removeBannerLayoutListener()
    }
  }, [])

  const handleSelectBannerPreset = async (presetId) => {
    setSelectedBannerPreset(presetId)
    try {
      const result = await window.electronAPI.setSelectedBannerTemplate(presetId)
      if (result?.success === false) throw new Error(result.error || 'Failed to save preset')
      setStatusText('Banner preset applied')
    } catch (err) {
      console.error('Failed to save selected banner preset:', err)
      setStatusText('Failed to apply banner preset')
    }
  }

  const handleViewPreset = async (scope, id) => {
    try {
      const result = await window.electronAPI.setSelectedBannerTemplate(id || null, scope)
      if (result?.success === false) throw new Error(result.error)
      setViewPresets(prev => ({ ...prev, [scope]: id }))
      setStatusText('Banner preset applied')
    } catch (err) {
      setStatusText('Failed to apply banner preset')
      console.error(err)
    }
  }

  return (
    <div className="p-5 text-text -webkit-app-region-no-drag">
      <div className="mb-2 flex items-center justify-between">
        <label className="block mb-3">Theme</label>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => window.electronAPI.openThemesFolder?.()}
            className="btn-shadow text-sm bg-button text-text px-3 py-1.5 rounded-buttonTheme hover:bg-buttonHover"
          >
            <i className="fas fa-folder-open mr-1.5"></i>Open Themes Folder
          </button>
          <button
            type="button"
            onClick={() => window.electronAPI.openThemeBuilder()}
            className="btn-shadow btn-glow text-sm bg-accent text-white px-3 py-1.5 rounded-buttonTheme hover:bg-accentHover"
          >
            <i className="fas fa-palette mr-1.5"></i>Open Theme Builder
          </button>
        </div>
      </div>
      <div className="flex flex-wrap gap-3">
        {availableThemes.map((availableTheme) => (
          <ThemeSwatchCard
            key={availableTheme.id}
            theme={availableTheme}
            isActive={availableTheme.id === theme.id}
            onSelect={setTheme}
          />
        ))}
      </div>
      <p className="text-xs opacity-50 mb-2">
        Changes apply immediately across all open Atlas windows. Navigation
        layout, accent bar, and filter sidebar placement are all part of a
        theme now - open the Theme Builder to customize or create one.
      </p>
      <div className="border-t border-text opacity-25 my-3"></div>

      <section className="space-y-3">
        <div className="mb-2 flex items-center justify-between">
          <label className="block mb-3 font-semibold">Global banner preset</label>
          <div className="flex items-center gap-2">
            {statusText && <span className="text-xs opacity-70 mr-1">{statusText}</span>}
            <button
              type="button"
              onClick={() => window.electronAPI.openBannersFolder?.()}
              className="btn-shadow text-sm bg-button text-text px-3 py-1.5 rounded-buttonTheme hover:bg-buttonHover"
            >
              <i className="fas fa-folder-open mr-1.5"></i>Open Banners Folder
            </button>
            <button
              type="button"
              onClick={() => window.electronAPI.openBannerEditor()}
              className="btn-shadow btn-glow text-sm bg-accent text-white px-3 py-1.5 rounded-buttonTheme hover:bg-accentHover"
            >
              <i className="fas fa-edit mr-1.5"></i>Open Banner Editor
            </button>
          </div>
        </div>
        <p className="text-xs opacity-60">
          Choose the active banner layout here — pick a card below to preview and apply it. Use the
          Banner Editor window for visual placement, sizing, field conditions, presets, and import/export.
        </p>
        <BannerPresetGrid
          userPresets={userPresets}
          selectedId={selectedBannerPreset}
          onSelect={handleSelectBannerPreset}
        />
        <div className="border-t border-border pt-3 space-y-2">
          <label className="font-semibold">Banner presets by view</label>
          <p className="text-xs opacity-60">Each view can use its own preset or inherit the global banner preset.</p>
          <div className="grid grid-cols-2 gap-3">
            {BANNER_VIEW_SCOPES.map(scope => {
              const label = scope[0].toUpperCase() + scope.slice(1)
              return (
                <label key={scope} className="flex flex-col gap-1 text-sm">
                  <span>{label}</span>
                  <select aria-label={label + ' banner preset'} className="bg-tertiary border border-border rounded p-2"
                    value={viewPresets[scope] || ''} onChange={e => handleViewPreset(scope, e.target.value)}>
                    <option value="">Inherit global preset</option>
                    {builtInBannerLayouts.map(layout => <option key={layout.id} value={layout.id}>{layout.name}</option>)}
                    {userPresets.map(preset => <option key={preset.id} value={preset.id}>{preset.name}</option>)}
                    {hasCustomLayout && <option value="custom">Custom layout</option>}
                  </select>
                </label>
              )
            })}
          </div>
        </div>
      </section>
      <div className="border-t border-text opacity-25 my-3"></div>
    </div>
  )
}

export default Appearance
