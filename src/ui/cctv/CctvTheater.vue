<script setup>
import { storeToRefs } from 'pinia';
import {
  computed,
  nextTick,
  onBeforeUnmount,
  onMounted,
  ref,
  watch,
} from 'vue';
import { formatNumber, t } from '../../i18n/index.js';
import { EXCLUSIVE_SURFACE_CLASSES } from '../../exclusiveSurfaces.js';
import { useCctvStore } from '../stores/cctv.js';
import { useCctvTheaterStore } from '../stores/cctvTheater.js';
import UiBadge from '../kit/UiBadge.vue';
import UiButton from '../kit/UiButton.vue';
import UiDialog from '../kit/UiDialog.vue';
import UiIcon from '../kit/UiIcon.vue';
import {
  CCTV_THEATER_ENABLED,
  THEATER_FADE_MS,
  THEATER_MAX_ZOOM,
  THEATER_MIN_ZOOM,
  clampPan,
  doubleClickZoom,
  fitPicture,
  panBy,
  stepZoom,
  theaterKeyAction,
  theaterKind,
  wheelZoom,
  zoomAt,
} from '../cctvTheater.js';

// THE CAMERA THEATER (SPEC 25.2): the camera panel's own picture, large. A
// modal dialog in the camera wall's language; the panel's frame box itself
// (its caption, <img>, live canvas and tools, ids and all) moves into the
// stage here through CctvPanel.vue's Teleport and back on closing, so the
// same picture is shown: nothing is asked of any operator, the video is
// neither restarted nor blinks, and the badge and note are the panel's own
// words. A digital zoom of 1x to 5x (wheel and pinch at the pointer, drag to
// pan, double click 1x/2.5x), PREV and NEXT as the panel's, the browser's
// full screen. Keys pressed in it stay in it.
const props = defineProps({
  /** The panel took its still out as broken (CctvPanel.vue). */
  broken: { type: Boolean, default: false },
  /** The panel's badge: its text and `{state, tone}`, word for word. */
  badgeText: { type: String, default: '' },
  badge: { type: Object, default: null },
});

const { view, frame, live, feed } = storeToRefs(useCctvStore());
const theater = useCctvTheaterStore();
const { request } = storeToRefs(theater);

// closed -> open -> closing (the fade) -> closed.
const phase = ref('closed');
const present = computed(() => phase.value !== 'closed');
const shown = ref(false);
const dialogRef = ref(null);
const stageEl = ref(null);
const zoom = ref(1);
const panX = ref(0);
const panY = ref(0);
const fullscreen = ref(false);
const reducedMotion = ref(false);

const camera = computed(() => view.value?.camera ?? null);
const cameraId = computed(() => camera.value?.id || '');
const title = computed(() => camera.value?.name || t('Camera view'));
/** City and operator; a city that repeats the name is left out (as the wall). */
const place = computed(() => {
  const name = String(camera.value?.name ?? '')
    .trim()
    .toLowerCase();
  const city = String(camera.value?.city ?? '').trim();
  const lower = city.toLowerCase();
  const repeats = Boolean(
    name && lower && (name.includes(lower) || lower.includes(name)),
  );
  return [repeats ? '' : city, camera.value?.operator]
    .filter(Boolean)
    .join(' · ');
});
const still = computed(
  () => !live.value && Boolean(frame.value?.hasFrame) && !props.broken,
);
const kind = computed(() =>
  theaterKind({
    live: live.value,
    feedType: camera.value?.feedType,
    still: still.value,
  }),
);
// The panel's note line, the same words (#cctv-feed-note).
const note = computed(() =>
  feed.value && feed.value.state !== 'idle' ? feed.value.note || '' : '',
);
/** A camera in the panel that has a frame box: not off, none or Québec. */
const available = computed(() =>
  Boolean(
    CCTV_THEATER_ENABLED &&
    view.value?.enabled &&
    camera.value &&
    feed.value &&
    feed.value.state !== 'idle',
  ),
);
const navDisabled = computed(() => Boolean(view.value?.navDisabled));
const zoomText = computed(() =>
  t('ZOOM {zoom}×', {
    zoom: formatNumber(zoom.value, { maximumFractionDigits: 1 }),
  }),
);
// At a limit a zoom button says so (aria-disabled) and does nothing; it is
// never disabled, so a focused one keeps the focus (and the keys) inside.
const atWidest = computed(() => zoom.value <= THEATER_MIN_ZOOM);
const atTightest = computed(() => zoom.value >= THEATER_MAX_ZOOM);

