// Reads the title, author, cover and chapters out of an M4B/M4A file.
// Only the index at the start or end of the file is loaded, never the audio.

export class NotAnAudiobook extends Error {}

const fourcc = (view, at) => String.fromCharCode(view.getUint8(at), view.getUint8(at + 1), view.getUint8(at + 2), view.getUint8(at + 3));
const read = async (file, start, end) => new DataView(await file.slice(start, end).arrayBuffer());

function* boxes(view, start = 0, end = view.byteLength) {
  for (let at = start; at + 8 <= end;) {
    let size = view.getUint32(at), head = 8;
    if (size === 1) { size = Number(view.getBigUint64(at + 8)); head = 16; }
    if (size === 0) size = end - at;
    if (size < head || at + size > end) return;
    yield { type: fourcc(view, at + 4), start: at + head, end: at + size };
    at += size;
  }
}

function find(view, box, ...path) {
  for (const type of path) {
    box = [...boxes(view, box.start, box.end)].find(b => b.type === type);
    if (!box) return null;
  }
  return box;
}

async function loadIndex(file) {
  let at = 0, first = true, index = null;
  while (at + 8 <= file.size) {
    const head = await read(file, at, at + 16);
    let size = head.getUint32(0);
    const type = fourcc(head, 4);
    if (first && type !== 'ftyp') break;
    first = false;
    if (size === 1 && head.byteLength === 16) size = Number(head.getBigUint64(8));
    if (size === 0) size = file.size - at;
    if (size < 8) break;
    if (at + size > file.size) throw new NotAnAudiobook('This file is incomplete. Send it to the iPhone again.');
    if (type === 'moov') index = [at, at + size];
    at += size;
  }
  if (index) return read(file, ...index);
  throw new NotAnAudiobook(first ? "That file isn't an M4B or M4A audiobook." : 'This file is incomplete. Send it to the iPhone again.');
}

function decode(bytes) {
  const utf16 = bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le' : 'utf-8';
  return new TextDecoder(utf16).decode(bytes).replace(/\0+$/, '').trim();
}

const bytesOf = (view, start, end) => new Uint8Array(view.buffer, view.byteOffset + start, end - start);

function clock(view, box) { // mvhd and mdhd share this layout
  const long = view.getUint8(box.start) === 1;
  const at = box.start + (long ? 20 : 12);
  return { scale: view.getUint32(at), duration: long ? Number(view.getBigUint64(at + 4)) : view.getUint32(at + 4) };
}

// QuickTime style: a text track whose samples are the chapter names.
async function trackChapters(file, view, moov) {
  const tracks = [...boxes(view, moov.start, moov.end)].filter(b => b.type === 'trak');
  const wanted = new Set();
  for (const trak of tracks) {
    const chap = find(view, trak, 'tref', 'chap');
    for (let at = chap?.start; at + 4 <= chap?.end; at += 4) wanted.add(view.getUint32(at));
  }
  for (const trak of tracks) {
    const tkhd = find(view, trak, 'tkhd'), mdhd = find(view, trak, 'mdia', 'mdhd'), stbl = find(view, trak, 'mdia', 'minf', 'stbl');
    const hdlr = find(view, trak, 'mdia', 'hdlr');
    if (!tkhd || !mdhd || !stbl || !hdlr) continue;
    if (!wanted.has(view.getUint32(tkhd.start + (view.getUint8(tkhd.start) === 1 ? 20 : 12)))) continue;
    if (!['text', 'sbtl'].includes(fourcc(view, hdlr.start + 8))) continue;
    const stts = find(view, stbl, 'stts'), stsz = find(view, stbl, 'stsz'), stsc = find(view, stbl, 'stsc');
    const stco = find(view, stbl, 'stco'), co64 = find(view, stbl, 'co64'), offsets = stco || co64;
    if (!stts || !stsz || !stsc || !offsets) continue;

    const { scale } = clock(view, mdhd), starts = [];
    for (let i = 0, t = 0, n = view.getUint32(stts.start + 4); i < n; i++) {
      const count = view.getUint32(stts.start + 8 + i * 8), step = view.getUint32(stts.start + 12 + i * 8);
      for (let k = 0; k < count; k++, t += step) starts.push(t / scale);
    }
    const same = view.getUint32(stsz.start + 4), total = view.getUint32(stsz.start + 8);
    const chunks = view.getUint32(offsets.start + 4), runs = view.getUint32(stsc.start + 4);
    const chapters = [];
    for (let chunk = 0, run = 0, sample = 0; chunk < chunks && sample < total; chunk++) {
      while (run + 1 < runs && view.getUint32(stsc.start + 8 + (run + 1) * 12) <= chunk + 1) run++;
      let at = stco ? view.getUint32(stco.start + 8 + chunk * 4) : Number(view.getBigUint64(co64.start + 8 + chunk * 8));
      for (let k = view.getUint32(stsc.start + 12 + run * 12); k > 0 && sample < total; k--, sample++) {
        const size = same || view.getUint32(stsz.start + 12 + sample * 4);
        if (size >= 2) {
          const data = await read(file, at, at + size);
          if (data.byteLength >= 2) chapters.push({ title: decode(bytesOf(data, 2, Math.min(data.byteLength, 2 + data.getUint16(0)))), start: starts[sample] ?? 0 });
        }
        at += size;
      }
    }
    if (chapters.length) return chapters;
  }
  return [];
}

