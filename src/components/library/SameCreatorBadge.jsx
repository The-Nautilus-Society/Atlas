// Render alongside existing banner fields instead of covering a favorite or
// wishlist badge. Only the combined related row passes this marker.
export default function SameCreatorBadge() {
  return <span role="img" aria-label="Same creator" title="Same creator"
    className="shrink-0 inline-flex items-center justify-center px-1.5 py-0.5 rounded-sm bg-black/80 text-white text-sm border border-white/60">
    <i className="fas fa-user" aria-hidden="true"/>
  </span>
}