const doc = () => globalThis.document;
const dialogElement = () => dialogRef.value?.element ?? null;
const fullscreenAvailable = ref(false);
const rtl = () => doc()?.documentElement?.dir === 'rtl';

// ── The zoom and its pan ──
/** The stage's size and the picture's 1x box in it (object-fit: contain). */
function layout() {
  const box = stageEl.value?.getBoundingClientRect?.() ?? {
    width: 0,
    height: 0,
  };
  const stage = { width: box.width || 0, height: box.height || 0 };
  return { stage, picture: fitPicture(stage, pictureAspect()) };
}
function pictureAspect() {
  const canvas = doc()?.getElementById('cctv-video');
  if (live.value && canvas?.width > 1 && canvas?.height > 1)
    return canvas.width / canvas.height;
  const image = doc()?.getElementById('cctv-frame');
  if (image?.naturalWidth > 0 && image?.naturalHeight > 0)
    return image.naturalWidth / image.naturalHeight;
  return 16 / 9;
}
// The picture's own proportions, for a stage that takes them (the phone
// shell's): read again when the canvas is resized or a still has loaded.
const aspect = ref(16 / 9);
function refreshAspect() {
  aspect.value = pictureAspect();
}
let pictureObserver = null;
function watchPicture(on) {
  pictureObserver?.disconnect();
  pictureObserver = null;
  const canvas = doc()?.getElementById('cctv-video');
  if (!on || typeof MutationObserver !== 'function' || !canvas) return;
  pictureObserver = new MutationObserver(refreshAspect);
  pictureObserver.observe(canvas, {
    attributes: true,
    attributeFilter: ['width', 'height'],
  });
}
function apply(next) {
  zoom.value = next.zoom;
  panX.value = next.panX;
  panY.value = next.panY;
}
const current = () => ({
  zoom: zoom.value,
  panX: panX.value,
  panY: panY.value,
});
/** A point of the stage, from its centre, in CSS pixels. */
function stagePoint(event) {
  const box = stageEl.value?.getBoundingClientRect?.();
  if (!box || !event || !Number.isFinite(event.clientX)) return null;
  return {
    x: event.clientX - box.left - box.width / 2,
    y: event.clientY - box.top - box.height / 2,
  };
}
function zoomTo(next, point = null) {
  apply(zoomAt(current(), next, point, layout()));
}
function zoomStep(direction) {
  zoomTo(stepZoom(zoom.value, direction));
}
function resetZoom() {
  apply({ zoom: THEATER_MIN_ZOOM, panX: 0, panY: 0 });
}
const stageStyle = computed(() => ({
  '--cctv-theater-zoom': String(zoom.value),
  '--cctv-theater-x': `${panX.value}px`,
  '--cctv-theater-y': `${panY.value}px`,
  '--cctv-theater-aspect': String(aspect.value),
}));

// A press on a button in the stage (the still's save) is the button's.
const onControl = (event) => Boolean(event.target?.closest?.('button'));
function onWheel(event) {
  if (!shown.value) return;
  zoomTo(wheelZoom(zoom.value, event), stagePoint(event));
}
function onDoubleClick(event) {
  if (!shown.value || onControl(event)) return;
  zoomTo(doubleClickZoom(zoom.value), stagePoint(event));
}
// One pointer pans while zoomed; two pinch (a touch screen).
const pointers = new Map();
let pinch = null;
function onPointerDown(event) {
  if (
    !shown.value ||
    onControl(event) ||
    (event.pointerType === 'mouse' && event.button !== 0)
  )
    return;
  pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  try {
    stageEl.value?.setPointerCapture?.(event.pointerId);
  } catch {
    // A pointer the browser no longer knows moves nothing.
  }
  pinch = pointers.size === 2 ? pinchStart() : null;
}
function pinchStart() {
  const [a, b] = [...pointers.values()];
  return { distance: Math.hypot(a.x - b.x, a.y - b.y) || 1, zoom: zoom.value };
}
function onPointerMove(event) {
  const last = pointers.get(event.pointerId);
  if (!last) return;
  const next = { x: event.clientX, y: event.clientY };
  pointers.set(event.pointerId, next);
  if (pinch && pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    const middle = stagePoint({
      clientX: (a.x + b.x) / 2,
      clientY: (a.y + b.y) / 2,
    });
    zoomTo(
      (pinch.zoom * Math.hypot(a.x - b.x, a.y - b.y)) / pinch.distance,
      middle,
    );
    return;
  }
  if (pointers.size === 1 && zoom.value > THEATER_MIN_ZOOM)
    apply(panBy(current(), next.x - last.x, next.y - last.y, layout()));
}
function onPointerUp(event) {
  pointers.delete(event.pointerId);
  pinch = pointers.size === 2 ? pinchStart() : null;
}

