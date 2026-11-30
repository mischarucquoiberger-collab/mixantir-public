<script setup>
import { storeToRefs } from 'pinia';
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { formatNumber, t, tn } from '../../../i18n/index.js';
import UiButton from '../../kit/UiButton.vue';
import UiIcon from '../../kit/UiIcon.vue';
import RailPanel from '../../rail/RailPanel.vue';
import CctvCalValue from '../../cctv/CctvCalValue.vue';
import CctvPicker from '../../cctv/CctvPicker.vue';
import { useCctvStore } from '../../stores/cctv.js';
import UiBadge from '../../kit/UiBadge.vue';
import CctvFrameTools from '../../cctv/CctvFrameTools.vue';
import CctvTheater from '../../cctv/CctvTheater.vue';
import { useProviderSettingsStore } from '../../stores/providerSettings.js';
import { useCctvTheaterStore } from '../../stores/cctvTheater.js';

// The CCTV panel, rendered from what CctvControls presents and publishes;
// until it renders, the panel shows its initial markup. The controls draw
// the live video into its canvas.
const { view, frame, live, sourceBadge, feed, summary } = storeToRefs(useCctvStore());
// The frame's request state, as data attributes that read "true" or are
// empty; none until the controls first publish.
const flag = (on) => (on ? 'true' : '');
const frameData = computed(() =>
  frame.value
    ? {
        'data-camera-id': frame.value.cameraId,
        'data-current-src': frame.value.currentSrc,
        'data-loading': flag(frame.value.loading),
        'data-error': flag(frame.value.error),
      }
    : {},
);
// A picture that fails in the page itself is taken out, never left as a
// broken image; the next settled picture (a new `loadedAt`, even for the
// same URL) brings it back.
const brokenSrc = ref('');
watch(
  () => frame.value?.loadedAt,
  () => {
    brokenSrc.value = '';
  },
);
const shown = computed(() => Boolean(frame.value?.hasFrame) && brokenSrc.value !== frame.value.src);
const broken = computed(() => Boolean(frame.value?.hasFrame) && !shown.value);
// The badge agrees with the box: a picture taken out reads like one that got
// no answer (FRAME · UNAVAILABLE, the error state, no tone) until the next
// settled picture. The server state comes back with it.
const badge = computed(() => (broken.value ? { state: 'error', tone: '' } : sourceBadge.value));
const badgeText = computed(() => (broken.value ? t('FRAME · UNAVAILABLE') : sourceBadge.value?.label ?? t('SOURCE · UNKNOWN')));
// The camera theater (CctvTheater.vue): while it is open the frame box
// itself, ids and all, is shown in its stage (the Teleport below) and comes
// back here on closing. A double click on the picture opens it; a single
// click does nothing, as before.
const theater = useCctvTheaterStore();
const { open: theaterOpen, stage: theaterStage } = storeToRefs(theater);
function openTheater(event) {
  if (theaterOpen.value || event?.target?.closest?.('button')) return;
  theater.ask({ returnFocus: 'cctv-frame-big-btn' });
}
// Bound as v-on="{ error: … }": the catalog check reads `error="…"` as
// a status text to translate.
function onFrameError(event) {
  brokenSrc.value = event.target.getAttribute('src') || '';
}
// Several KEY NOT SET notes fold into one summary row (`view.notesFold`, from
// presentCctvPanel). Every note stays in the list, which the stylesheet hides
// while folded; whether it is open lives here only, never in storage.
const notesOpen = ref(false);
const notesFolded = computed(() => Boolean(view.value?.notesFold?.on) && !notesOpen.value);
function foldText(count) {
  return tn(count, 'KEY NOT SET · {count} SOURCE', 'KEY NOT SET · {count} SOURCES', { count: formatNumber(count) });
}
// The shortcut beside the summary opens Provider Settings at its CAMERA
// SOURCES section, when the setup and that section are there.
const providerSettings = useProviderSettingsStore();
const { view: settingsView, controls: settingsControls } = storeToRefs(providerSettings);
const sourcesShortcut = computed(() => Boolean(settingsControls.value && settingsView.value?.cameras?.available));
function openCameraSources() {
  const controls = settingsControls.value;
  if (!controls) return;
  const sectionOpen = Boolean(settingsView.value?.cameras?.open);
  controls.open();
  if (!sectionOpen) controls.toggleCameras();
  revealCameraSources();
}
// Provider Settings opens at its top (the map and voice keys) with focus on its
// first field, far above the camera section. Once the dialog shows the section
// (a few frames at most), scroll the dialog's list to it and focus its toggle.
// One chain at a time: a new click starts over, and the panel leaving ends it.
const REVEAL_FRAMES = 10;
let revealFrame = 0;
function cancelReveal() {
  if (revealFrame && typeof globalThis.cancelAnimationFrame === 'function') globalThis.cancelAnimationFrame(revealFrame);
  revealFrame = 0;
}
onBeforeUnmount(cancelReveal);
function revealCameraSources(frame = 0) {
  const raf = globalThis.requestAnimationFrame;
  if (typeof raf !== 'function') return;
  if (frame === 0) cancelReveal();
  revealFrame = raf(() => {
    revealFrame = 0;
    const setup = document.getElementById('key-setup');
    const section = setup?.querySelector('[data-key-setup-cameras]');
    if (!setup?.classList.contains('visible') || !section?.getClientRects().length) {
      if (frame < REVEAL_FRAMES) revealCameraSources(frame + 1);
      return;
    }
    let scroller = section.parentElement;
    while (scroller && !(scroller.scrollHeight > scroller.clientHeight && /auto|scroll/.test(getComputedStyle(scroller).overflowY))) scroller = scroller === setup ? null : scroller.parentElement;
    if (scroller) scroller.scrollTop += section.getBoundingClientRect().top - scroller.getBoundingClientRect().top;
    section.querySelector('[data-key-setup-cameras-toggle]')?.focus?.({ preventScroll: true });
  });
}
</script>

