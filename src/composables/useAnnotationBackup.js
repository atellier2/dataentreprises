import { exportAnnotations, importAnnotations } from '../db/prospectionDb'
import { normalizeEmoji } from '../utils/emoji'

const FILE_TYPE = 'prospection-annotations'
// `positions` and `unlocated` came later but are optional: a version of the app
// that predates them still imports the notes and emojis of a file that has them.
const FILE_VERSION = 1

const SIRET = /^\d{14}$/
const isPosition = p =>
  Array.isArray(p) && p.length === 2 && p.every(Number.isFinite) && Math.abs(p[0]) <= 90 && Math.abs(p[1]) <= 180
const isAddress = a => typeof a === 'string' && a.length > 0

// The entries of a { [siret]: value } map that look right, or null if none.
function cleanMap(map, isValid) {
  if (!map || typeof map !== 'object' || Array.isArray(map)) return null
  const kept = Object.entries(map).filter(([siret, value]) => SIRET.test(siret) && isValid(value))
  return kept.length ? Object.fromEntries(kept) : null
}

const filledOrNothing = map => (map && Object.keys(map).length ? map : undefined)

// Backs up the personal data only (notes, emojis and the outcome of geocoding,
// keyed by siren); the fiches themselves can be downloaded again from the API.
export function useAnnotationBackup() {
  // Resolves with the number of fiches saved to the file.
  async function exportToFile() {
    const annotations = (await exportAnnotations())
      .map(a => ({
        siren: a.siren,
        text: a.text || undefined,
        emoji: a.emoji || undefined,
        positions: filledOrNothing(a.positions),
        unlocated: filledOrNothing(a.unlocated)
      }))
      .filter(a => a.text || a.emoji || a.positions || a.unlocated)
    const payload = { type: FILE_TYPE, version: FILE_VERSION, exportedAt: new Date().toISOString(), annotations }
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `prospection-notes-${new Date().toISOString().slice(0, 10)}.json`
    link.click()
    URL.revokeObjectURL(url)
    return annotations.length
  }

  // Resolves with the number of fiches restored. Throws an Error
  // with a user-facing message if the file isn't a valid backup.
  async function importFromFile(file) {
    let data
    try {
      data = JSON.parse(await file.text())
    } catch {
      throw new Error("Ce fichier n'est pas un JSON valide.")
    }
    if (data?.type !== FILE_TYPE || !Array.isArray(data.annotations)) {
      throw new Error("Ce fichier n'est pas une sauvegarde de notes Prospection.")
    }
    if (data.version > FILE_VERSION) {
      throw new Error('Cette sauvegarde vient d\'une version plus récente de l\'application.')
    }
    const records = []
    for (const a of data.annotations) {
      if (typeof a?.siren !== 'string' || !a.siren) continue
      const text = typeof a.text === 'string' ? a.text.trim() : ''
      const emoji = normalizeEmoji(a.emoji)
      const positions = cleanMap(a.positions, isPosition)
      const unlocated = cleanMap(a.unlocated, isAddress)
      if (text || emoji || positions || unlocated) records.push({ siren: a.siren, text, emoji, positions, unlocated })
    }
    if (!records.length) throw new Error('Aucune annotation dans ce fichier.')
    await importAnnotations(records)
    return records.length
  }

  return { exportToFile, importFromFile }
}
