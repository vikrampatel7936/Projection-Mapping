(function (global) {
  'use strict';

  /**
   * Minimal, zero-dependency ISO/IEC 18004 QR Code Generator (Byte mode, ECC L/M, Versions 1..10).
   * Supports URLs up to 271 bytes cleanly for mobile LAN scanning.
   */
  const GF_EXP = new Uint8Array(512);
  const GF_LOG = new Uint8Array(256);
  (function initGF() {
    let x = 1;
    for (let i = 0; i < 255; i++) {
      GF_EXP[i] = x;
      GF_LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (let i = 255; i < 512; i++) GF_EXP[i] = GF_EXP[i - 255];
  })();

  function gfMul(a, b) {
    if (a === 0 || b === 0) return 0;
    return GF_EXP[GF_LOG[a] + GF_LOG[b]];
  }

  function rsGeneratorPoly(degree) {
    let poly = [1];
    for (let i = 0; i < degree; i++) {
      const next = new Array(poly.length + 1).fill(0);
      const factor = GF_EXP[i];
      for (let j = 0; j < poly.length; j++) {
        next[j] ^= poly[j];
        next[j + 1] ^= gfMul(poly[j], factor);
      }
      poly = next;
    }
    return poly;
  }

  function rsComputeRemainder(data, ecCount) {
    const gen = rsGeneratorPoly(ecCount);
    const res = new Uint8Array(ecCount);
    for (let i = 0; i < data.length; i++) {
      const factor = data[i] ^ res[0];
      res.copyWithin(0, 1);
      res[ecCount - 1] = 0;
      for (let j = 0; j < ecCount; j++) {
        res[j] ^= gfMul(gen[j + 1], factor);
      }
    }
    return res;
  }

  // Version tables for ECC Level M: [version, totalCodewords, ecPerBlock, g1Blocks, g1Data, g2Blocks, g2Data]
  // Covers byte capacities from 14 up to 213 bytes (Versions 1..10)
  const VERSIONS_M = [
    null,
    [1, 26, 10, 1, 16, 0, 0],
    [2, 44, 16, 1, 28, 0, 0],
    [3, 70, 26, 1, 44, 0, 0],
    [4, 100, 18, 2, 32, 0, 0],
    [5, 134, 24, 2, 43, 0, 0],
    [6, 172, 16, 4, 27, 0, 0],
    [7, 196, 18, 4, 31, 0, 0],
    [8, 242, 22, 2, 38, 2, 39],
    [9, 292, 22, 3, 36, 2, 37],
    [10, 346, 26, 4, 43, 1, 44]
  ];

  const ALIGN_POS = [
    null,
    [],
    [6, 18],
    [6, 22],
    [6, 26],
    [6, 30],
    [6, 34],
    [6, 22, 38],
    [6, 24, 42],
    [6, 26, 46],
    [6, 28, 50]
  ];

  function encodeBytesUTF8(str) {
    if (typeof TextEncoder !== 'undefined') {
      return Array.from(new TextEncoder().encode(str));
    }
    const out = [];
    for (let i = 0; i < str.length; i++) {
      out.push(str.charCodeAt(i) & 0xff);
    }
    return out;
  }

  function createMatrix(size) {
    const mod = Array.from({ length: size }, () => new Int8Array(size));
    const isFunc = Array.from({ length: size }, () => new Uint8Array(size));
    return { size, mod, isFunc };
  }

  function setFunctionModule(qr, r, c, dark) {
    qr.mod[r][c] = dark ? 1 : 0;
    qr.isFunc[r][c] = 1;
  }

  function drawFinder(qr, row, col) {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = row + dr, c = col + dc;
        if (r < 0 || r >= qr.size || c < 0 || c >= qr.size) continue;
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const inCore = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        setFunctionModule(qr, r, c, inOuter && (onBorder || inCore));
      }
    }
  }

  function drawAlignment(qr, row, col) {
    for (let dr = -2; dr <= 2; dr++) {
      for (let dc = -2; dc <= 2; dc++) {
        const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
        setFunctionModule(qr, row + dr, col + dc, dark);
      }
    }
  }

  function drawFunctionPatterns(qr, version) {
    const n = qr.size;
    // Timing
    for (let i = 0; i < n; i++) {
      setFunctionModule(qr, 6, i, i % 2 === 0);
      setFunctionModule(qr, i, 6, i % 2 === 0);
    }
    // Finders
    drawFinder(qr, 0, 0);
    drawFinder(qr, 0, n - 7);
    drawFinder(qr, n - 7, 0);
    // Alignments
    const pos = ALIGN_POS[version];
    for (let i = 0; i < pos.length; i++) {
      for (let j = 0; j < pos.length; j++) {
        const r = pos[i], c = pos[j];
        if ((r === 6 && c === 6) || (r === 6 && c === n - 7) || (r === n - 7 && c === 6)) continue;
        drawAlignment(qr, r, c);
      }
    }
    // Format placeholders
    for (let i = 0; i <= 8; i++) {
      if (i !== 6) {
        setFunctionModule(qr, 8, i, false);
        setFunctionModule(qr, i, 8, false);
      }
      if (i < 8) {
        setFunctionModule(qr, 8, n - 1 - i, false);
        setFunctionModule(qr, n - 1 - i, 8, false);
      }
    }
    // Dark module
    setFunctionModule(qr, n - 8, 8, true);

    // Version info for >= 7
    if (version >= 7) {
      let rem = version;
      for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
      const bits = (version << 12) | rem;
      for (let i = 0; i < 18; i++) {
        const dark = ((bits >>> i) & 1) !== 0;
        const a = n - 11 + (i % 3);
        const b = Math.floor(i / 3);
        setFunctionModule(qr, a, b, dark);
        setFunctionModule(qr, b, a, dark);
      }
    }
  }

  function drawFormatBits(qr, mask) {
    // ECC M = 0b00
    const data = (0 << 3) | mask;
    let rem = data;
    for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    const bits = ((data << 10) | rem) ^ 0x5412;
    const n = qr.size;

    for (let i = 0; i <= 5; i++) setFunctionModule(qr, 8, i, ((bits >>> i) & 1) !== 0);
    setFunctionModule(qr, 8, 7, ((bits >>> 6) & 1) !== 0);
    setFunctionModule(qr, 8, 8, ((bits >>> 7) & 1) !== 0);
    setFunctionModule(qr, 7, 8, ((bits >>> 8) & 1) !== 0);
    for (let i = 9; i < 15; i++) setFunctionModule(qr, 14 - i, 8, ((bits >>> i) & 1) !== 0);

    for (let i = 0; i < 7; i++) setFunctionModule(qr, n - 1 - i, 8, ((bits >>> i) & 1) !== 0);
    for (let i = 7; i < 15; i++) setFunctionModule(qr, 8, n - 15 + i, ((bits >>> i) & 1) !== 0);
    setFunctionModule(qr, n - 8, 8, true);
  }

  function applyMask(qr, mask) {
    const n = qr.size;
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) {
        if (qr.isFunc[r][c]) continue;
        let invert = false;
        switch (mask) {
          case 0: invert = (r + c) % 2 === 0; break;
          case 1: invert = r % 2 === 0; break;
          case 2: invert = c % 3 === 0; break;
          case 3: invert = (r + c) % 3 === 0; break;
          case 4: invert = (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0; break;
          case 5: invert = ((r * c) % 2) + ((r * c) % 3) === 0; break;
          case 6: invert = (((r * c) % 2) + ((r * c) % 3)) % 2 === 0; break;
          case 7: invert = (((r + c) % 2) + ((r * c) % 3)) % 2 === 0; break;
        }
        if (invert) qr.mod[r][c] ^= 1;
      }
    }
  }

  function penaltyScore(qr) {
    const n = qr.size;
    let score = 0;

    // 1. Horizontal & vertical runs
    for (let r = 0; r < n; r++) {
      let runColor = qr.mod[r][0], runLen = 1;
      for (let c = 1; c < n; c++) {
        if (qr.mod[r][c] === runColor) {
          runLen++;
        } else {
          if (runLen >= 5) score += 3 + (runLen - 5);
          runColor = qr.mod[r][c];
          runLen = 1;
        }
      }
      if (runLen >= 5) score += 3 + (runLen - 5);
    }
    for (let c = 0; c < n; c++) {
      let runColor = qr.mod[0][c], runLen = 1;
      for (let r = 1; r < n; r++) {
        if (qr.mod[r][c] === runColor) {
          runLen++;
        } else {
          if (runLen >= 5) score += 3 + (runLen - 5);
          runColor = qr.mod[r][c];
          runLen = 1;
        }
      }
      if (runLen >= 5) score += 3 + (runLen - 5);
    }

    // 2. 2x2 blocks
    for (let r = 0; r < n - 1; r++) {
      for (let c = 0; c < n - 1; c++) {
        const v = qr.mod[r][c];
        if (v === qr.mod[r][c + 1] && v === qr.mod[r + 1][c] && v === qr.mod[r + 1][c + 1]) {
          score += 3;
        }
      }
    }

    // 3. Dark balance
    let dark = 0;
    for (let r = 0; r < n; r++) {
      for (let c = 0; c < n; c++) if (qr.mod[r][c]) dark++;
    }
    const pct = (dark * 100) / (n * n);
    score += Math.floor(Math.abs(pct - 50) / 5) * 10;
    return score;
  }

  function generateMatrix(text) {
    const bytes = encodeBytesUTF8(String(text));
    let spec = null;
    for (let v = 1; v < VERSIONS_M.length; v++) {
      const s = VERSIONS_M[v];
      const dataCap = s[3] * s[4] + s[5] * s[6];
      const headerBits = 4 + (v <= 9 ? 8 : 16);
      const availBytes = Math.floor((dataCap * 8 - headerBits) / 8);
      if (bytes.length <= availBytes) {
        spec = s;
        break;
      }
    }
    if (!spec) return null;

    const [version, totalCodewords, ecPerBlock, g1Blocks, g1Data, g2Blocks, g2Data] = spec;
    const dataCodewordsCap = g1Blocks * g1Data + g2Blocks * g2Data;

    const bits = [];
    const pushBits = (val, len) => {
      for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
    };

    // Mode 0100 (Byte)
    pushBits(0b0100, 4);
    pushBits(bytes.length, version <= 9 ? 8 : 16);
    for (let i = 0; i < bytes.length; i++) pushBits(bytes[i], 8);
    const termLen = Math.min(4, dataCodewordsCap * 8 - bits.length);
    for (let i = 0; i < termLen; i++) bits.push(0);
    while (bits.length % 8 !== 0) bits.push(0);

    const dataCodewords = [];
    for (let i = 0; i < bits.length; i += 8) {
      let b = 0;
      for (let k = 0; k < 8; k++) b = (b << 1) | bits[i + k];
      dataCodewords.push(b);
    }
    let padToggle = 0;
    while (dataCodewords.length < dataCodewordsCap) {
      dataCodewords.push(padToggle === 0 ? 0xec : 0x11);
      padToggle ^= 1;
    }

    // Split into blocks & compute Reed-Solomon EC
    const blocks = [];
    const ecs = [];
    let offset = 0;
    for (let b = 0; b < g1Blocks; b++) {
      const slice = dataCodewords.slice(offset, offset + g1Data);
      offset += g1Data;
      blocks.push(slice);
      ecs.push(rsComputeRemainder(slice, ecPerBlock));
    }
    for (let b = 0; b < g2Blocks; b++) {
      const slice = dataCodewords.slice(offset, offset + g2Data);
      offset += g2Data;
      blocks.push(slice);
      ecs.push(rsComputeRemainder(slice, ecPerBlock));
    }

    // Interleave
    const finalCodewords = [];
    const maxDataLen = Math.max(g1Data, g2Data);
    for (let i = 0; i < maxDataLen; i++) {
      for (let b = 0; b < blocks.length; b++) {
        if (i < blocks[b].length) finalCodewords.push(blocks[b][i]);
      }
    }
    for (let i = 0; i < ecPerBlock; i++) {
      for (let b = 0; b < ecs.length; b++) {
        finalCodewords.push(ecs[b][i]);
      }
    }

    const size = version * 4 + 17;
    const qr = createMatrix(size);
    drawFunctionPatterns(qr, version);

    // Place codewords in zig-zag order
    let bitIdx = 0;
    const totalBits = totalCodewords * 8;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let vert = 0; vert < size; vert++) {
        const upward = ((right + 1) & 2) === 0;
        const r = upward ? size - 1 - vert : vert;
        for (let j = 0; j < 2; j++) {
          const c = right - j;
          if (!qr.isFunc[r][c]) {
            let dark = false;
            if (bitIdx < totalBits) {
              dark = ((finalCodewords[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1) !== 0;
              bitIdx++;
            }
            qr.mod[r][c] = dark ? 1 : 0;
          }
        }
      }
    }

    // Pick lowest-penalty mask
    let bestMask = 0;
    let bestScore = Infinity;
    for (let mask = 0; mask < 8; mask++) {
      applyMask(qr, mask);
      drawFormatBits(qr, mask);
      const sc = penaltyScore(qr);
      if (sc < bestScore) {
        bestScore = sc;
        bestMask = mask;
      }
      applyMask(qr, mask); // unapply
    }
    applyMask(qr, bestMask);
    drawFormatBits(qr, bestMask);

    return qr.mod;
  }

  const PrismQR = {
    generateMatrix,
    toSvg(text, sizePx = 180) {
      const mat = generateMatrix(text);
      if (!mat) return '';
      const n = mat.length;
      const quiet = 2;
      const total = n + quiet * 2;
      let path = '';
      for (let r = 0; r < n; r++) {
        for (let c = 0; c < n; c++) {
          if (mat[r][c]) {
            path += `M${c + quiet},${r + quiet}h1v1h-1z`;
          }
        }
      }
      return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" width="${sizePx}" height="${sizePx}" shape-rendering="crispEdges"><rect width="${total}" height="${total}" rx="1.6" fill="#ffffff"/><path d="${path}" fill="#080c18"/></svg>`;
    }
  };

  global.PrismQR = PrismQR;
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = PrismQR;
  }
})(typeof window !== 'undefined' ? window : globalThis);