// ── PREV and NEXT: the panel's own buttons, so the same action and rule ──
function step(direction) {
  if (navDisabled.value) return;
  const button = doc()?.getElementById(
    direction < 0 ? 'cctv-prev-btn' : 'cctv-next-btn',
  );
  if (button && !button.disabled) button.click();
}

// ── Full screen: the dialog's sheet (a <dialog> itself may not go full
// screen: the browser refuses it, "Dialog elements are invalid") ──
const sheetEl = ref(null);
const isFullscreen = () =>
  Boolean(sheetEl.value) && doc()?.fullscreenElement === sheetEl.value;
async function toggleFullscreen() {
  const sheet = sheetEl.value;
  if (!sheet || !fullscreenAvailable.value) return;
  try {
    if (isFullscreen()) await doc().exitFullscreen();
    else await sheet.requestFullscreen();
  } catch {
    // Refused (no user gesture, a policy): the theater stays as it is.
  }
}
let leftFullscreenAt = -Infinity;
function onFullscreenChange() {
  const was = fullscreen.value;
  fullscreen.value = isFullscreen();
  if (was && !fullscreen.value) leftFullscreenAt = Date.now();
}
function leaveFullscreen() {
  if (isFullscreen())
    doc()
      .exitFullscreen?.()
      ?.catch?.(() => {});
}

// ── Keys: the theater's own; none goes on to the app (@keydown.stop) ──
// A key whose focus is not in the theater (the browser dropped it on the
// page, or the dialog is not shown yet) is still the theater's, from the ask
// until the fade has ended: it never reaches the globe, the bar, Jarvis or
// the panel (an Escape there would fold it). In the fade it only stops. An
// Escape a moment after the close (the rest of a quick burst) is no new one
// either: it does not fold the panel the focus went back to.
const ESCAPE_GRACE_MS = 300;
let graceTimer = null;
function endGrace() {
  clearTimeout(graceTimer);
  graceTimer = null;
  doc()?.removeEventListener?.('keydown', onDocumentKeydown, true);
}
function onDocumentKeydown(event) {
  if (phase.value === 'closed') {
    if (event.key === 'Escape' && !event.target?.closest?.('dialog[open]'))
      event.stopPropagation();
    return;
  }
  const dialog = dialogElement();
  if (dialog?.contains(event.target)) return;
  event.stopPropagation();
  if (phase.value === 'open') onKeydown(event);
}
function onKeydown(event) {
  if (event.key === 'Tab') return trapTab(event);
  const action = theaterKeyAction(event, {
    rtl: rtl(),
    fullscreen: fullscreenAvailable.value,
  });
  if (!action) return;
  event.preventDefault();
  if (action === 'close') return dismiss();
  if (action === 'prev') return step(-1);
  if (action === 'next') return step(1);
  if (action === 'zoomIn') return zoomStep(1);
  if (action === 'zoomOut') return zoomStep(-1);
  if (action === 'reset') return resetZoom();
  if (action === 'fullscreen') return toggleFullscreen();
}
/** Tab and Shift+Tab go round the theater's own controls. */
function trapTab(event) {
  const dialog = dialogElement();
  if (!dialog) return;
  const order = [...dialog.querySelectorAll('button')].filter(
    (node) => !node.disabled && node.getClientRects().length > 0,
  );
  if (!order.length) return;
  const first = order[0];
  const last = order[order.length - 1];
  const focused = doc().activeElement;
  if (!dialog.contains(focused) || focused === dialog) {
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
  } else if (event.shiftKey && focused === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && focused === last) {
    event.preventDefault();
    first.focus();
  }
}
/** Escape, a press on the backdrop: out of full screen first, then closed. */
function dismiss() {
  if (fullscreen.value || isFullscreen()) return leaveFullscreen();
  // The Escape that left full screen is not a second one.
  if (Date.now() - leftFullscreenAt < 300) return;
  close();
}

