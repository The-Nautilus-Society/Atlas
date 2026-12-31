const BASE={playColor:'#5da000',updateColor:'#3177c9',dropdownColor:'#be783a',dropdownUseThemeAccent:true,seamColor:'#e0e9c7',seamUseThemeBackground:true,seamWidth:1,expansion:16,restAngle:110,tiltSwing:34,rotationAnchor:0,curvature:35,responseMs:270,returnDelayMs:300,returnResponseMs:350,bounce:32,horizontalBounce:32,labelSize:16,iconSize:16,iconGap:6,playLabelX:0,updateLabelX:0,playHoverX:0,updateHoverX:0,playHoverY:0,updateHoverY:0,playLabelRotation:0,updateLabelRotation:0,playHoverRotation:0,updateHoverRotation:0,labelY:0,iconY:0,playTextColor:'#f9fbee',updateTextColor:'#f9fbee',dropdownTextColor:'#17110c',verticalResponse:false,mirrorAngles:true,disableMotion:false};
export const SPLIT_ACTION_PRESETS={liquid:{...BASE},
  arcade:{...BASE,seamWidth:0,expansion:16,restAngle:90,tiltSwing:60,rotationAnchor:80,curvature:0,responseMs:200,returnDelayMs:500,returnResponseMs:200,bounce:30,horizontalBounce:30,labelSize:16,iconSize:16,playHoverX:-15,updateHoverX:15},
  sharp:{...BASE,expansion:0,restAngle:122,tiltSwing:0,curvature:0,responseMs:0,returnDelayMs:0,returnResponseMs:0,bounce:0,horizontalBounce:0,disableMotion:true},
  vertical:{...BASE,seamWidth:0,expansion:0,restAngle:90,tiltSwing:0,curvature:0,responseMs:0,returnDelayMs:0,returnResponseMs:0,bounce:0,horizontalBounce:0,labelSize:16,iconSize:16,disableMotion:true},
  classic:{...BASE,seamWidth:4,expansion:0,restAngle:90,tiltSwing:0,curvature:0,responseMs:0,returnDelayMs:0,returnResponseMs:0,bounce:0,horizontalBounce:0,disableMotion:true},
  verticalSpring:{...BASE,seamWidth:0,expansion:20,restAngle:90,tiltSwing:0,curvature:0,responseMs:250,bounce:0,horizontalBounce:30,labelSize:16,iconSize:16,disableMotion:false},
 propeller:{...BASE,seamWidth:0,expansion:16,restAngle:90,tiltSwing:52,rotationAnchor:100,curvature:0,responseMs:260,returnDelayMs:250,returnResponseMs:360,bounce:25,horizontalBounce:0,playHoverX:-8,updateHoverX:8,playHoverRotation:-10,updateHoverRotation:10},
 glide:{...BASE,seamWidth:0,expansion:19,restAngle:120,tiltSwing:0,curvature:0,responseMs:150,returnDelayMs:175,returnResponseMs:290,bounce:0,horizontalBounce:0,playHoverX:-4,updateHoverX:4},
 tide:{...BASE,seamWidth:0,expansion:21,restAngle:90,tiltSwing:24,rotationAnchor:20,curvature:52,responseMs:240,returnDelayMs:350,returnResponseMs:650,bounce:45,horizontalBounce:32,playHoverX:-11,updateHoverX:11,verticalResponse:true},
 snap:{...BASE,seamWidth:0,expansion:15,restAngle:90,tiltSwing:45,rotationAnchor:65,curvature:0,responseMs:0,returnDelayMs:0,returnResponseMs:0,bounce:0,horizontalBounce:0,playHoverX:-10,updateHoverX:10}};
export const SPLIT_ACTION_NUMBERS=[
  ['expansion','Expansion','% of total control width',0,25,1,'%'],
  ['restAngle','Resting angle','30–150°; 90° is vertical',30,150,1,'°'],
  ['tiltSwing','Rotation range','Mirrored: 60° gives 30° / 150°; 0° locks resting angle',0,60,1,'°'],
  ['rotationAnchor','Rotation anchor','0% = moves sideways freely; 100% = pivots around the center, while rotation is enabled',0,100,1,'%'],
  ['curvature','Liquid bow','Bézier curve offset, zero = straight',0,60,1,'px'],
  ['seamWidth','Seam width','0 px hides the divider line; both action surfaces remain',0,6,.25,'px'],
  ['responseMs','Response time','Lower = faster to reach pointer target',0,700,10,'ms'],
  ['returnDelayMs','Exit hold','Keep the current look after the pointer leaves',0,1500,25,'ms'],
  ['returnResponseMs','Return response','Time to move back to the resting shape after the hold',0,1000,10,'ms'],
  ['bounce','Rotation / liquid spring','Overshoot for rotation and liquid bow; 0% settles without wobble',0,65,1,'%'],
  ['horizontalBounce','Horizontal spring','Sideways overshoot and momentum after moving the mouse; independent of rotation and liquid bow',0,65,1,'%'],
  ['labelSize','Text size','Both action labels',10,22,1,'px'],
  ['iconSize','Icon size','Play and Update icons',8,24,1,'px'],
  ['iconGap','Icon spacing','Space between icon and label',0,16,1,'px'],
  ['playLabelX','Play resting X','Horizontal offset from its center at rest',-30,30,1,'px'],
  ['playHoverX','Play hover X','Horizontal offset while Play is active',-30,30,1,'px'],
  ['updateLabelX','Update resting X','Horizontal offset from its center at rest',-30,30,1,'px'],
  ['updateHoverX','Update hover X','Horizontal offset while Update is active',-30,30,1,'px'],
  ['playLabelRotation','Play resting angle','Rotate Play text and icon at rest',-45,45,1,'°'],
  ['playHoverRotation','Play hover angle','Rotate Play text and icon when its side is active',-45,45,1,'°'],
  ['updateLabelRotation','Update resting angle','Rotate Update text and icon at rest',-45,45,1,'°'],
  ['updateHoverRotation','Update hover angle','Rotate Update text and icon when its side is active',-45,45,1,'°'],
  ['labelY','Resting label Y','Move both labels up or down at rest',-10,10,1,'px'],
  ['playHoverY','Play hover Y','Vertical offset while Play is active',-10,10,1,'px'],
  ['updateHoverY','Update hover Y','Vertical offset while Update is active',-10,10,1,'px'],
  ['iconY','Icon vertical position','Independent icon baseline offset',-8,8,1,'px']
];
export const SPLIT_ACTION_COLORS=[
  ['playColor','Play'],
  ['updateColor','Update'],
  ['dropdownColor','Dropdown'],
  ['seamColor','Seam'],
  ['playTextColor','Play text'],
  ['updateTextColor','Update text'],
  ['dropdownTextColor','Dropdown text']
];

