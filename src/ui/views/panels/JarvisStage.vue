<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { storeToRefs } from 'pinia';
import { JARVIS_LEVELS } from '../../../jarvis/timeline.js';
import { useJarvisStore } from '../../stores/jarvis.js';

// Jarvis's stage during the entrance (SPEC 24.2): the veil that darkens the
// app and the greeting's words under the orb. The entrance writes both into
// the store; the orb itself is drawn by its own frame above the veil. The
// words are the owner's caption (his mountCaption, mounted on the empty
// caption element by src/jarvis/start.js): typeset his way, each word
// resolving as it is spoken.
const store = useJarvisStore();
const { phase, veil, veilMs, caption } = storeToRefs(store);
const fade = computed(() => ({ transitionDuration: `${veilMs.value}ms` }));

/**
 * The veil is darker behind the orb (VEIL_CORE) than at its edges
 * (JARVIS_LEVELS.veil), so the app's globe does not show through his dark
 * sphere; jarvis.css draws the gradient around the orb's stage centre. The
 * element itself fades between 0 and 1 over the timeline's times.
 */
const VEIL_CORE = 0.92;
const veilStyle = computed(() => ({
  ...fade.value,
  '--jarvis-veil-core': String(VEIL_CORE),
  '--jarvis-veil-edge': String(JARVIS_LEVELS.veil),
  opacity: veil.value ? '1' : '0',
}));

/** Between the words and what they must clear, in CSS px. */
const CAPTION_GAP_PX = 8;
// The orb's footprint on the stage, as src/jarvis/orbFrame.js stageOrb()
// places it (STAGE_SLOT_FRACTION and FOOTPRINT_MARGIN_PX there; the stage's
// test holds the two equal): centred across, in the middle of the top 84%,
// its outer ring 8 px inside that region. Not imported, so the application
// package keeps to the modules it owns.
const STAGE_SLOT_FRACTION = 0.84;
const FOOTPRINT_MARGIN_PX = 8;
function footprintBottom(width, height) {
  const slot = Math.max(1, height) * STAGE_SLOT_FRACTION;
  const radius = Math.max(8, Math.min(slot / 2, Math.max(1, width) / 2) - FOOTPRINT_MARGIN_PX);
  return slot / 2 + radius;
}
const captionEl = ref(null);
const captionTop = ref(null);

/** A box that is drawn (it has a size and is not hidden), or null. */
function drawnBox(element) {
  if (!element?.getBoundingClientRect) return null;
  const box = element.getBoundingClientRect();
  if (!(box.width > 0) || !(box.height > 0)) return null;
  if (globalThis.getComputedStyle?.(element)?.visibility === 'hidden') return null;
  return box;
}

/**
 * Where the words go: in the band under the orb's footprint (its outer
 * ring), and where the old bar sits in that band (Jarvis's last resort, a
 * window too short for both), under the bar instead; never past the
 * window's foot.
 */
function placeCaption() {
  const win = globalThis.window;
  const doc = globalThis.document;
  const element = captionEl.value;
  if (!win || !doc || !element) return;
  const height = element.getBoundingClientRect().height || 0;
  let top = footprintBottom(win.innerWidth, win.innerHeight) + CAPTION_GAP_PX;
  const bars = store.barGone
    ? []
    : [doc.querySelector('#command-dock > #gev-voice-control'), doc.getElementById('gev-omnibar')].map(drawnBox).filter(Boolean);
  for (const bar of bars)
    if (top < bar.bottom + CAPTION_GAP_PX && top + height + CAPTION_GAP_PX > bar.top)
      top = bar.bottom + CAPTION_GAP_PX;
  top = Math.max(0, Math.min(top, win.innerHeight - height - CAPTION_GAP_PX));
  captionTop.value = Math.ceil(top);
}
const captionStyle = computed(() => ({
  ...fade.value,
  ...(captionTop.value === null ? {} : { top: `${captionTop.value}px` }),
}));

watch([phase, caption], () => nextTick(placeCaption));
// His caption lays the words out as they arrive: placed again once it has.
watch(caption, () => setTimeout(placeCaption, 0));
const onResize = () => placeCaption();
onMounted(() => {
  globalThis.addEventListener?.('resize', onResize);
  nextTick(placeCaption);
});
onBeforeUnmount(() => globalThis.removeEventListener?.('resize', onResize));
</script>

<template>
  <Teleport to="body">
    <div v-if="store.on" id="jarvis-stage" :data-phase="phase" :data-veil="veil ? 'on' : 'off'">
      <div class="jarvis-veil" :style="veilStyle" aria-hidden="true"></div>
      <p ref="captionEl" class="jarvis-caption" lang="en" translate="no" dir="auto" :style="captionStyle" aria-live="polite"></p>
    </div>
  </Teleport>
</template>
