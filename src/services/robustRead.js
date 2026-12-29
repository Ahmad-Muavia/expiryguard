/**
 * Reading tilted or small date codes with the trained model (pure JS, Node-testable).
 *
 * - Small pictures (web thumbnails, distant codes) are enlarged before reading.
 * - Photo / capture: read straight first; if no expiry date was found, the picture is turned
 *   by +-10, +-20, +-30 degrees and read again, stopping at the first angle that finds one.
 *   The best reading is kept (labelled dates count most).
 * - A photo lying sideways or upside down (codes on lids, labels photographed the wrong way round)
 *   is recognised by findUpright() and turned first. Not used live: too slow.
 * - Live camera: each frame tries one angle (cost: nothing extra per frame); an angle that
 *   finds dates is kept for the following frames, so the confirmation reads agree.
 *
 * Boxes are always returned in the coordinates of the picture that was passed in.
 */
import { resizeGray, rotateGray, mapResultBoxes } from '../ml/imageTransforms.js';
import { parseOcrLines } from './dateParser.js';
import { score } from './combineResults.js';
import { zoomBoxes } from './zoomRead.js';

export const RETRY_ANGLES = [-10, 10, -20, 20, -30, 30];
// Live, every third frame is straight: most products are held straight, but a frame may be blurred.
export const LIVE_ANGLES = [0, -10, 10, 0, -20, 20, 0, -30, 30];
const SMALL_SIDE = 1000; // pictures smaller than this are enlarged
const TARGET_SIDE = 1280;

/** Enlarge a small picture. Returns { gray, w, h, f } (f = factor applied). */
export function enlargeIfSmall(frame) {
  const side = Math.max(frame.w, frame.h);
  if (side >= SMALL_SIDE) return { ...frame, f: 1 };
  const f = Math.min(2.5, TARGET_SIDE / side);
  return { ...resizeGray(frame.gray, frame.w, frame.h, f), f };
}

/** Read the frame turned by `angle` degrees; boxes mapped back to the original frame. */
export async function readAtAngle(read, frame, angle) {
  const big = enlargeIfSmall(frame);
  const toOrig = (x, y) => [x / big.f, y / big.f];
  if (!angle) {
    const r = await read({ gray: big.gray, w: big.w, h: big.h });
    return { ...(big.f === 1 ? r : mapResultBoxes(r, toOrig, frame.w, frame.h)), angle: 0 };
  }
  const rot = rotateGray(big.gray, big.w, big.h, angle);
  const r = await read({ gray: rot.gray, w: rot.w, h: rot.h });
  const back = (x, y) => {
    const [sx, sy] = rot.toSource(x, y);
    return toOrig(sx, sy);
  };
  return { ...mapResultBoxes(r, back, frame.w, frame.h), angle };
}

const CLEAR = 80; // confidence: in the wrong position the model reads only nonsense, and doubts it

/** Does something clearly read look like a date, or like a label printed beside one? */
export function isUpright(reading, { w, h }) {
  return zoomBoxes(reading.lines.filter((l) => l.confidence >= CLEAR), w, h).length > 0;
}

/**
 * Which way up is the text of a photo that is not readable as it is? It is read turned by quarter
 * turns until it is.
 * @param straight  the straight reading
 * @returns {Promise<{ angle, frame, reading } | null>} the turned photo, and what was read in it
 */
export async function findUpright(read, frame, straight, onAngle) {
  // letters read with some confidence stand upright or on their head
  for (const angle of straight.confidence >= 75 ? [180, 90, -90] : [90, -90, 180]) {
    onAngle?.(angle);
    const turned = rotateGray(frame.gray, frame.w, frame.h, angle);
    const reading = await readAtAngle(read, turned, 0);
    if (isUpright(reading, turned)) return { angle, frame: turned, reading };
  }
  return null;
}

const hasExpiry = (r) => {
  const p = parseOcrLines(r.lines, { overallConfidence: r.confidence });
  return !!(p.fields.exp || p.fields.bb);
};

/**
 * Read a photo, retrying at an angle when needed.
 * @param read      async ({gray, w, h}) => model result { text, confidence, lines }
 * @param frame     { gray, w, h }
 * @param maxMs     start no further retry after this time (a photo without any date tries every angle)
 * @param first     a straight reading made before (it is not repeated)
 * @param onAngle   called with the angle before each retry (for progress messages)
 */
export async function readRobust(read, frame, { angles = RETRY_ANGLES, onAngle, maxMs = Infinity, first = null } = {}) {
  const started = Date.now();
  let best = first || (await readAtAngle(read, frame, 0));
  if (hasExpiry(best)) return best;
  let bestScore = score(best);
  for (const a of angles) {
    if (Date.now() - started > maxMs) break;
    onAngle?.(a);
    const r = await readAtAngle(read, frame, a);
    const s = score(r);
    if (s > bestScore) {
      best = r;
      bestScore = s;
    }
    if (hasExpiry(r)) break;
  }
  return best;
}

/**
 * Live camera: one angle per frame. Returns { next(foundDates) -> angle } state.
 * After a frame with dates, the same angle is kept; after a miss, the next angle is tried.
 */
export function createAngleCycle(angles = LIVE_ANGLES) {
  let i = 0;
  let misses = 0;
  let worked = false;
  return {
    current: () => angles[i],
    update(foundDates) {
      if (foundDates) {
        misses = 0;
        worked = true;
        return angles[i];
      }
      // an angle that found dates survives one miss (motion blur); others move on at once
      if (++misses >= (worked ? 2 : 1)) {
        i = (i + 1) % angles.length;
        misses = 0;
        worked = false;
      }
      return angles[i];
    },
  };
}
