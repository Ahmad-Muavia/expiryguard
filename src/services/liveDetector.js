/**
 * Decides, from successive live camera reads, when a date has really been found.
 *
 * A single read can be wrong (motion blur, half the code in view), so a date counts only when
 * two consecutive reads agree on it (same label, same possible values), or when liveReader.js has
 * found it again at its place. Then:
 *  - an expiry / best-before date (or manufacturing + expiry together) → ready at once;
 *  - only another date (e.g. manufacturing, or an unlabelled date) → wait a few more reads for
 *    the expiry date to come into view, then go ahead with what was found.
 *
 * Pure JS (Node-testable). Feed it dateParser results with push(parsed).
 */
const END = new Set(['exp', 'bb']);

function keysOf(parsed) {
  const out = new Map();
  for (const c of parsed?.candidates || []) {
    const key = `${c.label || '-'}|${c.interpretations.map((i) => i.value).join(',')}`;
    out.set(key, c);
  }
  return out;
}

const describe = (c) => `${c.labelText ? `${c.labelText} ` : ''}${c.raw}`;

export function createLiveDetector({ confirmReads = 2, waitReads = 3 } = {}) {
  let prev = new Map();
  let confirmed = new Map(); // key -> candidate
  let readsSinceFirst = 0;

  return {
    reset() {
      prev = new Map();
      confirmed = new Map();
      readsSinceFirst = 0;
    },
    /**
     * @param again  the expiry date was found a second time (see liveReader.js)
     * @returns {{ state: 'searching'|'checking'|'waiting'|'ready', seen: string[], confirmed: string[], message: string }}
     */
    push(parsed, again = false) {
      const cur = keysOf(parsed);
      for (const [k, c] of cur) if (again || confirmReads <= 1 || prev.has(k)) confirmed.set(k, c);
      prev = cur;
      const seen = [...cur.values()].map(describe);
      const conf = [...confirmed.values()];
      if (!conf.length) {
        return cur.size
          ? { state: 'checking', seen, confirmed: [], message: `Reading ${seen.join(', ')}… hold still` }
          : { state: 'searching', seen, confirmed: [], message: 'Looking for a date…' };
      }
      readsSinceFirst++;
      const labels = new Set(conf.map((c) => c.label));
      const hasEnd = [...labels].some((l) => END.has(l));
      const names = conf.map(describe);
      if (hasEnd || readsSinceFirst > waitReads) {
        return { state: 'ready', seen, confirmed: names, message: `Found ${names.join(', ')}` };
      }
      return {
        state: 'waiting',
        seen,
        confirmed: names,
        message: `Found ${names.join(', ')}. Looking for the expiry date too… (${waitReads - readsSinceFirst + 1})`,
      };
    },
  };
}
