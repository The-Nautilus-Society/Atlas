// Both hero and sticky Back controls show the same compact gallery position.
export default function GalleryPosition({ navigation }) {
  if (!navigation || (navigation.discovery || navigation.queueMode)) return null
  return (
    <span role="status" aria-label="Gallery position" aria-description="Use Left and Right arrow keys to change titles"
      title="Use Left and Right arrow keys to change titles" className="shrink-0 whitespace-nowrap tabular-nums text-xs text-muted bg-primary px-2 py-1 rounded">
      {navigation.index + 1} / {navigation.total}
    </span>
  )
}
