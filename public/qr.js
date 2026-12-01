// Lightweight self-contained QR Code SVG generator (Byte mode, Error Correction L/M, Versions 1-20)
// Pure JavaScript, zero external dependencies — works 100% offline.

const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
})();

function gfMul(a, b) {
  return a === 0 || b === 0 ? 0 : EXP[LOG[a] + LOG[b]];
}

function polyMul(p, q) {
  const r = new Uint8Array(p.length + q.length - 1);
  for (let i = 0; i < p.length; i++) {
    for (let j = 0; j < q.length; j++) {
      r[i + j] ^= gfMul(p[i], q[j]);
    }
  }
  return r;
}

function rsGenPoly(ecLen) {
  let g = new Uint8Array([1]);
  for (let i = 0; i < ecLen; i++) {
    g = polyMul(g, new Uint8Array([1, EXP[i]]));
  }
  return g;
}

function rsRemainder(data, ecLen) {
  const gen = rsGenPoly(ecLen);
  const res = new Uint8Array(ecLen);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ res[0];
    res.copyWithin(0, 1);
    res[ecLen - 1] = 0;
    for (let j = 0; j < ecLen; j++) {
      res[j] ^= gfMul(gen[j + 1], factor);
    }
  }
  return res;
}

// Version capacity table for EC Level L: [totalCodewords, ecPerBlock, numBlocksGroup1, dataPerBlockG1, numBlocksGroup2, dataPerBlockG2]
const VERSION_TABLE_L = [
  null,
  [26, 7, 1, 19, 0, 0],
  [44, 10, 1, 34, 0, 0],
  [70, 15, 1, 55, 0, 0],
  [100, 20, 1, 80, 0, 0],
  [134, 26, 1, 108, 0, 0],
  [172, 18, 2, 68, 0, 0],
  [196, 20, 2, 78, 0, 0],
  [242, 24, 2, 97, 0, 0],
  [292, 30, 2, 116, 0, 0],
  [346, 18, 2, 68, 2, 69],
  [404, 20, 4, 81, 0, 0],
  [466, 24, 2, 92, 2, 93],
  [532, 26, 4, 107, 0, 0],
  [581, 30, 3, 115, 1, 116],
  [655, 22, 5, 87, 1, 88],
  [733, 24, 5, 98, 1, 99],
  [815, 28, 1, 107, 5, 108],
  [901, 30, 5, 120, 1, 121],
  [991, 28, 3, 113, 4, 114],
  [1085, 28, 3, 107, 5, 108],
];

const ALIGN_POS = [
  [],
  [],
  [6, 18],
  [6, 22],
  [6, 26],
  [6, 30],
  [6, 34],
  [6, 22, 38],
  [6, 24, 42],
  [6, 26, 46],
  [6, 28, 50],
  [6, 30, 54],
  [6, 32, 58],
  [6, 34, 62],
  [6, 26, 46, 66],
  [6, 26, 48, 70],
  [6, 26, 50, 74],
  [6, 30, 54, 78],
  [6, 30, 56, 82],
  [6, 30, 58, 86],
  [6, 34, 62, 90],
];

function getVersionInfoBits(ver) {
  let rem = ver;
  for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
  return (ver << 12) | rem;
}

function getFormatInfoBits(ecBits, mask) {
  const data = (ecBits << 3) | mask;
  let rem = data;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  return ((data << 10) | rem) ^ 0x5412;
}

function maskBit(mask, r, c) {
  switch (mask) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return false;
  }
}

function writeFormatInfo(mat, size, ecBits, mask) {
  const fmt = getFormatInfoBits(ecBits, mask);
  const bitAt = (pos) => (fmt >>> pos) & 1; // pos 14 = MSB, pos 0 = LSB

  // Copy 1: around top-left finder (MSB at (8,0) -> LSB at (0,8))
  for (let i = 0; i <= 5; i++) mat[8][i] = bitAt(14 - i);
  mat[8][7] = bitAt(8);
  mat[8][8] = bitAt(7);
  mat[7][8] = bitAt(6);
  for (let i = 0; i <= 5; i++) mat[5 - i][8] = bitAt(5 - i);

  // Copy 2: bottom-left col 8 (MSB at (size-1,8) -> bit 8 at (size-7,8))
  // and top-right row 8 (bit 7 at (8,size-8) -> LSB at (8,size-1))
  for (let i = 0; i < 7; i++) mat[size - 1 - i][8] = bitAt(14 - i);
  mat[size - 8][8] = 1; // Mandatory dark module
  for (let i = 0; i < 8; i++) mat[8][size - 8 + i] = bitAt(7 - i);
}

