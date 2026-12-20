// Where an installed version came from: versions.source (#348). Imports,
// downloads and manual adds write null, 'download', 'manual' or a host name,
// and the user cannot tell those apart, so everything that is not a store
// launcher is grouped as one "Local import" bucket.
export const VERSION_SOURCE_OPTIONS = [
  { value: 'local', label: 'Local import' },
  { value: 'steam', label: 'Steam' },
  { value: 'gog', label: 'GOG' },
  { value: 'itch', label: 'itch.io' },
]

const STORE_SOURCES = new Set(VERSION_SOURCE_OPTIONS.map((opt) => opt.value).filter((value) => value !== 'local'))
export const VERSION_SOURCE_VALUES = VERSION_SOURCE_OPTIONS.map((opt) => opt.value)

export const versionSourceBucket = (source) => {
  const normalized = String(source || '').trim().toLowerCase()
  return STORE_SOURCES.has(normalized) ? normalized : 'local'
}
