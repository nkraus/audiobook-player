// The read-along page: shows the chapter, lights up each word as it is spoken, and says a tapped word on its own.
import { readPages } from './pages.js';
import { setting, saveSetting } from './store.js';

const $ = id => document.getElementById(id);
const SIZES = [18, 21, 25, 30, 36, 44], LINGER = 700; // ms a word stays lit when nothing follows it
const calm = matchMedia('(prefers-reduced-motion: reduce)');

export function makeReader({ audio, now, seek, title }) {
  const single = new Audio(), fromBook = new Audio(); // single words, and words cut from the reading
  for (const voice of [single, fromBook]) { voice.preload = 'auto'; voice.preservesPitch = true; }
  const box = $('page');
  let pages = null, turn = 0, urls = [], drawn = -1, words = [], lit = null, tapped = null, saying = null, awayUntil = 0, frame = 0, lock = null;
  const on = () => !$('read').hidden;

  function url(blob) { const made = URL.createObjectURL(blob); urls.push(made); return made; }

  function close() {
    hush();
    $('read').hidden = true;
    $('player').classList.remove('reading');
    cancelAnimationFrame(frame);
    stayAwake();
  }

  function clear() {
    turn++;
    close();
    pages = null;
    drawn = -1;
    words = [];
    lit = tapped = null;
    box.replaceChildren();
    for (const voice of [single, fromBook]) { voice.removeAttribute('src'); voice.load(); }
    urls.forEach(URL.revokeObjectURL);
    urls = [];
    $('open-read').hidden = true;
  }

  async function load(file, audioUrl, chapters) {
    const mine = ++turn;
    let found = null;
    try { found = await readPages(file); } catch (error) { console.error(error); }
    if (mine !== turn || !found || found.chapters.length !== chapters) return;
    pages = found;
    if (pages.clipTrack) single.src = url(pages.clipTrack);
    fromBook.src = audioUrl;
    $('open-read').hidden = false;
  }

  function open(chapter) {
    if (!pages) return;
    $('read').hidden = false;
    $('player').classList.add('reading');
    resize(0);
    draw(chapter);
    follow(true);
    tick();
    stayAwake();
    $('close-read').focus({ preventScroll: true });
  }

  // --- the page ---

  function draw(chapter) {
    if (!pages || !on() || chapter === drawn) return;
    hush();
    drawn = chapter;
    words = [];
    lit = tapped = null;
    pages.shownUrls ??= [];
    box.replaceChildren(...pages.chapters[chapter].blocks.map(block => {
      if (block.kind === 'break') return document.createElement('hr');
      if (block.kind === 'picture') {
        const picture = new Image();
        picture.alt = '';
        picture.src = pages.shownUrls[block.picture] ??= url(pages.pictures[block.picture]);
        return picture;
      }
      const line = document.createElement(block.kind === 'title' ? 'h2' : 'p');
      let at = 0;
      for (const [first, length, start, end, key] of block.words) {
        const node = document.createElement('span');
        node.textContent = block.text.slice(first, first + length);
        line.append(block.text.slice(at, first), node);
        at = first + length;
        node.word = { start, end, key, node };
        if (start >= 0) words.push(node.word);
      }
      line.append(block.text.slice(at));
      return line;
    }));
    box.scrollTop = 0;
    $('read-title').textContent = title(chapter);
  }

  function wordAt(ms) {
    let low = 0, high = words.length;
    while (low < high) { const middle = (low + high) >> 1; if (words[middle].start <= ms) low = middle + 1; else high = middle; }
    return words[low - 1] ?? null;
  }

  function light(word) {
    if (word === lit) return false;
    lit?.node.classList.remove('lit');
    word?.node.classList.add('lit');
    lit = word;
    return !!word;
  }

  // Keeps the spoken word on the page. After a swipe it waits a little, so the page doesn't jump away from a finger.
  function follow(jump) {
    const ms = now() * 1000, word = wordAt(ms), resting = audio.paused || jump;
    const moved = light(word && (resting || ms < word.end + LINGER) ? word : null);
    if (!lit || !(moved || jump) || (!jump && Date.now() < awayUntil)) return;
    const view = box.getBoundingClientRect(), spot = lit.node.getBoundingClientRect();
    if (!jump && spot.top >= view.top + 8 && spot.bottom <= view.top + view.height * 0.8) return;
    const line = lit.node.parentNode, above = line.previousElementSibling, picture = above?.tagName === 'IMG' ? above.getBoundingClientRect() : null;
    const top = picture && spot.bottom - picture.top < view.height * 0.95 ? picture.top - 12 : spot.top - view.height * 0.22;
    box.scrollBy({ top: top - view.top, behavior: jump || calm.matches ? 'instant' : 'smooth' });
  }

  function tick() {
    cancelAnimationFrame(frame);
    if (!on()) return;
    if (!audio.paused || saying) frame = requestAnimationFrame(tick);
    if (!audio.paused) follow();
    if (saying && !saying.voice.seeking && saying.voice.currentTime >= saying.end) hush();
  }

  // --- one word ---

  function hush() {
    if (saying) saying.voice.pause();
    saying = null;
    tapped?.node.classList.remove('tapped');
    tapped = null;
  }

  function say(word) {
    hush();
    if (!audio.paused) {
      const place = lit;
      audio.pause();
      if (place && now() * 1000 < place.end) seek(place.start / 1000); // carry on from the start of the word, not its middle
    }
    const clip = pages.clips.get(word.key);
    if (!clip && word.start < 0) return;
    const voice = clip ? single : fromBook, [start, end] = clip ?? [Math.max(0, word.start - 15), word.end + 25];
    tapped = word;
    word.node.classList.add('tapped');
    voice.defaultPlaybackRate = voice.playbackRate = Math.min(1, audio.defaultPlaybackRate);
    const mine = saying = { voice, end: end / 1000 };
    // Both in the same tap, because an iPhone only lets a tap start sound.
    voice.currentTime = start / 1000;
    voice.play().catch(error => { if (saying === mine) hush(); if (error.name !== 'AbortError') console.error(error); });
    tick();
  }

  for (const voice of [single, fromBook]) {
    voice.addEventListener('ended', () => { if (saying?.voice === voice) hush(); });
    voice.addEventListener('timeupdate', () => { if (saying?.voice === voice && !voice.seeking && voice.currentTime >= saying.end) hush(); });
  }

  // --- the rest ---

  async function stayAwake() {
    const wanted = on() && !audio.paused && !document.hidden;
    if (!wanted) { lock?.release(); lock = null; return; }
    if (lock && !lock.released) return;
    const got = await navigator.wakeLock?.request('screen').catch(() => null);
    if (on() && !audio.paused && got) lock = got; else got?.release();
  }

  function resize(by) {
    const size = Math.min(Math.max(0, setting('text-size', innerWidth > 640 ? 3 : 2) + by), SIZES.length - 1);
    if (by) saveSetting('text-size', size);
    box.style.fontSize = `${SIZES[size]}px`;
    $('smaller').disabled = size === 0;
    $('bigger').disabled = size === SIZES.length - 1;
    if (by) follow(true);
  }

  box.addEventListener('click', e => { if (e.target.word) say(e.target.word); });
  for (const event of ['touchmove', 'wheel']) box.addEventListener(event, () => { awayUntil = Date.now() + 4000; }, { passive: true });
  audio.addEventListener('play', () => { hush(); awayUntil = 0; tick(); if (on()) follow(true); stayAwake(); });
  audio.addEventListener('pause', stayAwake);
  audio.addEventListener('seeked', () => { if (on()) follow(audio.paused && !tapped); });
  document.addEventListener('visibilitychange', () => { stayAwake(); if (!document.hidden) tick(); });
  addEventListener('resize', () => { if (on()) follow(true); });
  $('close-read').onclick = () => { close(); $('open-read').focus(); };
  $('smaller').onclick = () => resize(-1);
  $('bigger').onclick = () => resize(1);

  return { load, clear, open, close, draw, on };
}