function calcPenalty(mat, size) {
  let penalty = 0;
  // Rule 1: 5+ consecutive same-color modules in row or col
  for (let r = 0; r < size; r++) {
    let runColor = mat[r][0], runLen = 1;
    for (let c = 1; c < size; c++) {
      if (mat[r][c] === runColor) {
        runLen++;
        if (runLen === 5) penalty += 3;
        else if (runLen > 5) penalty += 1;
      } else {
        runColor = mat[r][c];
        runLen = 1;
      }
    }
  }
  for (let c = 0; c < size; c++) {
    let runColor = mat[0][c], runLen = 1;
    for (let r = 1; r < size; r++) {
      if (mat[r][c] === runColor) {
        runLen++;
        if (runLen === 5) penalty += 3;
        else if (runLen > 5) penalty += 1;
      } else {
        runColor = mat[r][c];
        runLen = 1;
      }
    }
  }
  // Rule 2: 2x2 same-color blocks
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const v = mat[r][c];
      if (v === mat[r][c + 1] && v === mat[r + 1][c] && v === mat[r + 1][c + 1]) penalty += 3;
    }
  }
  // Rule 4: dark ratio balance
  let dark = 0;
  for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) if (mat[r][c]) dark++;
  const pct = (dark * 100) / (size * size);
  penalty += Math.floor(Math.abs(pct - 50) / 5) * 10;
  return penalty;
}

