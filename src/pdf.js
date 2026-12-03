'use strict';
// A small PDF writer for one-page reports: text in Helvetica, filled boxes and lines. No
// dependencies. Coordinates are from the top-left in points (a US Letter page is 612 x 792).

// Helvetica character widths (per 1000 units) for the printable ASCII range.
const W = [278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556,
  278, 278, 584, 584, 584, 556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722,
  667, 944, 667, 667, 611, 278, 278, 278, 469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556,
  333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260, 334, 584];

// Text the standard fonts can show (Windows-1252): curly quotes and dashes become plain ones.
function latin(s) {
  return String(s == null ? '' : s).replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/…/g, '...')
    .replace(/★/g, '*').replace(/[^\x20-\x7e\xa0-\xff]/g, '');
}
function widthOf(s, size, bold) {
  let w = 0;
  for (const ch of latin(s)) { const c = ch.charCodeAt(0); w += c >= 32 && c <= 126 ? W[c - 32] : 556; }
  return (w / 1000) * size * (bold ? 1.06 : 1);
}
const hex = (c) => { const m = /^#?([0-9a-f]{6})$/i.exec(c || '') || [0, '000000']; const n = parseInt(m[1], 16); return [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255].map((x) => x.toFixed(3)).join(' '); };
const esc = (s) => latin(s).replace(/[\\()]/g, '\\$&');

function createPdf({ width = 612, height = 792 } = {}) {
  const ops = [];
  const y = (top) => (height - top).toFixed(2);
  const page = {
    width, height, widthOf,
    // Text at (x, top of the line). align: left | right | center (x is the right edge or centre then).
    text(x, top, s, { size = 10, bold = false, color = '#111827', align = 'left' } = {}) {
      const w = widthOf(s, size, bold);
      const left = align === 'right' ? x - w : align === 'center' ? x - w / 2 : x;
      ops.push(`BT /${bold ? 'F2' : 'F1'} ${size} Tf ${hex(color)} rg ${left.toFixed(2)} ${y(top + size * 0.8)} Td (${esc(s)}) Tj ET`);
      return w;
    },
    // Shorten with "..." to fit a width.
    fit(s, max, size = 10, bold = false) {
      let t = latin(s); if (widthOf(t, size, bold) <= max) return t;
      while (t.length > 1 && widthOf(`${t}...`, size, bold) > max) t = t.slice(0, -1);
      return `${t.trimEnd()}...`;
    },
    rect(x, top, w, h, { fill = null, stroke = null, line = 1 } = {}) {
      const r = `${x.toFixed(2)} ${y(top + h)} ${w.toFixed(2)} ${h.toFixed(2)} re`;
      if (fill && stroke) ops.push(`${hex(fill)} rg ${hex(stroke)} RG ${line} w ${r} B`);
      else if (fill) ops.push(`${hex(fill)} rg ${r} f`);
      else if (stroke) ops.push(`${hex(stroke)} RG ${line} w ${r} S`);
    },
    line(x1, t1, x2, t2, { color = '#e5e7eb', width: lw = 1 } = {}) { ops.push(`${hex(color)} RG ${lw} w ${x1.toFixed(2)} ${y(t1)} m ${x2.toFixed(2)} ${y(t2)} l S`); },
    // The finished file.
    toBuffer({ title = 'Report' } = {}) {
      const content = Buffer.from(ops.join('\n'), 'latin1');
      const objs = [
        '<< /Type /Catalog /Pages 2 0 R >>',
        '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>`,
        '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
        '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>',
        null, // the content stream
        `<< /Title (${esc(title)}) /Producer (Turas Lubtha) >>`,
      ];
      const parts = [Buffer.from('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n', 'latin1')];
      const offsets = []; let at = parts[0].length;
      objs.forEach((o, i) => {
        const body = o === null
          ? Buffer.concat([Buffer.from(`${i + 1} 0 obj\n<< /Length ${content.length} >>\nstream\n`, 'latin1'), content, Buffer.from('\nendstream\nendobj\n', 'latin1')])
          : Buffer.from(`${i + 1} 0 obj\n${o}\nendobj\n`, 'latin1');
        offsets.push(at); at += body.length; parts.push(body);
      });
      const xref = [`xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`, ...offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`),
        `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R /Info ${objs.length} 0 R >>\nstartxref\n${at}\n%%EOF\n`].join('');
      parts.push(Buffer.from(xref, 'latin1'));
      return Buffer.concat(parts);
    },
  };
  return page;
}

module.exports = { createPdf, latin, widthOf };