// ── Opening and closing ──
let opener = null;
let returnFocusId = '';
let closeTimer = null;
let observer = null;

function screenIsOwned() {
  const classes = doc()?.body?.classList;
  return [...EXCLUSIVE_SURFACE_CLASSES, 'stories-mode'].some((name) =>
    classes?.contains?.(name),
  );
}

// Each opening has its number: a later one (asked again in the fade before
// the first was shown) takes over the rest of the steps.
let openings = 0;

async function open({ returnFocus = '' } = {}) {
  if (!available.value || screenIsOwned()) return false;
  if (phase.value === 'open') return true;
  if (phase.value === 'closing') {
    // Asked again during the fade: it stays (and, not shown yet, opens).
    clearTimeout(closeTimer);
    closeTimer = null;
    phase.value = 'open';
    if (shown.value) return true;
  } else {
    const focused = doc()?.activeElement;
    opener = focused && focused !== doc().body ? focused : null;
    returnFocusId = returnFocus;
    try {
      reducedMotion.value =
        globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ===
        true;
    } catch {
      reducedMotion.value = false;
    }
    resetZoom();
    phase.value = 'open';
    // The keys are the theater's from now on, before anything is shown (in
    // the moment after a close its listener is still there).
    if (graceTimer) {
      clearTimeout(graceTimer);
      graceTimer = null;
    } else doc()?.addEventListener?.('keydown', onDocumentKeydown, true);
  }
  const opening = ++openings;
  await nextTick();
  if (opening !== openings || phase.value !== 'open') return false;
  if (!stageEl.value) {
    finish();
    return false;
  }
  fullscreenAvailable.value =
    typeof sheetEl.value?.requestFullscreen === 'function' &&
    doc()?.fullscreenEnabled !== false;
  theater.setStage(stageEl.value);
  theater.setOpen(true);
  watchScreen(true);
  doc()?.addEventListener?.('fullscreenchange', onFullscreenChange);
  globalThis.addEventListener?.('resize', onResize);
  // The frame box is in the stage after this tick; then the dialog shows.
  await nextTick();
  if (opening !== openings || phase.value !== 'open') return false;
  shown.value = true;
  refreshAspect();
  watchPicture(true);
  return true;
}

// The focus starts on CLOSE, as the camera wall's does: the sheet itself is
// no control and would wear the app's focus ring all round.
function onOpened() {
  doc()?.getElementById('cctv-theater-close')?.focus?.({ preventScroll: true });
}
// A press on the picture keeps the focus where it is (a pan or a zoom is no
// reason to drop it on the page); a button in the stage takes it as usual.
function keepFocus(event) {
  if (!onControl(event)) event.preventDefault();
}

function close({ now = false } = {}) {
  if (phase.value !== 'open') return;
  leaveFullscreen();
  phase.value = 'closing';
  clearTimeout(closeTimer);
  closeTimer = null;
  if (now || reducedMotion.value) return finish();
  closeTimer = setTimeout(finish, THEATER_FADE_MS);
}

function finish() {
  clearTimeout(closeTimer);
  closeTimer = null;
  if (phase.value === 'closed') return;
  watchScreen(false);
  watchPicture(false);
  clearTimeout(graceTimer);
  graceTimer = setTimeout(endGrace, ESCAPE_GRACE_MS);
  doc()?.removeEventListener?.('fullscreenchange', onFullscreenChange);
  globalThis.removeEventListener?.('resize', onResize);
  pointers.clear();
  pinch = null;
  fullscreen.value = false;
  // The frame box goes back into the panel, then the dialog closes.
  theater.setStage(null);
  theater.setOpen(false);
  shown.value = false;
  phase.value = 'closed';
  resetZoom();
  const target =
    (returnFocusId && doc()?.getElementById(returnFocusId)) ||
    (opener?.isConnected ? opener : null) ||
    doc()?.getElementById('cctv-frame-big-btn');
  opener = null;
  returnFocusId = '';
  nextTick(() => target?.focus?.({ preventScroll: true }));
}

