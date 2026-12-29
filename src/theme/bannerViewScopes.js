export const BANNER_VIEW_SCOPES = ['library', 'browse', 'wishlist', 'favorites']
export const bannerViewFor = (libraryMode, savedFilterId) => {
  if (libraryMode === 'catalog') return 'browse'
  if (libraryMode === 'wishlist') return 'wishlist'
  return savedFilterId === 'builtin-favorites' ? 'favorites' : 'library'
}
