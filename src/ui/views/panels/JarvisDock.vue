<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { storeToRefs } from 'pinia';
import { t } from '../../../i18n/index.js';
import { EXCLUSIVE_SURFACE_CLASSES } from '../../../exclusiveSurfaces.js';
import UiButton from '../../kit/UiButton.vue';
import { dockTargetOf, useJarvisStore } from '../../stores/jarvis.js';
import { JARVIS_EVENTS } from '../../stores/omnibar.js';

// Jarvis's place in the bottom dock (SPEC 27.3 and 27.4): a round button at
// the dock's centre with the orb drawn over it by the orb's own frame, and,
// in the page's body, the owner's talk (src/jarvis/talk/mount.js mounts his
// conversation on #jarvis-talk), his scrim and the two quiet text buttons
// under his line. The dock tells the store where its button rests and
// where the talk's orb goes; while the talk is open the button stands at
// the talk's orb, so the thing one presses and holds is always the orb.
const store = useJarvisStore();
const { phase, expanded } = storeToRefs(store);
const wrap = ref(null);
const button = ref(null);
const talkRoot = ref(null);

/** The orb follows a dock that moved on its own (the timeline rising) this long. */
const FOLLOW_MS = 200;
/** While shown, the dock looks for a place that moved this often. */
const LOOK_MS = 400;
/** Between the talk's orb and the exchange under it, in CSS px. */
const TALK_ORB_GAP_PX = 8;
/** The dock's own orb (CSS --jarvis-dock-size). */
const DOCK_SIZE_PX = 80;

// The dock exists only in the desktop dock layout: not on the phone, nor
// under a surface that owns the screen. Nor in the last resort (store.talk
// 'failed', src/jarvis/start.js): the old bar is back whole and its field
// lies under the dock's centre, so the button is not rendered at all, as on
// the phone; his voice still answers without a face.
const NO_DOCK_CLASSES = ['mobile-shell', ...EXCLUSIVE_SURFACE_CLASSES];
function dockExists() {
  const doc = globalThis.document;
  const classes = doc?.body?.classList;
  if (!classes || NO_DOCK_CLASSES.some((name) => classes.contains(name))) return false;
  return Boolean(doc.querySelector('#command-dock > #gev-voice-control') && wrap.value);
}

/**
 * The talk's orb: his size (page.css --talk-orb: clamp(132px, 19vmin,
 * 184px); at 480 px of height or less clamp(72px, 24vh, 104px); at 300 px
 * or less 56 px), centred across, its foot TALK_ORB_GAP_PX over the talk's
 * top. His sheet's queries are (max-height: 480px) and (max-height: 300px),
 * which hold at exactly those heights, so the comparisons include them.
 */
function talkOrbOf(win, rootTop) {
  const width = Number(win?.innerWidth) || 1280;
  const height = Number(win?.innerHeight) || 800;
  const vmin = Math.min(width, height) / 100;
  const size =
    height <= 300 ? 56 : height <= 480 ? Math.min(104, Math.max(72, 0.24 * height)) : Math.min(184, Math.max(132, 19 * vmin));
  const y = Math.max(size / 2 + 8, rootTop - TALK_ORB_GAP_PX - size / 2);
  return { x: width / 2, y: Math.round(y), size: Math.round(size) };
}

/**
 * The scrim's reach (jarvis.css --jarvis-scrim-ry): its dark heart under the
 * exchange, the rows, the line and the hint, its fall-off ending above the
 * talk's orb, so the orb stands on a dimmed ground too. Under the talk's
 * orb a soft round darkening (--jarvis-orb-x, -y, -r) of ORB_SHADE times
 * its size, so his halo reads on the bright globe as on his black page.
 */
const SCRIM_REACH = 1.2;
const ORB_SHADE = 1.5;
function scrimOf(win, place) {
  const height = Number(win?.innerHeight);
  if (!place || !Number.isFinite(height)) return {};
  const orbTop = place.y - place.size / 2;
  return {
    '--jarvis-scrim-ry': `${Math.round(Math.max(0, height - orbTop) * SCRIM_REACH)}px`,
    '--jarvis-orb-x': `${Math.round(place.x)}px`,
    '--jarvis-orb-y': `${Math.round(place.y)}px`,
    '--jarvis-orb-r': `${Math.round((place.size * ORB_SHADE) / 2)}px`,
  };
}

const moveStyle = ref({});
const scrimStyle = ref({});
function measure(ms = 0) {
  const present = dockExists();
  store.setBarPresent(present);
  const dock = present ? dockTargetOf(wrap.value) : null;
  store.setDockRect(dock, ms);
  const root = talkRoot.value;
  const top = root?.getBoundingClientRect?.().top;
  const place = present && Number.isFinite(top) && top > 0 ? talkOrbOf(globalThis.window, top) : null;
  store.setTalkRect(place);
  scrimStyle.value = scrimOf(globalThis.window, place);
  // Open, the button stands where the talk's orb is.
  if (expanded.value && dock && place) {
    const scale = place.size / DOCK_SIZE_PX;
    moveStyle.value = { transform: `translate(${Math.round(place.x - dock.x)}px, ${Math.round(place.y - dock.y)}px) scale(${scale.toFixed(4)})` };
  } else moveStyle.value = {};
}

