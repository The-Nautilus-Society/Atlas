import { ActionMenu } from '../importer/ImporterSourceMenu.jsx'
import { presetMode, presetsForMode } from '../../utils/recommendationPresets.js'

const groups = [
  ['discovery','Discovery Queue','fas fa-compass'],
  ['play','Play Queue','fas fa-play'],
  ['cleanup','Cleanup Review','fas fa-broom'],
  ['update','Update Queue','fas fa-download'],
]

// Keep all saved presets accessible directly from either nav layout. Only
// public discovery depends on the Browse opt-in; local queues always work.
export default function QueueMenu({children,placement,presets,browseAvailable,onSelect}) {
  const items = groups.flatMap(([mode,group,icon]) =>
    mode === 'discovery' && !browseAvailable ? [] : presetsForMode(presets,mode).map(preset => ({
      id:preset.id,label:preset.name,group,icon,description:preset.description || group,
    })))
  return <ActionMenu placement={placement === 'sidebar' ? 'sidebarTop' : placement} items={items} label="Queues" fitViewport
    onSelect={id=>{const preset=presets.find(p=>p.id===id); if (preset) onSelect?.(presetMode(preset),id)}}>{children}</ActionMenu>
}
