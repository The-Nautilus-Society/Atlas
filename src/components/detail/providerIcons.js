// All icon assets are Vite imports, so the renderer works with no internet.
// Never load a favicon from a URL stored in a title's metadata.
import { SOURCE_ICON_MAP } from '../../assets/icons/sourceIcons.js'
const files = import.meta.glob('../../assets/icons/providers/*.{svg,png}', { eager: true, query: '?url', import: 'default' })
const assets = Object.fromEntries(Object.entries(files).map(([path, asset]) => [path.split('/').pop().split('.')[0], asset]))
const icons = { ...assets, f95zone: assets.f95zone, lewdcorner: SOURCE_ICON_MAP.lewdcorner, steam: SOURCE_ICON_MAP.steam, gog: SOURCE_ICON_MAP.gog }

const hostAliases = {
  'f95zone.to': 'f95zone', 'f95zone.com': 'f95zone', 'lewdcorner.com': 'lewdcorner',
  'steampowered.com': 'steam', 'steamcommunity.com': 'steam', 'gog.com': 'gog',
  'patreon.com': 'patreon', 'subscribestar.com': 'subscribestar', 'subscribestar.adult': 'subscribestar',
  'itch.io': 'itchdotio', 'discord.com': 'discord', 'discord.gg': 'discord', 'twitter.com': 'x', 'x.com': 'x',
  'ko-fi.com': 'kofi', 'buymeacoffee.com': 'buymeacoffee', 'facebook.com': 'facebook', 'bsky.app': 'bluesky', 'bsky.social': 'bluesky',
  'gamejolt.com': 'gamejolt', 'dlsite.com': 'dlsite', 'dlsite.net': 'dlsite', 'oppaiman.com': 'oppaiman',
  'vndb.org': 'vndb', 'fantia.jp': 'fantia', 'lifeselector.com': 'lifeselector', 'reddit.com': 'reddit',
  'wikipedia.org': 'wikipedia', 'imdb.com': 'imdb', 'metacritic.com': 'metacritic', 'wordpress.com': 'wordpress',
  'blogspot.com': 'blogger', 'fc2.com': 'fc2', 'myabandonware.com': 'myabandonware', 'delistedgames.com': 'delistedgames',
  'pcgamingwiki.com': 'pcgamingwiki', 'gumroad.com': 'gumroad', 'boosty.to': 'boosty', 'fanbox.cc': 'fanbox', 'afdian.com': 'afdian', 'afdian.net': 'afdian',
}
const keyAliases = {
  f95_id: 'f95zone', f95_thread: 'f95zone', lc_id: 'lewdcorner', lewdcorner_id: 'lewdcorner', lewdcorner_url: 'lewdcorner', lewdcorner: 'lewdcorner',
  steam_id: 'steam', steam_appid: 'steam', steam_urls: 'steam', steam_community: 'steam',
  gog_id: 'gog', gog_appid: 'gog', gog_url: 'gog', itch: 'itchdotio', itch_url: 'itchdotio',
  twitter: 'x', vndb_id: 'vndb', distant_id: 'distant',
}
const initials = { subscribestar: 'SS', dlsite: 'DL', oppaiman: 'OP', distant: 'D', lifeselector: 'LS', pcgamingwiki: 'PCW' }
export function providerIcon({ key, url, label } = {}) {
  let host = ''
  try { host = new URL(url).hostname.toLowerCase().replace(/\.$/, '') } catch { /* raw IDs may not have a URL */ }
  // Match the entire hostname or a genuine subdomain, never a lookalike suffix.
  const domain = Object.keys(hostAliases).find(base => host === base || host.endsWith('.' + base))
  const provider = domain ? hostAliases[domain] : keyAliases[key] || (key && (icons[key] || initials[key]) ? key : null)
  return { provider: provider || host.replace(/^www\./, '') || key || label, image: icons[provider] || null, initials: initials[provider] || (host.replace(/^www\./, '') || label || '?').split(/[.\s_-]/)[0].slice(0, 2).toUpperCase() }
}