export function generateQRMatrix(text) {
  const bytes = new TextEncoder().encode(text);
  let version = 1;
  let spec = null;

  for (let v = 1; v < VERSION_TABLE_L.length; v++) {
    const s = VERSION_TABLE_L[v];
    const dataCap = s[2] * s[3] + s[4] * s[5];
    const headerBits = 4 + (v <= 9 ? 8 : 16);
    if (headerBits + bytes.length * 8 <= dataCap * 8) {
      version = v;
      spec = s;
      break;
    }
  }
  if (!spec) throw new Error('ข้อความยาวเกินขีดจำกัด QR Code');

  const dataCap = spec[2] * spec[3] + spec[4] * spec[5];
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };

  pushBits(0b0100, 4); // Byte mode
  pushBits(bytes.length, version <= 9 ? 8 : 16);
  for (const b of bytes) pushBits(b, 8);
  for (let i = 0; i < 4 && bits.length < dataCap * 8; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const dataCw = new Uint8Array(dataCap);
  for (let i = 0; i < bits.length / 8; i++) {
    let val = 0;
    for (let j = 0; j < 8; j++) val = (val << 1) | bits[i * 8 + j];
    dataCw[i] = val;
  }
  const padBytes = [0xec, 0x11];
  let padIdx = 0;
  for (let i = bits.length / 8; i < dataCap; i++) {
    dataCw[i] = padBytes[padIdx++ % 2];
  }

  // Split into blocks & compute EC
  const [, ecPerBlock, b1, d1, b2, d2] = spec;
  const dataBlocks = [];
  const ecBlocks = [];
  let offset = 0;
  for (let i = 0; i < b1; i++) {
    const block = dataCw.slice(offset, offset + d1);
    offset += d1;
    dataBlocks.push(block);
    ecBlocks.push(rsRemainder(block, ecPerBlock));
  }
  for (let i = 0; i < b2; i++) {
    const block = dataCw.slice(offset, offset + d2);
    offset += d2;
    dataBlocks.push(block);
    ecBlocks.push(rsRemainder(block, ecPerBlock));
  }

  const finalCw = [];
  const maxDataLen = Math.max(d1, d2);
  for (let i = 0; i < maxDataLen; i++) {
    for (const blk of dataBlocks) if (i < blk.length) finalCw.push(blk[i]);
  }
  for (let i = 0; i < ecPerBlock; i++) {
    for (const blk of ecBlocks) finalCw.push(blk[i]);
  }

  const size = version * 4 + 17;
  const baseMat = Array.from({ length: size }, () => new Uint8Array(size));
  const isFunc = Array.from({ length: size }, () => new Uint8Array(size));

  const setFunc = (r, c, val) => {
    if (r >= 0 && r < size && c >= 0 && c < size) {
      baseMat[r][c] = val ? 1 : 0;
      isFunc[r][c] = 1;
    }
  };

  const drawFinder = (tr, tc) => {
    for (let r = -1; r <= 7; r++) {
      for (let c = -1; c <= 7; c++) {
        const inside = r >= 0 && r <= 6 && c >= 0 && c <= 6;
        const dark = inside && (r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4));
        setFunc(tr + r, tc + c, dark);
      }
    }
  };

  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  for (let i = 8; i < size - 8; i++) {
    setFunc(6, i, i % 2 === 0);
    setFunc(i, 6, i % 2 === 0);
  }

  const aligns = ALIGN_POS[version];
  for (const r of aligns) {
    for (const c of aligns) {
      if ((r <= 8 && c <= 8) || (r <= 8 && c >= size - 9) || (r >= size - 9 && c <= 8)) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
          setFunc(r + dr, c + dc, dark);
        }
      }
    }
  }

  // Reserve format info areas (skipping i === 6 so timing pattern at (8,6) and (6,8) stays intact!)
  for (let i = 0; i <= 8; i++) {
    if (i === 6) continue;
    setFunc(8, i, 0);
    setFunc(i, 8, 0);
  }
  for (let i = 0; i < 8; i++) {
    setFunc(8, size - 1 - i, 0);
    setFunc(size - 1 - i, 8, 0);
  }
  setFunc(size - 8, 8, 1); // Mandatory dark module

  if (version >= 7) {
    const vBits = getVersionInfoBits(version);
    for (let i = 0; i < 18; i++) {
      const bit = (vBits >>> i) & 1;
      const a = Math.floor(i / 3);
      const b = size - 11 + (i % 3);
      setFunc(a, b, bit);
      setFunc(b, a, bit);
    }
  }

  // Place unmasked data bits first
  let bitIdx = 0;
  const totalBits = finalCw.length * 8;
  let upward = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) {
      const r = upward ? size - 1 - vert : vert;
      for (let j = 0; j < 2; j++) {
        const c = right - j;
        if (isFunc[r][c]) continue;
        let bit = 0;
        if (bitIdx < totalBits) {
          bit = (finalCw[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1;
          bitIdx++;
        }
        baseMat[r][c] = bit;
      }
    }
    upward = !upward;
  }

  // Try all 8 ISO masks and pick the cleanest (lowest penalty) one for fast camera scanning
  let bestMat = null;
  let bestPenalty = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    const cand = baseMat.map((row) => row.slice());
    for (let r = 0; r < size; r++) {
      for (let c = 0; c < size; c++) {
        if (!isFunc[r][c] && maskBit(mask, r, c)) {
          cand[r][c] ^= 1;
        }
      }
    }
    writeFormatInfo(cand, size, 0b01, mask); // EC Level L = 01
    const pen = calcPenalty(cand, size);
    if (pen < bestPenalty) {
      bestPenalty = pen;
      bestMat = cand;
    }
  }

  return bestMat;
}

export function renderQRSvg(text, pixelSize = 240) {
  const mat = generateQRMatrix(text);
  const n = mat.length;
  const quiet = 4; // Mandatory 4-module ISO 18004 quiet zone
  const dim = n + quiet * 2;
  let path = '';
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (mat[r][c]) {
        path += `M${c + quiet},${r + quiet}h1v1h-1z`;
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${dim} ${dim}" width="${pixelSize}" height="${pixelSize}" shape-rendering="crispEdges" role="img" aria-label="QR Code">
    <rect width="${dim}" height="${dim}" fill="#FFFFFF"/>
    <path d="${path}" fill="#000000"/>
  </svg>`;
}