// Nero style: a plain list in the file's user data. Holds at most 255 chapters.
function listChapters(view, moov) {
  const chpl = find(view, moov, 'udta', 'chpl');
  if (!chpl) return [];
  const chapters = [];
  let at = chpl.start + (view.getUint8(chpl.start) === 1 ? 9 : 5);
  for (let n = view.getUint8(at - 1); n > 0 && at + 9 <= chpl.end; n--) {
    const start = Number(view.getBigUint64(at)) / 1e7, length = view.getUint8(at + 8);
    chapters.push({ title: decode(bytesOf(view, at + 9, Math.min(at + 9 + length, chpl.end))), start });
    at += 9 + length;
  }
  return chapters;
}

export async function readAudiobook(file) {
  const view = await loadIndex(file);
  const moov = [...boxes(view)][0];
  const mvhd = find(view, moov, 'mvhd');
  if (!mvhd) throw new NotAnAudiobook("That file isn't an M4B or M4A audiobook.");
  const { scale, duration: ticks } = clock(view, mvhd), duration = ticks / scale;

  const tags = {}, meta = find(view, moov, 'udta', 'meta');
  const ilst = meta && find(view, { start: meta.start + 4, end: meta.end }, 'ilst');
  if (ilst) for (const item of boxes(view, ilst.start, ilst.end)) {
    const data = find(view, item, 'data');
    if (data && data.start + 8 <= data.end) tags[item.type] ??= { kind: view.getUint32(data.start), bytes: bytesOf(view, data.start + 8, data.end) };
  }
  const text = key => tags[key] ? decode(tags[key].bytes) : '';
  const art = tags.covr;

  let chapters = await trackChapters(file, view, moov);
  if (!chapters.length) chapters = listChapters(view, moov);
  chapters = chapters.filter(c => c.start < duration).sort((a, b) => a.start - b.start);
  if (!chapters.length) chapters = [{ title: '', start: 0 }];
  chapters[0].start = 0;
  chapters = chapters.map((c, i) => ({ title: c.title || (chapters.length === 1 ? 'Whole book' : `Part ${i + 1}`), start: c.start, end: chapters[i + 1]?.start ?? duration }))
    .filter(c => c.end > c.start);

  return {
    title: text('©alb') || text('©nam') || file.name.replace(/\.[^.]+$/, ''),
    author: text('aART') || text('©ART'),
    duration, chapters,
    cover: art ? { type: art.kind === 14 ? 'image/png' : 'image/jpeg', data: art.bytes.slice().buffer } : null,
  };
}
