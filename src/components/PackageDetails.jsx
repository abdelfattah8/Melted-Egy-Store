import { splitText } from '../utils/packages.js'

/** Package + flavor split of a cart line or order item. Renders nothing for other items. */
export default function PackageDetails({ item }) {
  if (item?.type !== 'package' || !item.package) return null
  const split = splitText(item)
  return (
    <div className="package-details">
      <span>Package: {item.package.label}</span>
      {split && <span>{item.flavorLabel || 'Flavor'}: {split}</span>}
    </div>
  )
}
