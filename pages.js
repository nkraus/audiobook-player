// Reads the book's own pages out of an M4B made by Audiobook Maker: the text, when each word is spoken,
// the pictures, and single words to hear on their own. Other audiobooks don't have them.

const BOX = '6e0b6f0c3a524d0e9a557265616477c1';
const hex = view => Array.from({ length: 16 }, (_, i) => view.getUint8(i).toString(16).padStart(2, '0')).join('');
const read = async (file, start, end) => new DataView(await file.slice(start, end).arrayBuffer());

export async function readPages(file) {
  for (let at = 0; at + 8 <= file.size;) {
    const head = await read(file, at, at + 28);
    let size = head.getUint32(0), body = 8;
    if (size === 1) { size = Number(head.getBigUint64(8)); body = 16; }
    if (size === 0) size = file.size - at;
    if (size < body) return null;
    if (body === 8 && size >= 28 && head.getUint32(4) === 0x75756964 /* uuid */ && hex(new DataView(head.buffer, 8)) === BOX) {
      const length = head.getUint32(24), start = at + 28;
      const about = await new Response(file.slice(start, start + length).stream().pipeThrough(new DecompressionStream('gzip'))).json();
      if (about.version !== 1) return null;
      const piece = ([from, bytes], type) => file.slice(start + length + from, start + length + from + bytes, type);
      return {
        chapters: about.chapters, clips: new Map(Object.entries(about.clips)),
        pictures: about.pictures.map(p => piece(p, 'image/jpeg')),
        clipTrack: about.clipTrack && piece(about.clipTrack, 'audio/mp4'),
      };
    }
    at += size;
  }
  return null;
}
