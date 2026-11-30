<script setup>
import { storeToRefs } from 'pinia';
import { computed, nextTick, ref, watch } from 'vue';
import { formatNumber, t, tn } from '../../../i18n/index.js';
import { useCameraWallStore } from '../../stores/cameraWall.js';
import { useCctvTheaterStore } from '../../stores/cctvTheater.js';
import UiBadge from '../../kit/UiBadge.vue';
import UiButton from '../../kit/UiButton.vue';
import UiCloseButton from '../../kit/UiCloseButton.vue';
import UiDialog from '../../kit/UiDialog.vue';
import UiIcon from '../../kit/UiIcon.vue';

// The LIVE camera wall, as CameraWallControls publishes it: a modal sheet of
// a dozen live pictures from a dozen operators, daylight first. Each tile is
// a fixed 16:9 box, so nothing moves when a picture arrives; its picture is
// a canvas painted from the wall session's own canvas, only when a new one
// arrives, and it fades in once (camera-wall.css). A click on a tile closes
// the sheet and dives to that camera. Keys pressed in the sheet stay in it,
// so the app's shortcuts (H, C, V, 1-6) do not act behind it; the dialog
// takes the focus itself (tabindex -1), so a click on an empty part of the
// sheet keeps the focus, and the next key, inside it. Escape is the
// dialog's cancel and still closes it. The views may not import the camera
// panel's wording (src/ui/cctvFrames.js), so the states are worded here with
// the same catalog phrases. Each tile carries the bigger view's button: it
// picks the camera as a click on the tile does (the sheet closes, the camera
// is the panel's) and opens the camera theater on it (SPEC 25.2).
const { view, controls, patrolControls } = storeToRefs(useCameraWallStore());
const theater = useCctvTheaterStore();

function enlarge(cameraId) {
  const id = String(cameraId ?? '');
  if (!id || !controls.value) return;
  controls.value.pick(id);
  // The theater opens once the panel shows this camera; the focus then goes
  // back to the LIVE pill, as when the wall closes.
  theater.ask({ cameraId: id, returnFocus: 'camera-wall-open' });
}

// The sheet's slots before the tiles are known: as many as the wall shows.
const PLACEHOLDERS = Array.from({ length: 12 }, (_, slot) => slot);
// A healthy still is a snapshot, never LIVE: neutral, not the green live tone.
const TONES = Object.freeze({
  live: 'snapshot',
  slow: 'warn',
  stale: 'warn',
  loading: 'warn',
  offline: 'bad',
  failed: 'bad',
});

const phase = computed(() => view.value?.phase ?? 'loading');

// LIVE ONLY (SPEC 22.5): a wall of playing video. Each tile shows its own
// media element (a <video> or an MJPEG <img>), mounted into the box as it
// is; never a still. Any other mode is the still wall of 2026-11-29.
const live = computed(() => view.value?.mode === 'live');
const LIVE_PLACEHOLDERS = Array.from({ length: 8 }, (_, slot) => slot);
const placeholders = computed(() =>
  live.value ? LIVE_PLACEHOLDERS : PLACEHOLDERS,
);
// Only a playing video wears the live tone.
const LIVE_TONES = Object.freeze({
  playing: 'live',
  connecting: 'warn',
  stalled: 'warn',
  recovering: 'warn',
});
const liveColumns = computed(() => {
  const n = Number(view.value?.columns);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 4;
});
const liveRows = computed(() => {
  const n = Number(view.value?.rows);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : 2;
});

/** A live tile's badge, in the camera panel's catalog phrases. */
function liveBadgeText(tile) {
  if (tile.state === 'playing') return t('LIVE VIDEO');
  if (tile.state === 'stalled' || tile.state === 'recovering')
    return t('RECONNECTING');
  return t('CONNECTING');
}

/**
 * The delay chip in a live tile's lower right corner (SPEC 22.8): only while
 * the tile plays and its delay is known; empty otherwise.
 */
function liveBehindText(tile) {
  if (tile.state !== 'playing' || tile.behindMs === null) return '';
  const ms = Number(tile.behindMs);
  if (!Number.isFinite(ms) || ms < 0) return '';
  return t('{seconds} s behind', { seconds: Math.round(ms / 1000) });
}

/** A live tile's place in the grid: by its slot, so no box moves. */
function liveCell(tile) {
  const slot = Math.max(0, Math.floor(Number(tile.slot) || 0));
  const columns = liveColumns.value;
  return {
    gridColumn: String((slot % columns) + 1),
    gridRow: String(Math.floor(slot / columns) + 1),
  };
}

