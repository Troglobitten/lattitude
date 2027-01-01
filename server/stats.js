// Summaries that can be merged. Every reply lands in a logarithmic bin about 2% wide, so a year
// of history still gives percentiles that are right to within about 1%, without keeping each reply.
const GROWTH = Math.log(1.02);
const binOf = (ms) => Math.round(Math.log(Math.max(ms, 0.001)) / GROWTH);
const binEdge = (bin) => Math.exp((bin - 0.5) * GROWTH);

export class Summary {
  n = 0; // probes sent
  lost = 0;
  min = Infinity;
  max = -Infinity;
  sum = 0;
  jsum = 0; // sum of differences between one reply and the next
  jn = 0;
  hist = new Map();

  addSample(rtt, delta) {
    this.n++;
    if (rtt === null) { this.lost++; return; }
    this.min = Math.min(this.min, rtt);
    this.max = Math.max(this.max, rtt);
    this.sum += rtt;
    const bin = binOf(rtt);
    this.hist.set(bin, (this.hist.get(bin) ?? 0) + 1);
    if (delta !== null) { this.jsum += delta; this.jn++; }
  }

  /** Adds a stored row, either a single sample or a rollup. */
  addRow(row) {
    if (row.hist === undefined) return this.addSample(row.rtt, row.delta);
    this.n += row.n;
    this.lost += row.lost;
    this.jsum += row.jsum;
    this.jn += row.jn;
    if (row.min === null) return;
    this.min = Math.min(this.min, row.min);
    this.max = Math.max(this.max, row.max);
    this.sum += row.sum;
    for (const [bin, count] of JSON.parse(row.hist)) this.hist.set(bin, (this.hist.get(bin) ?? 0) + count);
  }

  merge(other) {
    this.n += other.n;
    this.lost += other.lost;
    this.jsum += other.jsum;
    this.jn += other.jn;
    this.sum += other.sum;
    this.min = Math.min(this.min, other.min);
    this.max = Math.max(this.max, other.max);
    for (const [bin, count] of other.hist) this.hist.set(bin, (this.hist.get(bin) ?? 0) + count);
  }

  get replies() { return this.n - this.lost; }

  quantiles(qs) {
    if (!this.replies) return qs.map(() => null);
    const bins = [...this.hist].sort((a, b) => a[0] - b[0]);
    return qs.map((q) => {
      const rank = Math.max(1, Math.ceil(q * this.replies));
      let seen = 0;
      for (const [bin, count] of bins) {
        seen += count;
        if (seen >= rank) return round(Math.min(this.max, Math.max(this.min, Math.exp(bin * GROWTH))));
      }
      return round(this.max);
    });
  }

  toStats() {
    const [median, p95] = this.quantiles([0.5, 0.95]);
    return {
      n: this.n,
      lost: this.lost,
      loss: this.n ? (this.lost / this.n) * 100 : null,
      median,
      p95,
      min: this.replies ? round(this.min) : null,
      max: this.replies ? round(this.max) : null,
      jitter: this.jn ? round(this.jsum / this.jn) : null,
    };
  }

  /** Equal-width bars for the "spread" chart. The last bar collects the slow tail. */
  toBars(wanted = 24) {
    if (!this.replies) return null;
    const [low, high] = this.quantiles([0.005, 0.98]);
    const width = niceWidth(Math.max((high - low) / wanted, high * 0.01, 0.05));
    const start = Math.floor(low / width) * width;
    const count = Math.max(1, Math.ceil((high - start) / width));
    const bars = new Array(count + 1).fill(0);
    for (const [bin, n] of this.hist) {
      // A bin can straddle two bars: share it out, or narrow ranges would look like a comb.
      const from = binEdge(bin), to = binEdge(bin + 1);
      const first = Math.floor((from - start) / width), last = Math.floor((to - start) / width);
      for (let i = first; i <= last; i++) {
        const overlap = Math.min(to, start + (i + 1) * width) - Math.max(from, start + i * width);
        bars[Math.min(count, Math.max(0, i))] += n * Math.max(0, overlap) / (to - from);
      }
    }
    return { start: round(start), width, share: bars.map((n) => (n / this.replies) * 100) };
  }

  toRow() {
    const has = this.replies > 0;
    return {
      n: this.n, lost: this.lost, min: has ? this.min : null, max: has ? this.max : null,
      sum: this.sum, jsum: this.jsum, jn: this.jn, hist: JSON.stringify([...this.hist]),
    };
  }
}

export const round = (ms) => Math.round(ms * 100) / 100;

function niceWidth(width) {
  const power = 10 ** Math.floor(Math.log10(width));
  const step = [1, 2, 5, 10].find((s) => s * power >= width * 0.999);
  return Number((step * power).toPrecision(3));
}
