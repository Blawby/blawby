<template>
  <div class="relative border-t border-default">
    <div ref="container" data-testid="stay-area-map" role="img" :aria-label="title" class="h-56 w-full text-primary" />
    <p v-if="failed" class="absolute inset-x-0 top-1/2 text-center text-sm text-muted">{{ t('cms.the_map_could_not_load') }}</p>
  </div>
</template>

<script setup lang="ts">
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { MAP_STYLE } from '~/utils/location-map'

/** The approximate area of a home, as its listing shares it: a circle of the public radius around the public center, and no pin. */
const props = defineProps<{ center: { latitude: number; longitude: number }; radiusMeters: number; title?: string }>()
const { t } = useI18n()
const container = ref<HTMLDivElement | null>(null)
const failed = ref(false)
let map: { remove(): void } | undefined

/** The circle as a polygon on the ground, so it keeps its true size at every zoom. */
function circle(points = 64): [number, number][] {
  const { latitude, longitude } = props.center
  const north = props.radiusMeters / 111_320
  const east = props.radiusMeters / (111_320 * Math.cos(latitude * Math.PI / 180))
  return Array.from({ length: points + 1 }, (_, index) => {
    const angle = (index / points) * 2 * Math.PI
    return [longitude + east * Math.cos(angle), latitude + north * Math.sin(angle)]
  })
}

onMounted(() => { draw().catch(() => { failed.value = true }) })

async function draw() {
  const [{ default: maplibregl }] = await Promise.all([import('maplibre-gl'), import('maplibre-gl/dist/maplibre-gl.css')])
  if (!container.value) return
  const color = getComputedStyle(container.value).color
  const ring = circle()
  const bounds = ring.reduce((box, point) => box.extend(point), new maplibregl.LngLatBounds(ring[0], ring[0]))
  const instance = new maplibregl.Map({ container: container.value, style: MAP_STYLE, bounds, fitBoundsOptions: { padding: 24 }, scrollZoom: false, dragRotate: false, touchPitch: false, maxPitch: 0 })
  map = instance
  instance.on('error', () => { if (!instance.loaded()) failed.value = true })
  // A tile can fail while the rest load; the map that loads is drawn, and says nothing failed.
  instance.on('load', () => {
    failed.value = false
    instance.addSource('area', { type: 'geojson', data: { type: 'Feature', properties: {}, geometry: { type: 'Polygon', coordinates: [ring] } } })
    instance.addLayer({ id: 'area-fill', type: 'fill', source: 'area', paint: { 'fill-color': color, 'fill-opacity': 0.15 } })
    instance.addLayer({ id: 'area-line', type: 'line', source: 'area', paint: { 'line-color': color, 'line-width': 2 } })
  })
}

onBeforeUnmount(() => map?.remove())
</script>