/** How long ago, in the words the camera panel uses. */
function ago(ms) {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return t('{n} s ago', { n: s });
  if (s < 3600) return t('{n} min ago', { n: Math.floor(s / 60) });
  if (s < 86400) return t('{n} h ago', { n: Math.floor(s / 3600) });
  return t('{n} d ago', { n: Math.floor(s / 86400) });
}

/** When the picture itself was taken (the server's picture age), or null. */
function pictureAtOf(tile) {
  const at = tile.pictureAt;
  return typeof at === 'number' && Number.isFinite(at) && at > 0 ? at : null;
}

/**
 * The badge over a tile's picture. A healthy still says SNAPSHOT and how old
 * the picture itself is, as the camera panel does, or SNAPSHOT alone when
 * the server cannot say: the time since the app fetched it is not the
 * picture's age. A last frame is aged by the picture when that is known.
 */
function badgeText(tile, now) {
  switch (tile.state) {
    case 'live': {
      const at = pictureAtOf(tile);
      return at === null
        ? t('SNAPSHOT')
        : `${t('SNAPSHOT')} · ${ago(now - at)}`;
    }
    case 'slow':
      return t('SLOW');
    case 'stale': {
      const at = pictureAtOf(tile) ?? Number(tile.frameAt);
      return t('LAST FRAME · {age}', {
        age: Number.isFinite(at) && at > 0 ? ago(now - at) : '—',
      });
    }
    case 'offline':
      return t('CAMERA · OFFLINE');
    case 'failed':
      return t('FRAME · UNAVAILABLE');
    default:
      return t('ACQUIRING FRAME');
  }
}

/** The words in a box that has no picture yet: what it waits for, or why. */
function waitText(tile) {
  switch (tile.state) {
    case 'slow':
      return `${t('ACQUIRING FRAME')} · ${t('SLOW')}`;
    case 'offline':
      return t('CAMERA · OFFLINE');
    case 'failed':
      return t('FRAME · UNAVAILABLE');
    default:
      return t('ACQUIRING FRAME');
  }
}

/** Trimmed and in lower case, for the repeat test. */
const plain = (text) =>
  String(text ?? '')
    .trim()
    .toLowerCase();

/**
 * The place line under the name: the city and the operator. Some lists give
 * the camera's location as both its name and its city (Ontario 511 does for
 * every camera), and the line then repeated the name and cut the operator
 * off. A city that repeats the name (equal, or one inside the other, trimmed
 * and in any case) is left out, so the line keeps the operator readable;
 * the records hold no region text to show instead.
 */
function placeOf(tile) {
  const name = plain(tile.name);
  const city = plain(tile.city);
  const repeats = Boolean(
    name && city && (name.includes(city) || city.includes(name)),
  );
  return [repeats ? '' : tile.city, tile.operator].filter(Boolean).join(' · ');
}

/**
 * Whether a tile's tag says Day: the sun above the horizon at the camera
 * (`sunUp`), so the tag matches the picture also in low sun. The tile's
 * `daylight` (the sun at least 8 degrees up) is the order's and the tour's
 * flag, kept apart; a tile that does not say `sunUp` reads it, since
 * daylight means the sun is up.
 */
const sunUpOf = (tile) =>
  typeof tile.sunUp === 'boolean' ? tile.sunUp : tile.daylight === true;

const rows = computed(() => {
  if (phase.value !== 'ready') return [];
  const now = Date.now();
  if (live.value)
    return (view.value?.tiles ?? []).map((tile, index) => ({
      tile,
      key: tile.id || tile.slot || index,
      tone: LIVE_TONES[tile.state] ?? 'warn',
      badge: liveBadgeText(tile),
      wait: liveBadgeText(tile),
      behind: liveBehindText(tile),
      place: placeOf(tile),
      sunUp: sunUpOf(tile),
      cell: liveCell(tile),
    }));
  return (view.value?.tiles ?? []).map((tile, index) => ({
    tile,
    key: tile.slot ?? index,
    tone: TONES[tile.state] ?? 'warn',
    badge: badgeText(tile, now),
    wait: waitText(tile),
    place: placeOf(tile),
    sunUp: sunUpOf(tile),
  }));
});

// The existing panel sentence, with the count's digits grouped.
const countText = computed(() => {
  const count = Number(view.value?.count);
  if (phase.value !== 'ready' || !Number.isFinite(count) || count <= 0)
    return '';
  return tn(
    count,
    '{count} camera loaded · click a camera to activate',
    '{count} cameras loaded · click a camera to activate',
    { count: formatNumber(count) },
  );
});

// The canvases a picture was painted on, so a canvas is cleared only when
// it holds one.
const painted = new WeakSet();

