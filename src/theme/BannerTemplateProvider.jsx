import { createContext, useContext, useEffect, useState, useCallback, useRef } from 'react'
import {
  CLASSIC_BANNER_LAYOUT_ID,
  CUSTOM_BANNER_LAYOUT_ID,
  getBannerLayoutById,
  normalizeBannerLayout,
  normalizeBannerPreset,
  normalizeBannerLayoutId,
} from '../components/library/bannerLayout/bannerLayoutSchema.js'
import { BANNER_VIEW_SCOPES } from './bannerViewScopes.js'
import { defaultBannerLayouts } from '../components/library/bannerLayout/defaultBannerLayouts.js'

const builtInLayoutIds = new Set(defaultBannerLayouts.map((layout) => layout.id))

const classicTemplate = {
  type: 'layout',
  value: getBannerLayoutById(defaultBannerLayouts, CLASSIC_BANNER_LAYOUT_ID),
}

const BannerTemplateContext = createContext(null)

/**
 * Resolves "which banner template/layout is currently selected" exactly
 * once per window, instead of once per <GameBanner> instance. Before this
 * provider existed, every single banner card in the Browse/Library grid
 * called getSelectedBannerTemplate() (and often getCustomBannerLayout()/
 * getUserBannerLayouts() too) on its own mount — with a 250-item Browse
 * page that meant hundreds of redundant main-process round trips firing
 * at once just to figure out which layout to draw, every time the grid
 * re-rendered.
 *
 * Wrap the window root that renders <GameBanner> (currently just App.jsx /
 * src/windows/main.jsx) in this provider, then have GameBanner read
 * useBannerTemplate() instead of resolving its own copy.
 */
export function BannerTemplateProvider({ children }) {
  const [selectedTemplates, setSelectedTemplates] = useState({ global: classicTemplate })
  const generation = useRef(0)
  const loadSelectedTemplate = useCallback(async () => {
    const epoch = ++generation.current
    try {
      const api = window.electronAPI
      const [globalId, ...viewIds] = await Promise.all([
        api.getSelectedBannerTemplate(),
        ...BANNER_VIEW_SCOPES.map(scope => api.getSelectedBannerTemplate(scope)),
      ])
      const ids = [globalId, ...viewIds]
      const normalizedIds = ids.filter(Boolean).map(normalizeBannerLayoutId)
      const custom = normalizedIds.includes(CUSTOM_BANNER_LAYOUT_ID)
        ? await api.getCustomBannerLayout?.() : null
      const userPresets = normalizedIds.some(id => !builtInLayoutIds.has(id) && id !== CUSTOM_BANNER_LAYOUT_ID)
        ? await api.getUserBannerLayouts?.() : []
      const classicLayout = classicTemplate.value
      const cache = new Map()
      const validLayout = value => value && typeof value === 'object' && Array.isArray(value.fields)
      const resolve = async selected => {
        if (!selected) return null
        const id = normalizeBannerLayoutId(selected)
        if (cache.has(id)) return cache.get(id)
        let result = null
        if (id === CUSTOM_BANNER_LAYOUT_ID) {
          if (validLayout(custom)) result = { type: 'layout', value: normalizeBannerLayout(custom, classicLayout) }
        } else if (builtInLayoutIds.has(id)) {
          result = { type: 'layout', value: getBannerLayoutById(defaultBannerLayouts, id) }
        } else {
          const preset = (Array.isArray(userPresets) ? userPresets : []).find(p => p?.id === id)
          if (validLayout(preset?.layout)) {
            const normalized = normalizeBannerPreset(preset, classicLayout)
            if (normalized?.layout) result = { type: 'layout', value: normalized.layout }
          } else {
            const templates = import.meta.glob('../assets/templates/banner/*.js', { eager: false })
            const load = templates[`../assets/templates/banner/${selected}.js`]
            if (load) {
              try { result = { type: 'legacy', value: (await load()).default } }
              catch (err) { console.warn('Could not load legacy banner template:', err) }
            }
          }
        }
        cache.set(id, result)
        return result
      }
      const global = await resolve(globalId) || classicTemplate
      const next = { global }
      for (const [index, scope] of BANNER_VIEW_SCOPES.entries()) {
        next[scope] = await resolve(viewIds[index]) || global
      }
      if (epoch === generation.current) setSelectedTemplates(next)
    } catch (err) {
      console.error('Error loading banner template:', err)
      if (epoch === generation.current) setSelectedTemplates({ global: classicTemplate })
    }
  }, [])

  useEffect(() => {
    loadSelectedTemplate()
  }, [loadSelectedTemplate])

  useEffect(() => {
    const handleVisibilityChange = () => {
      if (!document.hidden) loadSelectedTemplate()
    }

    window.addEventListener('focus', loadSelectedTemplate)
    document.addEventListener('visibilitychange', handleVisibilityChange)
    const removeBannerLayoutListener = window.electronAPI.onBannerLayoutUpdated?.(loadSelectedTemplate)
    return () => {
      generation.current++
      window.removeEventListener('focus', loadSelectedTemplate)
      document.removeEventListener('visibilitychange', handleVisibilityChange)
      if (typeof removeBannerLayoutListener === 'function') removeBannerLayoutListener()
    }
  }, [loadSelectedTemplate])

  return (
    <BannerTemplateContext.Provider value={selectedTemplates}>
      {children}
    </BannerTemplateContext.Provider>
  )
}

/**
 * Returns the currently selected banner template as { type, value } —
 * type is 'layout' (value is a normalized banner layout object, rendered
 * via <BannerLayoutRenderer>) or 'legacy' (value is a legacy banner
 * component, rendered directly). Falls back to the classic built-in
 * layout if called outside a <BannerTemplateProvider> so existing
 * consumers don't crash; in practice every window that renders
 * <GameBanner> should be wrapped in the provider.
 */
export function useBannerTemplate(scope = 'global') {
  const ctx = useContext(BannerTemplateContext)
  return ctx?.[scope] || ctx?.global || classicTemplate
}
