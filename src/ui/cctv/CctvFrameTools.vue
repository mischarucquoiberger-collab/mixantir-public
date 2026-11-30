<script setup>
import { computed, ref } from 'vue';
import { storeToRefs } from 'pinia';
import { t } from '../../i18n/index.js';
import { useCctvStore } from '../stores/cctv.js';
import { useCctvTheaterStore } from '../stores/cctvTheater.js';
import UiButton from '../kit/UiButton.vue';
import UiIcon from '../kit/UiIcon.vue';
import {
  cctvFrameCamera,
  cctvFrameToolsShown,
  cctvSnapshotFileName,
  copyCctvFrame,
  saveCctvFrame,
} from '../cctvSnapshot.js';
import { CCTV_THEATER_ENABLED } from '../cctvTheater.js';

// Small buttons in the camera panel's frame box. The bigger view opens the
// camera theater (CctvTheater.vue) for any camera the panel shows (live
// video, an MJPEG stream, a still or the words of one on its way); the save
// as PNG is for a still on screen and copies the panel's own decoded
// `#cctv-frame` into a canvas. Neither asks the network for anything, adds
// an <img> or moves a node of its own.
const props = defineProps({
  /** The panel took its picture out as broken. */
  broken: { type: Boolean, default: false },
});

const { view, frame, live, feed } = storeToRefs(useCctvStore());
const theater = useCctvTheaterStore();

const toolsShown = computed(() =>
  cctvFrameToolsShown({
    enabled: Boolean(view.value?.enabled),
    frame: frame.value,
    live: live.value,
    broken: props.broken,
    feed: feed.value,
  }),
);
// The bigger view: a camera in the panel, the layer on, not Québec's own
// overlay (feed state idle).
const bigShown = computed(() =>
  Boolean(
    CCTV_THEATER_ENABLED &&
    view.value?.enabled &&
    view.value?.camera &&
    feed.value &&
    feed.value.state !== 'idle',
  ),
);
const camera = computed(() => cctvFrameCamera(frame.value));

/** The panel's picture element, the one already decoded on screen. */
const panelPicture = () => document.getElementById('cctv-frame');

// Closed, the theater gives the focus back to this button.
function openBig() {
  if (bigShown.value) theater.ask({ returnFocus: 'cctv-frame-big-btn' });
}

const saving = ref(false);
async function save() {
  if (saving.value || !toolsShown.value) return;
  const canvas = copyCctvFrame(
    panelPicture(),
    document.createElement('canvas'),
  );
  if (!canvas) return;
  saving.value = true;
  try {
    await saveCctvFrame(
      canvas,
      cctvSnapshotFileName({ ...camera.value, at: frame.value?.loadedAt }),
    );
  } finally {
    saving.value = false;
  }
}
// The save button keeps the focus through a save, so a held Enter would
// click it again at every key repeat, one PNG each time: only the first
// keydown of a press saves.
function refuseHeldEnter(event) {
  if (event.repeat) event.preventDefault();
}
</script>

<template>
  <div v-if="bigShown || toolsShown" class="cctv-frame-tools">
    <UiButton
      v-if="toolsShown"
      id="cctv-frame-save-btn"
      class="cctv-frame-tools__btn"
      :label="t('Download the image as a PNG')"
      :aria-disabled="saving ? 'true' : undefined"
      @keydown.enter="refuseHeldEnter"
      @click="save"
      ><UiIcon name="photo_camera" :size="null"
    /></UiButton>
    <UiButton
      v-if="bigShown"
      id="cctv-frame-big-btn"
      class="cctv-frame-tools__btn cctv-frame-tools__btn--big"
      :label="t('Show a bigger view')"
      aria-haspopup="dialog"
      @click="openBig"
      ><UiIcon name="open_in_full" :size="null"
    /></UiButton>
  </div>
</template>