/** Another surface taking the screen (cockpit, clean view, Stories…) closes it. */
function watchScreen(on) {
  observer?.disconnect();
  observer = null;
  if (!on || typeof MutationObserver !== 'function' || !doc()?.body) return;
  observer = new MutationObserver(() => {
    if (screenIsOwned()) close({ now: true });
  });
  observer.observe(doc().body, {
    attributes: true,
    attributeFilter: ['class'],
  });
}

function onResize() {
  refreshAspect();
  apply(clampPan(current(), layout()));
}

// Asked to open (the panel's button, a double click, a wall tile). A wall
// tile names its camera: the theater opens once the panel shows that one
// (the pick reaches the panel a moment later), within a few seconds or not.
const WAIT_FOR_CAMERA_MS = 4000;
let waiting = null;
watch(request, (next) => {
  if (!next) return;
  waiting = null;
  if (next.cameraId && (cameraId.value !== next.cameraId || !available.value)) {
    waiting = { ...next, until: Date.now() + WAIT_FOR_CAMERA_MS };
    return;
  }
  open({ returnFocus: next.returnFocus });
});
watch([cameraId, available], () => {
  if (!waiting) return;
  if (Date.now() > waiting.until) {
    waiting = null;
    return;
  }
  if (!available.value || cameraId.value !== waiting.cameraId) return;
  const { returnFocus } = waiting;
  waiting = null;
  open({ returnFocus });
});
// Cameras off, no camera, a Québec camera: nothing to show, it closes.
watch(available, (ok) => {
  if (!ok) close();
});
// Another camera (NEXT, PREV, auto hop, a reload) or another kind of picture
// (the video going off the air, a still for live video): back to 1x.
watch([cameraId, kind], () => {
  if (!present.value) return;
  resetZoom();
  nextTick(refreshAspect);
});

// ── The read-out for probes ──
const readout = {
  state: () => ({
    open: phase.value === 'open',
    cameraId: present.value ? cameraId.value : '',
    kind: present.value ? kind.value : 'none',
    zoom: zoom.value,
    panX: Math.round(panX.value * 10) / 10,
    panY: Math.round(panY.value * 10) / 10,
    fullscreen: fullscreen.value,
  }),
};
onMounted(() => {
  if (typeof window !== 'undefined') window.__mixantirTheater = readout;
});
onBeforeUnmount(() => {
  if (phase.value !== 'closed') finish();
  endGrace();
  if (typeof window !== 'undefined' && window.__mixantirTheater === readout)
    delete window.__mixantirTheater;
});

const hints = computed(() =>
  fullscreenAvailable.value
    ? t(
        'Esc closes · ← → other camera · wheel or + − zoom · drag to pan · F full screen',
      )
    : t('Esc closes · ← → other camera · wheel or + − zoom · drag to pan'),
);

defineExpose({ open, close, state: readout.state });
</script>