// The body says where the talk is: jarvis.css hides the voice control's
// empty box (only the home of its panels) while the talk takes its place, and dims the app under his scrim while it is open.
function markBody() {
  const body = globalThis.document?.body;
  if (!body) return;
  if (store.on && store.barGone) body.setAttribute('data-jarvis-talk', expanded.value ? 'open' : 'closed');
  else body.removeAttribute('data-jarvis-talk');
}

// On the way down the dock's disc and ring stay away until the orb has
// arrived, then fade in as at the landing (jarvis.css data-folding). Set on
// the element before the body's data-jarvis-talk changes (the next watcher),
// so the style that starts the fold already carries the delay.
const TALK_MOVE_MS = 320;
const DISC_FADE_MS = 250;
let folded = 0;
watch(expanded, (open, was) => {
  clearTimeout(folded);
  folded = 0;
  const el = wrap.value;
  if (!el) return;
  if (open || !was) return el.removeAttribute('data-folding');
  el.setAttribute('data-folding', 'true');
  folded = setTimeout(() => el.removeAttribute('data-folding'), TALK_MOVE_MS + DISC_FADE_MS);
});

watch([phase, expanded, () => store.talk], () => {
  markBody();
  nextTick(() => measure(0));
});

// Nothing of the talk takes a press while the orb moves (jarvis.css): the
// talk and the row of text buttons lie on the rising orb's path, and the orb
// is what one presses. Open, they settle TALK_MOVE_MS later; closing, at
// once not.
const settled = ref(false);
let settling = 0;
watch(expanded, (open) => {
  clearTimeout(settling);
  settling = 0;
  if (!open) settled.value = false;
  else settling = setTimeout(() => (settled.value = Boolean(expanded.value)), TALK_MOVE_MS);
});

// The two text buttons under his line (SPEC 27.6.2): the talk's mount acts on them.
const voiceOn = computed(() => store.voice !== 'off');
function act(action) {
  globalThis.dispatchEvent?.(new CustomEvent(JARVIS_EVENTS.talkAction, { detail: { action } }));
}

let observer = null;
let looking = 0;
const onResize = () => measure();
onMounted(() => {
  markBody();
  measure();
  globalThis.addEventListener?.('resize', onResize);
  const body = globalThis.document?.body;
  if (body && globalThis.MutationObserver) {
    observer = new MutationObserver(() => measure());
    observer.observe(body, { attributes: true, attributeFilter: ['class'] });
  }
  looking = setInterval(() => {
    if (store.dockVisible) measure(FOLLOW_MS);
  }, LOOK_MS);
  looking?.unref?.();
});
onBeforeUnmount(() => {
  globalThis.removeEventListener?.('resize', onResize);
  observer?.disconnect();
  clearInterval(looking);
  clearTimeout(settling);
  clearTimeout(folded);
  store.setBarPresent(false);
  store.setDockRect(null);
  store.setTalkRect(null);
  globalThis.document?.body?.removeAttribute('data-jarvis-talk');
});

const shown = computed(() => store.dockVisible);
const talking = computed(() => store.on && store.barGone);
</script>

<template>
  <div v-if="store.on && store.talk !== 'failed'" ref="wrap" class="jarvis-dock" :data-shown="shown ? 'true' : 'false'" :data-expanded="expanded ? 'true' : 'false'">
    <UiButton ref="button" id="jarvis-dock-button" class="jarvis-dock-button" :label="t('Ask Jarvis')" :title="t('Ask Jarvis')" :tabindex="shown ? undefined : -1" :aria-hidden="shown ? undefined : 'true'" :data-mood="store.mood" :style="moveStyle">
      <span class="jarvis-dock-ring" aria-hidden="true"></span>
    </UiButton>
  </div>
  <Teleport to="body">
    <template v-if="talking">
      <div id="jarvis-scrim" class="jarvis-scrim" :data-open="expanded ? 'true' : 'false'" :style="scrimStyle" aria-hidden="true"></div>
      <section id="jarvis-talk" ref="talkRoot" :data-docked="phase === 'docked' ? 'true' : 'false'" :data-settled="settled ? 'true' : 'false'"></section>
      <div class="jarvis-talk-actions jarvis-ui" data-keep-talk :data-open="expanded ? 'true' : 'false'" :data-settled="settled ? 'true' : 'false'" :inert="!expanded">
        <UiButton class="text-button" data-talk-action="history" @click="act('history')">{{ t('History') }}</UiButton>
        <UiButton class="text-button" data-talk-action="voice" :pressed="voiceOn" @click="act('voice')">{{ voiceOn ? t('Voice on') : t('Voice off') }}</UiButton>
      </div>
    </template>
  </Teleport>
</template>

<style src="../../styles/jarvis.css"></style>