<template>
<RailPanel id="cctv-panel" start-collapsed :title="t('CCTV')" sideways scroll rail-scroller :data-cctv-theater="theaterOpen ? '' : undefined">
    <div class="cyber-panel-body ui-scroll" data-rail-scroller>
    <Teleport :to="theaterStage" :disabled="!theaterStage">
    <div id="cctv-frame-wrap" :class="['cctv-frame-wrap', { loading: frame?.wrapLoading, 'has-frame': shown }]" :data-feed-state="broken ? 'unavailable' : feed?.state" @dblclick="openTheater">
      <span class="cctv-frame-caption" aria-hidden="true">{{ broken ? t('FRAME · UNAVAILABLE') : feed?.placeholder || t('ACQUIRING FRAME') }}</span>
      <img id="cctv-frame" alt="CCTV feed frame" :class="{ active: shown }" :src="(shown && frame.src) || undefined" :hidden="live" v-bind="frameData" v-on="{ error: onFrameError }" />
      <canvas id="cctv-video" class="cctv-frame" :hidden="!live"></canvas>
      <CctvFrameTools :broken="broken" />
    </div>
    </Teleport>
    <CctvTheater :broken="broken" :badge="badge" :badge-text="badgeText" />
    <UiBadge id="cctv-source-badge" role="status" aria-live="polite" :data-frame-state="badge?.state" :data-feed-tone="badge?.tone || undefined">{{ badgeText }}</UiBadge>
    <div id="cctv-feed-note" class="cctv-feed-note" :data-feed-state="feed?.state" :hidden="!feed || feed.state === 'idle'">{{ feed?.note }}</div>
    <div id="cctv-meta">{{ view?.meta ?? t('Enable CCTV to load camera intersections') }}</div>
    <div v-if="view?.notes?.length && view.notesFold?.on" id="cctv-pack-notes-fold" class="cctv-pack-notes-fold">
      <UiButton id="cctv-pack-notes-toggle" class="cctv-pack-notes-fold__toggle" :aria-expanded="notesOpen ? 'true' : 'false'" aria-controls="cctv-pack-notes" @click="notesOpen = !notesOpen"><UiIcon name="chevron_right" :size="null" /><span class="cctv-pack-notes-fold__label">{{ foldText(view.notesFold.count) }}</span></UiButton>
      <UiButton v-if="sourcesShortcut" id="cctv-pack-notes-sources" class="cctv-pack-notes-fold__sources" @click="openCameraSources">{{ t('CAMERA SOURCES') }}</UiButton>
    </div>
    <ul v-if="view?.notes?.length" id="cctv-pack-notes" class="cctv-pack-notes" :data-folded="notesFolded ? 'true' : undefined">
      <li v-for="note in view.notes" :key="note.pack" class="cctv-pack-note" :data-note-kind="note.kind">
        <span class="cctv-pack-note__title" translate="no">{{ note.title }}</span>
        <span class="cctv-pack-note__text">{{ note.text }}</span>
        <span v-if="note.hint" class="cctv-pack-note__hint">{{ note.hint }}</span>
      </li>
    </ul>
    <div class="cctv-controls">
      <UiButton class="scene-btn" :pressed="Boolean(view?.enabled)" pressed-class="active" id="cctv-enable-btn">{{ view?.enabled ? t('CCTV ON') : t('CCTV OFF') }}</UiButton>
      <UiButton id="cctv-nearest-btn" type="button" class="gev-action-button scene-btn" :disabled="view?.navDisabled">{{ t('NEAREST') }}</UiButton>
    </div>
    <!-- LIVE ONLY is the mode of the whole list (SPEC 22.9): a row of its own,
         the button as wide as the row. -->
    <div class="cctv-controls cctv-live-only-row">
      <UiButton class="scene-btn" :pressed="Boolean(view?.liveOnly?.active ?? true)" pressed-class="active" id="cctv-live-only-btn" :title="view?.liveOnly?.title ?? t('Show only cameras whose live video is on air now')" :disabled="view?.toggleDisabled">{{ view?.liveOnly?.text ?? t('LIVE ONLY ON') }}</UiButton>
    </div>
    <div class="cctv-controls">
      <UiButton id="cctv-prev-btn" type="button" class="gev-action-button scene-btn" :disabled="view?.navDisabled">{{ t('PREV') }}</UiButton>
      <CctvPicker class="gev-field" id="cctv-camera-select" :aria-label="t('CCTV camera')" />
      <UiButton id="cctv-next-btn" type="button" class="gev-action-button scene-btn" :disabled="view?.navDisabled">{{ t('NEXT') }}</UiButton>
    </div>
    <div class="cctv-controls">
      <UiButton id="cctv-focus-btn" type="button" class="gev-action-button scene-btn" :disabled="view?.focusDisabled">{{ t('FOCUS') }}</UiButton>
      <UiButton class="scene-btn" :pressed="Boolean(view?.coverage.active)" pressed-class="active" id="cctv-coverage-btn" :disabled="view?.toggleDisabled">{{ view?.coverage.text ?? t('COVERAGE OFF') }}</UiButton>
      <UiButton class="scene-btn" :pressed="Boolean(view?.autoHop.active)" pressed-class="active" id="cctv-auto-hop-btn" :disabled="view?.toggleDisabled">{{ view?.autoHop.text ?? t('AUTO HOP OFF') }}</UiButton>
    </div>
    <div class="cctv-controls">
      <UiButton class="scene-btn" :pressed="Boolean(view?.projection.active)" pressed-class="active" id="cctv-projection-btn" :disabled="view?.toggleDisabled">{{ view?.projection.text ?? t('PROJECTION ON') }}</UiButton>
      <UiBadge id="cctv-quality-chip" class="gev-status-badge--box" :data-cal-badge="view?.quality.calBadge">{{ view?.quality.label ?? t('CAL · {badge}', { badge: '--' }) }}</UiBadge>
    </div>
    <div class="cctv-calibration-block">
      <div class="cctv-calibration-header">
        <div class="cctv-summary-label">{{ t('CALIBRATION') }}</div>
        <UiButton class="scene-btn" :pressed="Boolean(view?.calibration.adjust.active)" pressed-class="active" id="cctv-adjust-btn" :title="t('Drag the camera in the world: rings rotate, arrows move, handles set range/FOV')" :disabled="view?.calibration.disabled">{{ view?.calibration.adjust.text ?? t('ADJUST') }}</UiButton>
      </div>
      <div id="cctv-cal-readout" class="cctv-cal-readout" :aria-label="t('Camera pose — click a value to type')">
        <CctvCalValue field="heading" label="HDG" :title="t('Heading (compass °) — click to type')" />
        <CctvCalValue field="pitch" label="PITCH" :title="t('Pitch (° up/down) — click to type')" />
        <CctvCalValue field="fov" label="FOV" :title="t('Horizontal FOV (°) — click to type')" />
        <CctvCalValue field="range" label="RANGE" :title="t('Range / monitor-plane distance (m) — click to type')" />
        <CctvCalValue field="height" label="HGT" :title="t('Mount height above ground (m) — click to type')" />
        <CctvCalValue field="north" label="ΔN" :title="t('North offset from catalog position (m) — click to type')" />
        <CctvCalValue field="east" label="ΔE" :title="t('East offset from catalog position (m) — click to type')" />
      </div>
      <div class="cctv-controls cctv-calibration-actions">
        <UiButton id="cctv-calib-save-btn" type="button" class="gev-action-button scene-btn" :disabled="view?.calibration.disabled">{{ t('SAVE CAL') }}</UiButton>
        <UiButton id="cctv-calib-reset-btn" type="button" class="gev-action-button scene-btn" :disabled="view?.calibration.disabled">{{ t('RESET CAL') }}</UiButton>
      </div>
    </div>
    <div class="cctv-summary-label">{{ t('SCENE SUMMARY') }}</div>
    <div id="cctv-summary">{{ summary ?? t('Enable CCTV to start camera-linked intelligence summaries.') }}</div>
    </div>
</RailPanel>
</template>
