/**
 * Reads the pictures of the live camera one after another (pure JS, Node-testable).
 *
 * A picture is read as a whole, straight or turned by one angle (see createAngleCycle). If that
 * shows where the date code is but no certain expiry date, a few enlarged windows around that place
 * are read too (see zoomRead.js): on a pack held in front of a webcam the code is only 10-20 px high.
 *  - No expiry date yet: in the next picture the place is known, so other windows are read at once.
 *  - An expiry date: the next pictures are first read only where it was. This is quick, and finding
 *    the same date again confirms it (see liveDetector.js).
 */
import { downscaleGray, mapResultBoxes, rotateGray } from '../ml/imageTransforms.js';
import { addZoom, combineResults, sureExpiry } from './combineResults.js';
import { createAngleCycle, readAtAngle } from './robustRead.js';
import { readAgain, readZoomed, zoomBoxes } from './zoomRead.js';

const WHOLE_SIDE = 1280; // the whole picture is read at this size, the windows in full size
const ZOOM = { scout: false, maxWindows: 24, maxMs: 1500 }; // per picture: the next one may be sharper
const NEXT = [0, 16, 32]; // ...and is read in other windows, further from the centre of the place
const KEEP = 3; // a date is looked for in so many further pictures (some are blurred by motion)

/** The expiry date and its place, to look for it again (see readAgain in zoomRead.js), or null. */
function expiryOf(parsed) {
  const c = parsed.candidates.find((x) => x.id === (parsed.fields.exp || parsed.fields.bb));
  return c && c.bbox && c.selected !== null ? { value: c.interpretations[c.selected].value, bbox: c.bbox } : null;
}

/** @param read  async ({ gray, w, h }, { mode }) => model result { text, confidence, lines } */
export function createLiveReader(read) {
  const angles = createAngleCycle();
  const readWindow = (f) => read(f, { mode: 'whole' });
  const turn = (frame, angle) => (angle ? rotateGray(frame.gray, frame.w, frame.h, angle) : frame);
  let last = null; // the latest reading with an expiry date: { reading, expiry, angle, misses }
  let known = null; // where the code is, if the previous picture showed no date: { seen, places, angle }
  let tries = 0; // pictures in a row in which the windows showed no expiry date

  const readWhole = async (view) => {
    const f = Math.max(1, Math.max(view.w, view.h) / WHOLE_SIDE);
    const small = f > 1 ? downscaleGray(view.gray, view.w, view.h, f) : view;
    const r = await readAtAngle((x) => read(x, {}), small, 0);
    return { ...mapResultBoxes(r, (x, y) => [x * (view.w / small.w), y * (view.h / small.h)], view.w, view.h), mode: 'model' };
  };

  /**
   * @param frame  { gray, w, h } the camera picture in full size
   * @returns {Promise<{ result, parsed, again }>} result.zoom = what the windows gave; again = the
   *          expiry date was found a second time (if only its place was read, the earlier reading is
   *          returned once more: `result` is the same object)
   */
  return async (frame) => {
    if (last) {
      const again = await readAgain(readWindow, turn(frame, last.angle), last.expiry);
      if (again) return { ...last.reading, again };
      if (again === null || ++last.misses >= KEEP) last = null;
    }

    const angle = known ? known.angle : angles.current();
    const view = turn(frame, angle);
    const seen = known ? known.seen : await readWhole(view);
    const places = known ? known.places : zoomBoxes(seen.lines, view.w, view.h);
    // dates of the previous picture do not count for this one
    let { parsed } = combineResults([known ? { ...seen, text: '', lines: [] } : seen]);
    let zoom = null;
    if (places.length && !sureExpiry(parsed)) {
      zoom = await readZoomed(readWindow, view, known ? [] : seen.lines, { ...ZOOM, places, skip: NEXT[tries++ % NEXT.length] });
      ({ parsed } = addZoom({ ocr: seen, parsed }, zoom));
    }
    const expiry = expiryOf(parsed);
    if (!known) angles.update(parsed.candidates.length > 0);
    known = !known && !expiry && places.length ? { seen, places, angle } : null;

    const upright = (r) => (r && angle ? mapResultBoxes(r, view.toSource, frame.w, frame.h) : r);
    const reading = { result: { ...upright(seen), zoom: upright(zoom) }, parsed };
    const again = !!expiry && expiry.value === last?.expiry.value;
    if (expiry) {
      last = { reading, expiry, angle, misses: 0 };
      tries = 0;
    }
    return { ...reading, again };
  };
}
