import { providerIcon } from './providerIcons.js'

export default function ProviderIcon({ link, size = 18 }) {
  const { image, initials } = providerIcon(link)
  return image
    ? <img src={image} alt="" aria-hidden="true" draggable={false} style={{ width: size, height: size, objectFit: 'contain', flexShrink: 0 }} />
    : <span aria-hidden="true" className="inline-grid shrink-0 place-items-center rounded border border-border text-muted font-semibold leading-none" style={{ width: size, height: size, fontSize: Math.max(8, size * 0.46) }}>{initials}</span>
}