<template>
  <Teleport v-if="present" to="body">
    <UiDialog
      ref="dialogRef"
      id="cctv-theater"
      class="cctv-theater"
      data-panel-surface
      :data-phase="phase"
      :data-kind="kind"
      :data-fullscreen="fullscreen ? '' : undefined"
      aria-labelledby="cctv-theater-title"
      aria-describedby="cctv-theater-hints"
      :open="shown"
      backdrop-dismiss
      @keydown.stop="onKeydown"
      @wheel.prevent
      @dismiss="dismiss"
      @browser-close="close({ now: true })"
      @opened="onOpened"
    >
      <div ref="sheetEl" class="cctv-theater__sheet">
        <header class="cctv-theater__head" data-panel-header>
          <div class="cctv-theater__titles">
            <h2
              id="cctv-theater-title"
              class="panel-surface-title cctv-theater__title"
              translate="no"
              >{{ title }}</h2
            >
            <p v-if="place" class="cctv-theater__place" translate="no">{{
              place
            }}</p>
          </div>
          <div class="cctv-theater__status">
            <UiBadge
              id="cctv-theater-badge"
              class="cctv-theater__badge"
              :data-frame-state="badge?.state"
              :data-feed-tone="badge?.tone || undefined"
              >{{ badgeText }}</UiBadge
            >
            <span
              v-if="note"
              id="cctv-theater-note"
              class="cctv-feed-note cctv-theater__note"
              :data-feed-state="feed?.state"
              >{{ note }}</span
            >
          </div>
        </header>
        <div
          ref="stageEl"
          class="cctv-theater__stage"
          data-panel-body
          :data-zoomed="zoom > 1 ? '' : undefined"
          :style="stageStyle"
          @load.capture="refreshAspect"
          @wheel.prevent="onWheel"
          @dblclick="onDoubleClick"
          @pointerdown="onPointerDown"
          @mousedown="keepFocus"
          @pointermove="onPointerMove"
          @pointerup="onPointerUp"
          @pointercancel="onPointerUp"
        ></div>
        <div class="cctv-theater__controls" role="toolbar" :aria-label="title">
          <div class="cctv-theater__group">
            <UiButton
              id="cctv-theater-prev"
              variant="action"
              class="cctv-theater__btn"
              :disabled="navDisabled"
              @click="step(-1)"
              ><UiIcon
                class="cctv-theater__flip"
                name="chevron_left"
                :size="null"
              /><span>{{ t('PREV') }}</span></UiButton
            >
            <UiButton
              id="cctv-theater-next"
              variant="action"
              class="cctv-theater__btn"
              :disabled="navDisabled"
              @click="step(1)"
              ><span>{{ t('NEXT') }}</span
              ><UiIcon
                class="cctv-theater__flip"
                name="chevron_right"
                :size="null"
            /></UiButton>
          </div>
          <div class="cctv-theater__group">
            <UiButton
              id="cctv-theater-zoom-out"
              variant="action"
              class="cctv-theater__btn cctv-theater__btn--icon"
              :label="t('Zoom out')"
              :aria-disabled="atWidest ? 'true' : undefined"
              @click="zoomStep(-1)"
              ><UiIcon name="zoom_out" :size="null"
            /></UiButton>
            <span class="cctv-theater__zoom" aria-live="polite">{{
              zoomText
            }}</span>
            <UiButton
              id="cctv-theater-zoom-in"
              variant="action"
              class="cctv-theater__btn cctv-theater__btn--icon"
              :label="t('Zoom in')"
              :aria-disabled="atTightest ? 'true' : undefined"
              @click="zoomStep(1)"
              ><UiIcon name="zoom_in" :size="null"
            /></UiButton>
            <UiButton
              id="cctv-theater-zoom-reset"
              variant="action"
              class="cctv-theater__btn"
              :label="t('Reset zoom')"
              :aria-disabled="atWidest ? 'true' : undefined"
              @click="resetZoom"
              ><UiIcon name="restart_alt" :size="null" /><span>{{
                t('RESET')
              }}</span></UiButton
            >
          </div>
          <div class="cctv-theater__group">
            <UiButton
              v-if="fullscreenAvailable"
              id="cctv-theater-fullscreen"
              variant="action"
              class="cctv-theater__btn"
              :pressed="fullscreen"
              @click="toggleFullscreen"
              ><UiIcon
                :name="fullscreen ? 'fullscreen_exit' : 'fullscreen'"
                :size="null"
              /><span>{{
                fullscreen ? t('EXIT FULL SCREEN') : t('FULL SCREEN')
              }}</span></UiButton
            >
            <UiButton
              id="cctv-theater-close"
              variant="action"
              class="cctv-theater__btn"
              @click="close()"
              ><UiIcon name="close" :size="null" /><span>{{
                t('CLOSE')
              }}</span></UiButton
            >
          </div>
        </div>
        <p id="cctv-theater-hints" class="cctv-theater__hints">{{ hints }}</p>
      </div>
    </UiDialog>
  </Teleport>
</template>
