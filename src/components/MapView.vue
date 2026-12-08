<script setup>
import { ref, computed, watch, onMounted, onBeforeUnmount } from 'vue'
import L from 'leaflet'
import 'leaflet.markercluster'
import 'leaflet/dist/leaflet.css'
import 'leaflet.markercluster/dist/MarkerCluster.css'
import 'leaflet.markercluster/dist/MarkerCluster.Default.css'
import { positionOf, canGeocode, geocode } from '../utils/geocoding'
import { sleep, isAbort, FETCH_PACING_MS } from '../api/rechercheEntreprises'

const props = defineProps({
  // [{ company, establishments }]
  rows: { type: Array, required: true },
  notes: { type: Object, required: true },
  emojis: { type: Object, required: true },
  // { [siren]: { [siret]: [lat, lon] } }, the positions geocoded earlier.
  positions: { type: Object, required: true },
  // { [siren]: { [siret]: address } }, the addresses the geocoder didn't find.
  unlocated: { type: Object, required: true }
})

const emit = defineEmits(['geocoded'])

// One point per établissement; `position` is null while we don't know it.
const places = computed(() => props.rows.flatMap(({ company, establishments }) =>
  establishments.map(e => ({
    siren: company.siren,
    name: company.nom_complet || company.nom_raison_sociale || '(nom inconnu)',
    establishment: e,
    position: positionOf(e) || props.positions[company.siren]?.[e.siret] || null
  }))
))
const located = computed(() => places.value.filter(p => p.position))
const missingCount = computed(() => places.value.length - located.value.length)

// ------------------------------------------------------------- geocoding ----

const searching = ref(false)
const geocodingError = ref(false)
// Never asked twice while the map is open, whatever happens to the answer.
const asked = new Set()

// An address already known to be unfindable is only tried again once the API
// gives a different one for the établissement.
function needsGeocoding(place) {
  const e = place.establishment
  return !place.position && !asked.has(e.siret) && canGeocode(e) &&
    props.unlocated[place.siren]?.[e.siret] !== e.adresse
}
const controller = new AbortController()

async function geocodeMissing() {
  if (searching.value || failed.value) return
  searching.value = true
  geocodingError.value = false
  const { signal } = controller
  try {
    for (;;) {
      // Looked up again each turn: the filters may have changed meanwhile.
      const place = places.value.find(needsGeocoding)
      if (!place) break
      const { siret, adresse } = place.establishment
      asked.add(siret)
      const position = await geocode(place.establishment, { signal })
      emit('geocoded', { siren: place.siren, siret, position, adresse })
      await sleep(FETCH_PACING_MS, signal)
    }
  } catch (e) {
    if (!isAbort(e)) geocodingError.value = true
  } finally {
    searching.value = false
  }
}

// ------------------------------------------------------------------- map ----

const el = ref(null)
const failed = ref(false)
let map = null
let markers = null

// Built node by node: names, addresses and notes are never read as HTML.
function popupFor(place) {
  const box = document.createElement('div')
  box.className = 'map-popup'

  const link = document.createElement('a')
  link.className = 'company-link'
  link.href = `https://annuaire-entreprises.data.gouv.fr/entreprise/${place.siren}`
  link.target = '_blank'
  link.rel = 'noopener'
  link.textContent = place.name

  const address = document.createElement('span')
  address.textContent = place.establishment.adresse || place.establishment.libelle_commune || ''
  box.append(link, address)

  if (props.notes[place.siren]) {
    const note = document.createElement('em')
    note.textContent = props.notes[place.siren]
    box.append(note)
  }
  return box
}

function markerFor(place) {
  const symbol = document.createElement('span')
  symbol.textContent = props.emojis[place.siren] || '📍'
  const icon = L.divIcon({ html: symbol, className: 'map-emoji', iconSize: [28, 28], popupAnchor: [0, -12] })
  return L.marker(place.position, { icon, title: place.name }).bindPopup(() => popupFor(place))
}

const keyOf = place => `${place.siren}:${place.establishment.siret}`

// Markers on the map, by établissement: a change of filters or a newly
// geocoded address only touches the markers concerned, not the thousands of
// others a large base can show.
const drawn = new Map()

function draw() {
  if (!markers) return
  const wanted = new Map(located.value.map(p => [keyOf(p), p]))
  const gone = []
  for (const [key, marker] of drawn) {
    if (wanted.has(key)) continue
    gone.push(marker)
    drawn.delete(key)
  }
  const added = []
  for (const [key, place] of wanted) {
    if (drawn.has(key)) continue
    const marker = markerFor(place)
    drawn.set(key, marker)
    added.push(marker)
  }
  markers.removeLayers(gone)
  markers.addLayers(added)
}

// Recentres on the points when the map opens and when the filters change, but
// not when a geocoded address joins: the view would jump while browsing.
function fit() {
  if (!map || !located.value.length) return
  map.fitBounds(located.value.map(p => p.position), { padding: [30, 30], maxZoom: 15, animate: false })
}

watch(located, draw)
watch(() => props.rows, fit)
watch(places, geocodeMissing)

let resizeObserver = null

// A map that fails to build must not take the rest of the page with it: the
// message replaces it, and leaving the view still works.
onMounted(() => {
  try {
    map = L.map(el.value).setView([46.6, 2.5], 6)
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      // OpenStreetMap's tile servers refuse requests without a referer.
      referrerPolicy: 'strict-origin-when-cross-origin',
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">contributeurs OpenStreetMap</a>'
    }).addTo(map)
    markers = L.markerClusterGroup({ maxClusterRadius: 40 }).addTo(map)
    draw()
    fit()
    resizeObserver = new ResizeObserver(() => map.invalidateSize())
    resizeObserver.observe(el.value)
  } catch (e) {
    console.error(e)
    failed.value = true
    markers = null
    map?.remove()
    map = null
    return
  }
  geocodeMissing()
})

onBeforeUnmount(() => {
  controller.abort()
  resizeObserver?.disconnect()
  map?.remove()
})
</script>

<template>
  <div class="map-view">
    <div v-if="failed" class="status error">
      La carte n'a pas pu s'afficher. Rechargez la page ; si l'erreur persiste, signalez-la.
    </div>
    <div v-else class="hint">
      {{ located.length }} adresse(s) sur la carte
      <template v-if="searching && missingCount"> · localisation en cours...</template>
      <template v-else-if="missingCount"> · {{ missingCount }} non localisée(s)</template>
      <span v-if="geocodingError" class="error-text">
        · le service de géocodage ne répond pas
        <button type="button" class="link-btn inline-link" @click="geocodeMissing">Réessayer</button>
      </span>
    </div>
    <div v-show="!failed" ref="el" class="map-canvas"></div>
  </div>
</template>
