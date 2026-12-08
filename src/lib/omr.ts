import "server-only";
/**
 * Deterministic OMR reading (no AI): a grid of printed bubbles (one column per digit, rows 1…9,0 or 0…9).
 *  1. Columns are found from the dark-pixel profile across the grid region (each printed bubble ring makes a bump).
 *  2. Rows are found the same way down the first column.
 *  3. A bubble is "filled" when the dark share in its centre is far above the empty bubbles of the same grid
 *     (an empty bubble only holds its thin printed digit).
 * An empty grid gives null — the printed digits are never read as a roll number. Two marks in one column are reported.
 */
export type OmrResult = {
  status: "EMPTY" | "OK" | "PARTIAL" | "MULTIPLE" | "NO_GRID";
  value: string | null;            // digits in column order; "?" where a column has no mark / two marks
  columns: number; rows: number; filled: number;
  cells?: { col: number; row: number; fill: number }[];
};
export type Region = { x: number; y: number; w: number; h: number }; // fractions of the page

async function gray(png: Buffer) {
  const { createCanvas, loadImage } = await import("@napi-rs/canvas");
  const img = await loadImage(png);
  const c = createCanvas(img.width, img.height); const ctx = c.getContext("2d"); ctx.drawImage(img, 0, 0);
  const d = ctx.getImageData(0, 0, img.width, img.height).data;
  const g = new Uint8Array(img.width * img.height);
  for (let i = 0; i < g.length; i++) g[i] = 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
  return { g, W: img.width, H: img.height };
}

/** Centres of the bumps in a 1-D profile (runs above a share of the maximum), merging runs closer than `gap`. */
function peaks(profile: number[], share: number, gap: number) {
  const k = Math.max(1, Math.round(gap / 3));
  const sm = profile.map((_, i) => { let s = 0, n = 0; for (let j = i - k; j <= i + k; j++) if (j >= 0 && j < profile.length) { s += profile[j]; n++; } return s / n; });
  const thr = Math.max(...sm) * share;
  const runs: [number, number][] = [];
  let st = -1;
  sm.forEach((v, i) => { if (v > thr && st < 0) st = i; if ((v <= thr || i === sm.length - 1) && st >= 0) { runs.push([st, i]); st = -1; } });
  const merged: [number, number][] = [];
  for (const r of runs) { const last = merged[merged.length - 1]; if (last && r[0] - last[1] < gap) last[1] = r[1]; else merged.push([...r]); }
  return merged.map(([a, b]) => (a + b) / 2);
}

/** A grid whose bubble centres are known from a template (fractions of the page): first centre and spacing. */
export type OmrGrid = { x0: number; dx: number; cols: number; y0: number; dy: number; rows: number };

export async function readOmrGrid(png: Buffer, region: Region, opts: { rows?: number; order?: "1-9,0" | "0-9"; grid?: OmrGrid } = {}): Promise<OmrResult> {
  const rowsWanted = opts.rows ?? 10;
  const { g, W, H } = await gray(png);
  if (opts.grid) return judge(g, W, H, Array.from({ length: opts.grid.cols }, (_, i) => (opts.grid!.x0 + i * opts.grid!.dx) * W), Array.from({ length: opts.grid.rows }, (_, i) => (opts.grid!.y0 + i * opts.grid!.dy) * H), opts.order);
  const x0 = Math.round(region.x * W), y0 = Math.round(region.y * H), w = Math.round(region.w * W), h = Math.round(region.h * H);
  const dark = (x: number, y: number) => (g[y * W + x] < 140 ? 1 : 0);
  const colProf = Array.from({ length: w }, (_, i) => { let s = 0; for (let y = y0; y < y0 + h; y++) s += dark(x0 + i, y); return s; });
  const unit = Math.max(6, Math.round(W * 0.006));
  const cols = peaks(colProf, 0.45, unit).map((c) => x0 + c);
  if (cols.length < 2) return { status: "NO_GRID", value: null, columns: 0, rows: 0, filled: 0 };
  const cx = Math.round(cols[0]);
  const rowProf = Array.from({ length: h }, (_, i) => { let s = 0; for (let x = cx - unit; x <= cx + unit; x++) s += dark(x, y0 + i); return s; });
  let rowsAt = peaks(rowProf, 0.35, unit).map((r) => y0 + r);
  if (rowsAt.length > rowsWanted) {
    // Keep the most evenly spaced run of `rowsWanted` rows (boxes above the grid are left out).
    let best = 0, bestSpread = Infinity;
    for (let s = 0; s + rowsWanted <= rowsAt.length; s++) {
      const gaps = rowsAt.slice(s + 1, s + rowsWanted).map((v, i) => v - rowsAt[s + i]);
      const m = gaps.reduce((a, b) => a + b, 0) / gaps.length, spread = Math.max(...gaps) - Math.min(...gaps);
      if (spread / m < bestSpread) { bestSpread = spread / m; best = s; }
    }
    rowsAt = rowsAt.slice(best, best + rowsWanted);
  }
  if (rowsAt.length < rowsWanted) return { status: "NO_GRID", value: null, columns: cols.length, rows: rowsAt.length, filled: 0 };
  return judge(g, W, H, cols, rowsAt, opts.order);
}

function judge(g: Uint8Array, W: number, H: number, cols: number[], rowsAt: number[], order?: "1-9,0" | "0-9"): OmrResult {
  const dark = (x: number, y: number) => (x < 0 || y < 0 || x >= W || y >= H ? 0 : g[y * W + x] < 140 ? 1 : 0);
  const r = Math.max(3, Math.round(Math.min(cols[1] - cols[0], rowsAt[1] - rowsAt[0]) * 0.22));
  const cells: { col: number; row: number; fill: number }[] = [];
  cols.forEach((x, ci) => rowsAt.forEach((y, ri) => {
    let s = 0, n = 0;
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) { if (dx * dx + dy * dy > r * r) continue; s += dark(Math.round(x + dx), Math.round(y + dy)); n++; }
    cells.push({ col: ci, row: ri, fill: s / n });
  }));
  const sorted = cells.map((c) => c.fill).sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  const isFilled = (f: number) => f >= 0.65 && f >= median + 0.3;
  const digitOf = (ri: number) => (order === "0-9" ? ri : (ri + 1) % 10);
  let filled = 0, multiple = false, missing = 0;
  const value = cols.map((_, ci) => {
    const marks = cells.filter((c) => c.col === ci && isFilled(c.fill));
    filled += marks.length;
    if (marks.length > 1) { multiple = true; return "?"; }
    if (!marks.length) { missing++; return "?"; }
    return String(digitOf(marks[0].row));
  });
  if (!filled) return { status: "EMPTY", value: null, columns: cols.length, rows: rowsAt.length, filled: 0, cells };
  // Trailing unused columns (a roll number shorter than the grid) are not errors.
  const v = value.join("").replace(/\?+$/, "");
  return { status: multiple ? "MULTIPLE" : v.includes("?") ? "PARTIAL" : "OK", value: v || null, columns: cols.length, rows: rowsAt.length, filled, cells };
}
