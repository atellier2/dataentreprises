// Fallback for the établissements the company API gives no coordinates for,
// using the IGN's public geocoder (no key needed).
const GEOCODER = 'https://data.geopf.fr/geocodage/search'
// Below this the answer is more likely another street than the one asked for.
const MIN_SCORE = 0.4

// [lat, lon] already carried by the fiche, or null.
export function positionOf(etablissement) {
  const lat = parseFloat(etablissement.latitude)
  const lon = parseFloat(etablissement.longitude)
  return Number.isFinite(lat) && Number.isFinite(lon) ? [lat, lon] : null
}

// False for addresses that are withheld ("[ND]", non diffusible) or outside
// France (no INSEE commune code).
export function canGeocode(etablissement) {
  const { siret, adresse, commune } = etablissement
  return Boolean(siret && adresse && commune) && !/\[ND\]|NON.DIFFUSIBLE/i.test(adresse)
}

// Resolves with [lat, lon], or null when the address isn't found. Throws if the
// service can't be reached, so that the caller can try again later.
export async function geocode(etablissement, { signal } = {}) {
  const params = new URLSearchParams({
    q: etablissement.adresse.slice(0, 200),
    citycode: etablissement.commune,
    limit: '1'
  })
  const res = await fetch(`${GEOCODER}?${params}`, { signal })
  // 400: the address itself is unusable, no point in retrying it.
  if (res.status === 400) return null
  if (!res.ok) throw new Error(`Géocodage : erreur ${res.status}`)
  const feature = (await res.json()).features?.[0]
  if (!feature || feature.properties.score < MIN_SCORE) return null
  const [lon, lat] = feature.geometry.coordinates
  return [lat, lon]
}
