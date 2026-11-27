import { readFileSync, writeFileSync, readdirSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { inflateSync, deflateSync } from 'node:zlib';

// Byte samples preserve RGB even when alpha is zero; never premultiply them.
const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const crcTable = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let value = i;
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
  crcTable[i] = value;
}
function checksum(bytes) {
  let value = 0xffffffff;
  for (const byte of bytes) value = (value >>> 8) ^ crcTable[(value ^ byte) & 255];
  return (value ^ 0xffffffff) >>> 0;
}
function prediction(filter, left, up, corner) {
  switch (filter) {
    case 0: return 0;
    case 1: return left;
    case 2: return up;
    case 3: return (left + up) >>> 1;
    case 4: {
      const dl = Math.abs(up - corner), du = Math.abs(left - corner);
      const dc = Math.abs(left + up - 2 * corner);
      return dl <= du && dl <= dc ? left : du <= dc ? up : corner;
    }
    default: throw new Error('Invalid PNG filter');
  }
}
function decode(file) {
  if (!file.subarray(0, 8).equals(signature)) throw new Error('Invalid PNG signature');
  let width, height, type, palette, transparency, ended = false, dataEnded = false;
  const pieces = [];
  for (let offset = 8; offset < file.length;) {
    if (ended || offset + 12 > file.length) throw new Error('Invalid PNG boundary');
    const size = file.readUInt32BE(offset), end = offset + 12 + size;
    if (end > file.length) throw new Error('Truncated chunk');
    const name = file.toString('ascii', offset + 4, offset + 8);
    const payload = file.subarray(offset + 8, end - 4);
    if (checksum(file.subarray(offset + 4, end - 4)) !== file.readUInt32BE(end - 4)) throw new Error('CRC mismatch');
    if (width === undefined && name !== 'IHDR') throw new Error('Missing first IHDR');
    if (pieces.length && name !== 'IDAT') dataEnded = true;
    if (name === 'IHDR') {
      if (width !== undefined || size !== 13) throw new Error('Invalid IHDR');
      width = payload.readUInt32BE(0); height = payload.readUInt32BE(4); type = payload[9];
      if (!width || !height || payload[8] !== 8 || !Object.hasOwn(channels, type) || payload[10] || payload[11] || payload[12]) throw new Error('Unsupported image format');
    } else if (name === 'PLTE') {
      if (palette || pieces.length || !size || size % 3 || size > 768) throw new Error('Invalid palette');
      palette = payload;
    } else if (name === 'tRNS') {
      if (transparency || pieces.length) throw new Error('Invalid transparency');
      if (type === 3) {
        if (!palette || size > palette.length / 3) throw new Error('Invalid palette alpha');
      } else if (type === 0 || type === 2) {
        if (size !== (type === 0 ? 2 : 6)) throw new Error('Invalid transparent sample');
        for (let i = 0; i < size; i += 2) if (payload[i]) throw new Error('Transparent sample exceeds 8 bits');
      } else throw new Error('Unexpected tRNS');
      transparency = payload;
    } else if (name === 'IDAT') {
      if (dataEnded || (type === 3 && !palette)) throw new Error('Invalid image data order');
      pieces.push(payload);
    } else if (name === 'IEND') {
      if (size) throw new Error('Invalid IEND');
      ended = true;
    } else if (!(file[offset + 4] & 32)) throw new Error('Unknown critical chunk');
    offset = end;
  }
  if (!ended || !pieces.length) throw new Error('Incomplete PNG');
  const bpp = channels[type], stride = width * bpp, expected = height * (stride + 1);
  if (!Number.isSafeInteger(expected) || expected > 128 * 1024 * 1024) throw new Error('Image too large');
  const raw = inflateSync(Buffer.concat(pieces), { maxOutputLength: expected + 1 });
  if (raw.length !== expected) throw new Error('Invalid inflated length');
  const samples = Buffer.alloc(height * stride);
  for (let y = 0; y < height; y++) {
    const row = y * stride, source = y * (stride + 1), filter = raw[source];
    for (let x = 0; x < stride; x++) {
      const left = x < bpp ? 0 : samples[row + x - bpp];
      const up = y ? samples[row + x - stride] : 0;
      const corner = y && x >= bpp ? samples[row + x - stride - bpp] : 0;
      samples[row + x] = (raw[source + x + 1] + prediction(filter, left, up, corner)) & 255;
    }
  }
  if (type === 6) return { width, height, rgba: samples };
  const rgba = Buffer.alloc(width * height * 4);
  for (let pixel = 0; pixel < width * height; pixel++) {
    const s = pixel * bpp, d = pixel * 4;
    let r, g, b, a = 255;
    if (type === 3) {
      const index = samples[s];
      if (index >= palette.length / 3) throw new Error('Invalid palette index');
      r = palette[index * 3]; g = palette[index * 3 + 1]; b = palette[index * 3 + 2];
      if (transparency && index < transparency.length) a = transparency[index];
    } else if (type === 2) {
      r = samples[s]; g = samples[s + 1]; b = samples[s + 2];
      if (transparency && r === transparency[1] && g === transparency[3] && b === transparency[5]) a = 0;
    } else {
      r = g = b = samples[s];
      if (type === 4) a = samples[s + 1];
      else if (transparency && r === transparency[1]) a = 0;
    }
    rgba[d] = r; rgba[d + 1] = g; rgba[d + 2] = b; rgba[d + 3] = a;
  }
  return { width, height, rgba };
}
function reduce(rgba, sortedPalette) {
  let grey = true, opaque = true, palettePossible = true;
  let colors = new Map();
  for (let p = 0; p < rgba.length; p += 4) {
    if (rgba[p] !== rgba[p + 1] || rgba[p] !== rgba[p + 2]) grey = false;
    if (rgba[p + 3] !== 255) opaque = false;
    if (palettePossible) {
      const key = rgba.readUInt32BE(p);
      if (!colors.has(key)) {
        if (colors.size === 256) palettePossible = false;
        else colors.set(key, colors.size);
      }
    }
  }
  const type = palettePossible ? 3 : grey ? (opaque ? 0 : 4) : opaque ? 2 : 6;
  const bpp = channels[type], samples = Buffer.alloc(rgba.length / 4 * bpp);
  let palette, transparency;
  if (type === 3) {
    // Numeric RGBA order preserves the natural order of grey gradients.
    if (sortedPalette) colors = new Map([...colors.keys()].sort((a, b) => a - b).map((key, index) => [key, index]));
    palette = Buffer.alloc(colors.size * 3);
    const alpha = Buffer.alloc(colors.size);
    let alphaLength = 0;
    for (const [key, index] of colors) {
      palette[index * 3] = key >>> 24; palette[index * 3 + 1] = key >>> 16 & 255; palette[index * 3 + 2] = key >>> 8 & 255;
      alpha[index] = key & 255;
      if (alpha[index] !== 255) alphaLength = index + 1;
    }
    // Omitted trailing palette alpha entries are implicitly opaque.
    if (alphaLength) transparency = alpha.subarray(0, alphaLength);
  }
  for (let p = 0, s = 0; p < rgba.length; p += 4, s += bpp) {
    if (type === 3) samples[s] = colors.get(rgba.readUInt32BE(p));
    else if (type === 0 || type === 4) {
      samples[s] = rgba[p]; if (type === 4) samples[s + 1] = rgba[p + 3];
    } else {
      samples[s] = rgba[p]; samples[s + 1] = rgba[p + 1]; samples[s + 2] = rgba[p + 2];
      if (type === 6) samples[s + 3] = rgba[p + 3];
    }
  }
  return { type, bpp, samples, palette, transparency };
}
function filterRows(samples, width, height, bpp, heuristic) {
  const stride = width * bpp, raw = Buffer.alloc(height * (stride + 1));
  const trials = Array.from({ length: 5 }, () => Buffer.alloc(stride));
  const firstFilter = Number.isInteger(heuristic) ? heuristic : 0;
  const lastFilter = Number.isInteger(heuristic) ? heuristic : 4;
  for (let y = 0; y < height; y++) {
    const start = y * stride;
    let winner = firstFilter, minimum = Infinity;
    for (let filter = firstFilter; filter <= lastFilter; filter++) {
      const trial = trials[filter];
      let cost = 0;
      const histogram = heuristic === 'entropy' ? new Uint32Array(256) : null;
      for (let x = 0; x < stride; x++) {
        const left = x >= bpp ? samples[start + x - bpp] : 0;
        const up = y ? samples[start + x - stride] : 0;
        const corner = y && x >= bpp ? samples[start + x - stride - bpp] : 0;
        const byte = (samples[start + x] - prediction(filter, left, up, corner)) & 255;
        trial[x] = byte;
        if (histogram) histogram[byte]++;
        else cost += byte <= 127 ? byte : 256 - byte;
      }
      if (histogram) {
        // Shannon entropy uses only the filtered samples, excluding the filter tag.
        for (const count of histogram) if (count) {
          const probability = count / stride;
          cost -= probability * Math.log2(probability);
        }
      }
      // Strict comparison makes ties choose the lowest filter number.
      if (cost < minimum) { winner = filter; minimum = cost; }
    }
    const destination = y * (stride + 1);
    raw[destination] = winner; trials[winner].copy(raw, destination + 1);
  }
  return raw;
}
function makeChunk(name, payload) {
  const chunk = Buffer.alloc(payload.length + 12);
  chunk.writeUInt32BE(payload.length, 0); chunk.write(name, 4, 4, 'ascii'); payload.copy(chunk, 8);
  chunk.writeUInt32BE(checksum(chunk.subarray(4, chunk.length - 4)), chunk.length - 4);
  return chunk;
}
function encodeCandidate(image, reduced) {
  const { width, height } = image;
  const { type, bpp, samples, palette, transparency } = reduced;
  const raw = filterRows(samples, width, height, bpp, reduced.heuristic);
  let compressed;
  // Fixed trial order, with the earlier stream winning equal-length ties.
  for (const level of [9, 6]) for (const strategy of [0, 1, 2]) {
    const candidate = deflateSync(raw, { level, strategy });
    if (!compressed || candidate.length < compressed.length) compressed = candidate;
  }
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = type;
  const chunks = [signature, makeChunk('IHDR', header)];
  if (palette) chunks.push(makeChunk('PLTE', palette));
  if (transparency) chunks.push(makeChunk('tRNS', transparency));
  chunks.push(makeChunk('IDAT', compressed), makeChunk('IEND', Buffer.alloc(0)));
  return Buffer.concat(chunks);
}
function encode(image) {
  const reduced = reduce(image.rgba, false);
  reduced.heuristic = 'sumabs';
  let winner = encodeCandidate(image, reduced);
  const entropyReduced = { ...reduced, heuristic: 'entropy' };
  const entropyCandidate = encodeCandidate(image, entropyReduced);
  if (entropyCandidate.length < winner.length) winner = entropyCandidate;
  if (reduced.type === 3) {
    const sorted = reduce(image.rgba, true);
    sorted.heuristic = 'sumabs';
    const candidate = encodeCandidate(image, sorted);
    if (candidate.length < winner.length) winner = candidate;
    sorted.heuristic = 'entropy';
    const sortedEntropy = encodeCandidate(image, sorted);
    if (sortedEntropy.length < winner.length) winner = sortedEntropy;
  }
  // Fixed filters are additional candidates for non-grey alpha images.
  if (reduced.type === 6) {
    for (let filter = 0; filter < 5; filter++) {
      const candidate = encodeCandidate(image, { ...reduced, heuristic: filter });
      if (candidate.length < winner.length) winner = candidate;
    }
  }
  return winner;
}
const input = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const output = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const entry of readdirSync(input, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
  if (!entry.isDirectory()) continue;
  const image = decode(readFileSync(join(input, entry.name, 'image.png')));
  const destination = join(output, entry.name);
  mkdirSync(destination, { recursive: true });
  writeFileSync(join(destination, 'image.png'), encode(image));
}