export const SPLIT_ACTION_DEFAULT = SPLIT_ACTION_PRESETS.verticalSpring
export const SPLIT_ACTION_LABELS = {
  verticalSpring: 'Vertical Spring', vertical: 'Vertical 90°', classic: 'Classic Split', arcade: 'Arcade',
  liquid: 'Liquid', sharp: 'Sharp & static', propeller: 'Propeller',
  glide: 'Glide', tide: 'Tide', snap: 'Snap',
}
export const SPLIT_ACTION_FLAGS = [
  ['seamUseThemeBackground', 'Match divider to theme background'],
  ['dropdownUseThemeAccent', 'Use theme accent for version dropdown'],
  ['mirrorAngles', 'Mirror active angles around 90°'],
  ['verticalResponse', 'Respond to vertical mouse movement'],
  ['disableMotion', 'Disable motion (instant transitions)'],
]
const clamp = (value, min, max) => Math.max(min, Math.min(max, value))

// Plain JSON in the theme file, validated on every external/imported theme.
export function normalizeSplitAction(input) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {}
  const next = { ...SPLIT_ACTION_DEFAULT }
  for (const [key, , , min, max] of SPLIT_ACTION_NUMBERS) {
    if (typeof source[key] === 'number' && Number.isFinite(source[key])) next[key] = clamp(source[key], min, max)
  }
  for (const [key] of SPLIT_ACTION_COLORS) {
    if (typeof source[key] === 'string' && /^#[0-9a-f]{6}$/i.test(source[key])) next[key] = source[key]
  }
  for (const [key] of SPLIT_ACTION_FLAGS) {
    if (typeof source[key] === 'boolean') next[key] = source[key]
  }
  // Existing custom colors stay custom; the former stock orange migrates to theme accent.
  if (!Object.hasOwn(source, 'dropdownUseThemeAccent') &&
      (next.dropdownColor !== SPLIT_ACTION_DEFAULT.dropdownColor || next.dropdownTextColor !== SPLIT_ACTION_DEFAULT.dropdownTextColor)) {
    next.dropdownUseThemeAccent = false
  }
  if (!Object.hasOwn(source, 'seamUseThemeBackground') && next.seamColor !== SPLIT_ACTION_DEFAULT.seamColor) next.seamUseThemeBackground = false
  if (!Object.hasOwn(source, 'horizontalBounce') && Object.hasOwn(source, 'bounce')) next.horizontalBounce = next.bounce
  for (const side of ['play', 'update']) {
    if (!Object.hasOwn(source, side + 'HoverRotation') && Object.hasOwn(source, side + 'LabelRotation')) next[side + 'HoverRotation'] = next[side + 'LabelRotation']
    if (!Object.hasOwn(source, side + 'HoverX') && Object.hasOwn(source, side + 'LabelX')) next[side + 'HoverX'] = next[side + 'LabelX']
    if (!Object.hasOwn(source, side + 'HoverY') && Object.hasOwn(source, 'labelY')) next[side + 'HoverY'] = next.labelY
  }
  return next
}

// Each entry is a named reusable design inside the theme; built-ins are immutable.
export function normalizeSplitActionPresets(input) {
  if (!Array.isArray(input)) return []
  const names = new Set()
  return input.flatMap(preset => {
    const name = typeof preset?.name === 'string' ? preset.name.trim().slice(0, 80) : ''
    if (!name || names.has(name) || !preset.settings || typeof preset.settings !== 'object') return []
    names.add(name)
    return [{ name, settings: normalizeSplitAction(preset.settings) }]
  })
}

// Derive the muted caret treatment from the current theme so switching themes
// or editing live colors does not leave the old orange or an arbitrary accent.
export function splitDropdownStyle(settings) {
  return settings.dropdownUseThemeAccent ? {
    background: 'color-mix(in srgb, var(--color-primary) 70%, var(--color-accent) 30%)',
    color: 'var(--color-text)',
    border: '1px solid color-mix(in srgb, var(--color-border) 45%, var(--color-accent) 55%)',
  } : { background: settings.dropdownColor, color: settings.dropdownTextColor, border: 'none' }
}