/** Copies a tile's picture onto its own canvas; without one, clears it. */
function paint(canvas, tile) {
  const frame = tile?.frame;
  try {
    if (!frame) {
      if (painted.has(canvas))
        canvas.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height);
      painted.delete(canvas);
      return;
    }
    const width = Number(frame.width) || 480;
    const height = Number(frame.height) || 270;
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
    canvas.getContext('2d')?.drawImage(frame, 0, 0, width, height);
    painted.add(canvas);
  } catch {
    // The tile keeps its dark box and its state: never a broken picture.
  }
}

// Paints when the tile's picture is new (another canvas, or a new stamp on
// the same one), not on every change of another tile.
const vPaint = {
  mounted(canvas, { value }) {
    if (value?.frame) paint(canvas, value);
  },
  updated(canvas, { value, oldValue }) {
    if (value?.frame !== oldValue?.frame || value?.stamp !== oldValue?.stamp)
      paint(canvas, value);
  },
};

/**
 * Mounts a live tile's media element into its box, and replaces it when the
 * session hands over another (an MJPEG renewal, a replacement camera).
 */
function mountMedia(box, element) {
  const shown = box.firstElementChild;
  if (shown === element) return;
  if (!element) {
    shown?.remove();
    return;
  }
  if (shown) shown.replaceWith(element);
  else box.appendChild(element);
}
const vMedia = {
  mounted(box, { value }) {
    mountMedia(box, value ?? null);
  },
  updated(box, { value }) {
    mountMedia(box, value ?? null);
  },
  beforeUnmount(box) {
    box.firstElementChild?.remove();
  },
};

const titleText = computed(() =>
  live.value ? t('LIVE CAMERAS') : t('WORLD CAMERAS'),
);
const subtitleText = computed(() =>
  live.value ? t('Real video, playing now') : t('Around the world, daylight first'),
);
const noticeText = computed(() => {
  if (phase.value === 'empty') return t('NO LIVE CAMERA ON AIR');
  if (phase.value === 'unavailable') return t('CAMERA LIST UNAVAILABLE');
  if (phase.value === 'ready') return live.value && !rows.value.length ? t('NO LIVE CAMERA ON AIR') : '';
  return t('LOADING');
});
/** The live wall's second line while its list loads (SPEC 22.8). */
const checkingText = computed(() =>
  live.value && phase.value === 'loading' && view.value?.checking === true
    ? t('CHECKING WHICH CAMERAS ARE ON AIR')
    : '',
);

/**
 * FOLLOW THE SUN: the sheet gives the globe back, then the patrol starts. It
 * is offered only once the sheet shows its tiles: not while the list loads
 * (the click would close the sheet and nothing would be seen for the
 * seconds the list needs), nor once the wall could not start (CAMERA LIST
 * UNAVAILABLE: the patrol would find no camera either and the click would
 * only close the sheet), nor on a wall of fewer than two tiles (the
 * built-in sample cameras after a failed list: the patrol needs two stops
 * and the click would only close the sheet). Nor under reduced motion,
 * which the patrol refuses (src/ui/cameraPatrol.js): read each time the
 * sheet opens.
 */
const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';
const reducedMotion = ref(false);
watch(
  () => Boolean(view.value?.open),
  (open) => {
    if (!open) return;
    try {
      reducedMotion.value =
        globalThis.matchMedia?.(REDUCED_MOTION)?.matches === true;
    } catch {
      reducedMotion.value = false;
    }
  },
  { immediate: true },
);

function follow() {
  const patrol = patrolControls.value;
  controls.value?.close();
  patrol?.start();
}

// Focus goes back to the pill when the sheet closes, unless the person has
// moved it somewhere else meanwhile.
watch(
  () => Boolean(view.value?.open),
  (open, wasOpen) => {
    if (open || !wasOpen) return;
    nextTick(() => {
      const active = document.activeElement;
      if (!active || active === document.body)
        document.getElementById('camera-wall-open')?.focus();
    });
  },
);
</script>

<template>
<Teleport v-if="view?.open" to="body">
  <UiDialog id="camera-wall" class="camera-wall" data-panel-surface :data-phase="phase" :data-mode="live ? 'live' : 'world'" :data-columns="live ? liveColumns : undefined" :data-rows="live ? liveRows : undefined" aria-labelledby="camera-wall-title" aria-describedby="camera-wall-subtitle" tabindex="-1" :open="true" backdrop-dismiss @keydown.stop @dismiss="controls?.close()" @browser-close="controls?.close()">
    <header class="camera-wall__header" data-panel-header>
      <span class="camera-wall__dot" aria-hidden="true"></span>
      <div class="camera-wall__titles">
        <h2 id="camera-wall-title" class="panel-surface-title camera-wall__title">{{ titleText }}</h2>
        <p id="camera-wall-subtitle" class="camera-wall__subtitle">{{ subtitleText }}</p>
        <p v-if="countText" class="camera-wall__count">{{ countText }}</p>
      </div>
      <UiButton v-if="patrolControls && phase === 'ready' && !reducedMotion && rows.length >= 2" id="camera-wall-follow" class="camera-wall__follow" variant="action" @click="follow">
        <UiIcon name="sunny" :size="null" />
        <span class="camera-wall__follow-word">{{ t('FOLLOW THE SUN') }}</span>
      </UiButton>
      <UiCloseButton class="camera-wall__close" glyph="icon" :label="t('Close')" autofocus @click="controls?.close()" />
    </header>
    <div class="camera-wall__body" data-panel-body>
      <div class="camera-wall__grid" :aria-busy="phase === 'loading' ? 'true' : undefined">
        <template v-if="phase === 'ready' && live">
          <div v-for="row in rows" :key="row.key" class="camera-wall-cell" :style="row.cell">
          <UiButton class="camera-wall-tile camera-wall-tile--live" :data-camera-id="row.tile.id" :data-state="row.tile.state" :data-tone="row.tone" :data-feed="row.tile.feedType" :data-has-media="row.tile.element && row.tile.state === 'playing' ? '' : undefined" :data-daylight="row.tile.daylight ? '' : undefined" @click="controls?.pick(row.tile.id)">
            <span v-media="row.tile.element" class="camera-wall-tile__media-box" aria-hidden="true"></span>
            <UiBadge class="camera-wall-tile__state">{{ row.badge }}</UiBadge>
            <span class="camera-wall-tile__sky" :data-sky="row.sunUp ? 'day' : 'night'">
              <UiIcon :name="row.sunUp ? 'light_mode' : 'dark_mode'" :size="null" />
              <span class="camera-wall-tile__sky-word">{{ row.sunUp ? t('Day') : t('Night') }}</span>
            </span>
            <span v-if="row.behind" class="camera-wall-tile__behind">{{ row.behind }}</span>
            <span class="camera-wall-tile__caption">
              <span class="camera-wall-tile__name" translate="no">{{ row.tile.name }}</span>
              <span class="camera-wall-tile__place" translate="no">{{ row.place }}</span>
            </span>
          </UiButton>
          <UiButton class="camera-wall-tile__enlarge" :data-enlarge-id="row.tile.id" :label="t('Show a bigger view of {name}', { name: row.tile.name })" aria-haspopup="dialog" @click="enlarge(row.tile.id)"><UiIcon name="open_in_full" :size="null" /></UiButton>
          </div>
        </template>
        <template v-else-if="phase === 'ready'">
          <div v-for="row in rows" :key="row.key" class="camera-wall-cell">
          <UiButton class="camera-wall-tile" :data-camera-id="row.tile.id" :data-state="row.tile.state" :data-tone="row.tone" :data-has-frame="row.tile.frame ? '' : undefined" :data-daylight="row.tile.daylight ? '' : undefined" @click="controls?.pick(row.tile.id)">
            <canvas v-paint="row.tile" class="camera-wall-tile__picture" :data-slot="row.tile.slot" width="480" height="270" aria-hidden="true"></canvas>
            <UiBadge v-if="row.tile.frame" class="camera-wall-tile__state">{{ row.badge }}</UiBadge>
            <span v-else class="camera-wall-tile__wait">{{ row.wait }}</span>
            <span class="camera-wall-tile__sky" :data-sky="row.sunUp ? 'day' : 'night'">
              <UiIcon :name="row.sunUp ? 'light_mode' : 'dark_mode'" :size="null" />
              <span class="camera-wall-tile__sky-word">{{ row.sunUp ? t('Day') : t('Night') }}</span>
            </span>
            <span class="camera-wall-tile__caption">
              <span class="camera-wall-tile__name" translate="no">{{ row.tile.name }}</span>
              <span class="camera-wall-tile__place" translate="no">{{ row.place }}</span>
            </span>
          </UiButton>
          <UiButton class="camera-wall-tile__enlarge" :data-enlarge-id="row.tile.id" :label="t('Show a bigger view of {name}', { name: row.tile.name })" aria-haspopup="dialog" @click="enlarge(row.tile.id)"><UiIcon name="open_in_full" :size="null" /></UiButton>
          </div>
        </template>
        <template v-else>
          <span v-for="slot in placeholders" :key="slot" class="camera-wall-tile camera-wall-tile--placeholder" aria-hidden="true"></span>
        </template>
      </div>
      <p v-if="noticeText" class="camera-wall__notice" role="status">{{ noticeText }}<span v-if="checkingText" class="camera-wall__notice-line">{{ checkingText }}</span></p>
    </div>
  </UiDialog>
</Teleport>
</template>
