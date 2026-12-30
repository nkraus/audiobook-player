import { readAudiobook, NotAnAudiobook } from './m4b.js';
import { allBooks, audioOf, addBook, removeBook, sweep, positionOf, savePosition, setting, saveSetting } from './store.js';
import { macAddress, connect, forgetMac, jobs, send, drop, remoteBook } from './mac.js';
import { makeReader } from './reader.js';

const $ = id => document.getElementById(id);
const audio = $('audio');
let books = [], book = null, chapter = -1, wanted = null, dragging = false, editing = false;
let sleepAt = null, sleepChapter = null, importing = null, savedAt = 0, toastTimer, urls = [], audioUrl = null, artUrl = null, opening = 0;

const time = s => {
  s = Math.max(0, Math.floor(s));
  const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, sec = String(s % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${sec}` : `${m}:${sec}`;
};
const long = s => {
  const minutes = Math.max(0, Math.round(s / 60)), h = Math.floor(minutes / 60), m = minutes % 60;
  return h ? `${h} h ${m} min` : `${m} min`;
};
const make = (tag, props = {}, ...children) => {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
};
const now = () => wanted ?? audio.currentTime;
const chapterAt = s => Math.max(0, book.chapters.findLastIndex(c => c.start <= s + 0.05));

function show(id) {
  for (const view of ['setup', 'library', 'player']) $(view).hidden = view !== id;
  if (id === 'library') { tint(null); drawLibrary(); }
  checkMac();
}

function tell(message) { $('notice').textContent = message || ''; $('notice').hidden = !message; }

function toast(text, undo) {
  clearTimeout(toastTimer);
  $('toast-text').textContent = text;
  $('toast-undo').onclick = () => { $('toast').hidden = true; undo(); };
  $('toast').hidden = false;
  toastTimer = setTimeout(() => { $('toast').hidden = true; }, 6000);
}

// --- library ---

function drawLibrary() {
  urls.forEach(URL.revokeObjectURL);
  urls = [];
  $('empty').hidden = books.length > 0;
  $('edit').hidden = !books.length;
  $('edit').textContent = editing ? 'Done' : 'Edit';
  $('edit').setAttribute('aria-pressed', editing);
  $('books').replaceChildren(...books.toSorted((a, b) => (b.opened || b.added) - (a.opened || a.added)).map(b => {
    const at = positionOf(b.id), left = b.duration - at;
    const state = b.id === book?.id && !audio.paused ? 'Playing now' : at < 1 ? long(b.duration) : left < 30 ? 'Finished' : `${long(left)} left`;
    const art = make(b.cover ? 'img' : 'span', { className: 'art' });
    if (b.cover) { art.alt = ''; art.src = URL.createObjectURL(new Blob([b.cover.data], { type: b.cover.type })); urls.push(art.src); }
    const words = make('span', {}, make('b', { textContent: b.title }), make('span', { textContent: b.author }), make('span', { className: 'state', textContent: state }));
    const row = make('li', {}, make('button', { className: 'book', onclick: () => open(b, true) }, art, words));
    if (editing) {
      const remove = make('button', { className: 'remove', textContent: 'Remove' });
      remove.setAttribute('aria-label', `Remove ${b.title}`);
      remove.onclick = async () => {
        if (!remove.dataset.sure) { remove.dataset.sure = 1; remove.textContent = 'Really remove?'; remove.setAttribute('aria-label', `Really remove ${b.title}?`); return; }
        if (book?.id === b.id) unload();
        await removeBook(b.id);
        books = books.filter(x => x.id !== b.id);
        editing = editing && books.length > 0;
        drawLibrary();
      };
      row.append(remove);
    }
    return row;
  }));
  drawSpace();
}

async function drawSpace() {
  const { quota = 0, usage = 0 } = await navigator.storage?.estimate?.() ?? {};
  $('space').textContent = quota ? `Books stay on this device. About ${((quota - usage) / 1e9).toFixed(0)} GB free for more.` : 'Books stay on this device.';
}

const idFor = async info => {
  const text = new TextEncoder().encode([info.title, info.author, Math.round(info.duration)].join('\n'));
  return [...new Uint8Array(await crypto.subtle.digest('SHA-256', text))].slice(0, 12).map(b => b.toString(16).padStart(2, '0')).join('');
};

async function importFile(file, stopper = new AbortController()) {
  importing = stopper;
  let id, lock, worked = false;
  const { signal } = importing;
  tell('');
  $('file').disabled = true;
  drawMac();
  $('importing').hidden = false;
  $('import-bar').value = 0;
  $('import-text').textContent = `Reading ${file.name}`;
  try {
    lock = await navigator.wakeLock?.request('screen').catch(() => null); // iOS pauses the copy if the screen locks
    const info = await readAudiobook(file);
    const space = await navigator.storage.estimate();
    if (space.quota - space.usage < file.size * 1.05) throw new Error(`There isn't enough free space. This book needs ${(file.size / 1e6).toFixed(0)} MB.`);
    await navigator.storage.persist?.();
    id = await idFor(info);
    if (books.some(b => b.id === id)) {
      if (book?.id === id) unload();
      await removeBook(id);
      books = books.filter(b => b.id !== id);
    }
    $('import-text').textContent = `Importing ${info.title}. Keep this screen open.`;
    const added = { ...info, id, added: Date.now(), size: file.size };
    await addBook(added, file, p => { $('import-bar').value = p; }, signal);
    books.push(added);
    worked = true;
  } catch (error) {
    if (id) await removeBook(id).catch(() => {});
    if (!signal.aborted) {
      console.error(error);
      tell(error instanceof NotAnAudiobook ? error.message : error.name === 'QuotaExceededError' ? "There isn't enough free space on this device." : `The import didn't work. ${error.message}`);
    }
  } finally {
    lock?.release();
    importing = null;
    $('file').disabled = false;
    $('importing').hidden = true;
    drawLibrary();
    drawMac();
  }
  return worked;
}

// --- books the Mac is making ---

let macBooks = [], macTimer, macTurn = 0, sending = false;
const macBusy = state => ['waiting', 'working', 'binding'].includes(state);

function tellMac(message) { $('mac-notice').textContent = message || ''; $('mac-notice').hidden = !message; }

function jobState(job) {
  if (job.state === 'waiting') return 'Waiting for the book before it';
  if (job.state === 'binding') return 'Putting the chapters together';
  if (job.state === 'problem') return job.message;
  if (job.state === 'done') {
    const left = job.missing ? `, ${job.missing} ${job.missing === 1 ? 'passage' : 'passages'} left out` : '';
    return `Ready, ${long(job.seconds)}${left}`;
  }
  if (!job.done) return 'Getting your voice ready';
  return job.left == null ? 'Working out how long this will take' : `About ${long(job.left)} to go`;
}

function drawMac() {
  const on = !!macAddress();
  $('convert').hidden = $('mac-forget').hidden = !on;
  $('mac-start').hidden = on;
  if (on) $('mac-setup').hidden = true;
  $('epub').disabled = sending;
  $('convert-text').textContent = sending ? 'Sending to your Mac…' : 'Convert an EPUB';
  $('jobs').replaceChildren(...macBooks.map(job => {
    const words = make('div', { className: 'job' }, make('b', { textContent: job.title }), make('span', { textContent: job.author || '' }), make('span', { className: 'state', textContent: jobState(job) }));
    if (job.state === 'working' && job.total) {
      const bar = make('progress', { max: job.total, value: job.done });
      bar.setAttribute('aria-label', `Progress of ${job.title}`);
      words.append(bar);
    }
    const row = make('li', {}, words);
    if (job.state === 'done') row.append(make('button', { className: 'quiet', textContent: 'Add to library', disabled: !!importing, onclick: () => collect(job) }));
    else {
      const label = macBusy(job.state) ? 'Stop' : 'Dismiss', button = make('button', { className: 'remove', textContent: label });
      button.setAttribute('aria-label', `${label} ${job.title}`);
      button.onclick = async () => {
        if (label === 'Stop' && !button.dataset.sure) { button.dataset.sure = 1; button.textContent = 'Really stop?'; holdMac(); return; }
        button.disabled = true;
        await drop(job.id).catch(error => tellMac(error.message));
        checkMac();
      };
      row.append(button);
    }
    return row;
  }));
}

// Redrawing would undo a half-pressed "Really stop?", so leave it alone for a moment.
function holdMac() { macTurn++; clearTimeout(macTimer); macTimer = setTimeout(checkMac, 5000); }

async function checkMac() {
  clearTimeout(macTimer);
  const turn = ++macTurn;
  drawMac();
  if (!macAddress() || $('library').hidden || document.hidden) return;
  try {
    const found = await jobs();
    if (turn !== macTurn) return;
    macBooks = found;
    tellMac('');
  } catch (error) {
    if (turn !== macTurn) return;
    tellMac(error.message);
  }
  drawMac();
  if (macBooks.some(job => macBusy(job.state)) || !$('mac-notice').hidden) macTimer = setTimeout(checkMac, 5000);
}

async function convert(file) {
  if (!/\.epub$/i.test(file.name)) return tellMac("That isn't an EPUB. Pick a file that ends in .epub.");
  sending = true;
  macTurn++;
  clearTimeout(macTimer);
  tellMac('');
  drawMac();
  let trouble = '';
  try { await send(file); } catch (error) { trouble = error.message; }
  sending = false;
  await checkMac();
  if (trouble) tellMac(trouble);
}

async function collect(job) {
  if (importing) return;
  const stopper = new AbortController();
  $('importing').scrollIntoView({ block: 'center' });
  // The Mac's list only holds books that still have to be collected. The file itself stays on the Mac.
  if (await importFile(remoteBook(job, stopper.signal), stopper)) await drop(job.id).catch(console.error);
  checkMac();
}

// --- player ---

function unload() {
  if (book) savePosition(book.id, now());
  audio.pause();
  reader.clear();
  book = null;
  audio.removeAttribute('src');
  audio.load();
  if (audioUrl) URL.revokeObjectURL(audioUrl);
  if (artUrl) URL.revokeObjectURL(artUrl);
  audioUrl = artUrl = wanted = null;
}

async function open(b, andPlay) {
  const turn = ++opening;
  if (book?.id !== b.id) {
    let file;
    try { file = await audioOf(b.id); } catch (error) {
      console.error(error);
      return tell(`The audio for "${b.title}" is gone from this device. Import the file again and you'll carry on where you stopped.`);
    }
    if (turn !== opening) return;
    unload();
    book = b;
    chapter = -1;
    setSleep('');
    wanted = Math.min(positionOf(b.id), b.duration - 1);
    if (positionOf(b.id) > b.duration - 30) wanted = 0;
    audioUrl = URL.createObjectURL(file);
    artUrl = b.cover ? URL.createObjectURL(new Blob([b.cover.data], { type: b.cover.type })) : null;
    audio.src = audioUrl;
    b.opened = Date.now();
    saveSetting('opened', { ...setting('opened', {}), [b.id]: b.opened });
    drawBook();
    reader.load(file, audioUrl, b.chapters.length);
    if (andPlay) play();
  }
  tell('');
  show('player');
  tint(book.cover && $('cover'));
  update(true);
}

function drawBook() {
  $('book-title').textContent = [book.title, book.author].filter(Boolean).join(', ');
  $('cover').src = artUrl ?? 'icon-512.png';
  $('strip').replaceChildren(...book.chapters.map(c => { const i = make('i'); i.style.flexGrow = c.end - c.start; return i; }));
  $('chapter-list').replaceChildren(...book.chapters.map((c, i) => make('li', {}, make('button', {
    onclick: () => { list(false); jump(c.start, c.title); play(); },
  }, c.title, make('span', { textContent: time(c.end - c.start) })))));
}

// The page takes its colour from the cover, darkened until white text is easy to read on it.
function tint(image) {
  const paint = colour => {
    document.documentElement.style.setProperty('--ground', colour);
    document.querySelector('meta[name=theme-color]').content = colour;
  };
  if (!image) return paint('#10363d');
  if (!image.complete || !image.naturalWidth) { image.onload = () => { if (!$('player').hidden) tint(image); }; return; }
  const canvas = make('canvas', { width: 24, height: 24 }), c = canvas.getContext('2d', { willReadFrequently: true });
  c.drawImage(image, 0, 0, 24, 24);
  const px = c.getImageData(0, 0, 24, 24).data, bins = Array.from({ length: 12 }, () => [0, 0, 0]);
  for (let i = 0; i < px.length; i += 4) {
    const [r, g, b] = [px[i], px[i + 1], px[i + 2]], max = Math.max(r, g, b), d = max - Math.min(r, g, b);
    if (d < 24) continue;
    const hue = 60 * (max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4);
    const bin = bins[Math.floor(hue / 30) % 12], a = hue * Math.PI / 180;
    bin[0] += d; bin[1] += d * Math.cos(a); bin[2] += d * Math.sin(a);
  }
  const best = bins.reduce((a, b) => b[0] > a[0] ? b : a);
  paint(best[0] < 1500 ? 'hsl(200 8% 15%)' : `hsl(${Math.round((Math.atan2(best[2], best[1]) * 180 / Math.PI + 360) % 360)} 48% 16%)`);
}

const play = () => audio.play().catch(error => { if (error.name !== 'AbortError') console.error(error); });
const toggle = () => audio.paused ? play() : audio.pause();

function seek(seconds) {
  if (!book) return;
  const to = Math.min(Math.max(0, seconds), book.duration - 0.5);
  if (audio.readyState >= 1) { audio.currentTime = to; wanted = null; } else wanted = to;
  if (sleepChapter !== null) sleepChapter = chapterAt(to);
  savePosition(book.id, to);
  update(true);
}

function jump(seconds, name) {
  const from = now(), id = book.id;
  seek(seconds);
  toast(`Now at ${name}`, () => { if (book?.id === id) seek(from); });
}

function step(by) {
  const at = now(), i = chapterAt(at), c = book.chapters;
  const to = by < 0 && (at - c[i].start > 4 || i === 0) ? i : i + by;
  if (c[to]) jump(c[to].start, c[to].title);
}

function setSleep(value) {
  $('sleep').value = value;
  $('sleep').options[0].textContent = 'Off';
  sleepAt = Number(value) ? Date.now() + value * 60000 : null;
  sleepChapter = value === 'chapter' ? chapterAt(now()) : null;
}

function checkSleep(at) {
  const over = sleepAt !== null ? Date.now() >= sleepAt : sleepChapter !== null && at >= book.chapters[sleepChapter].end - 0.3;
  if (!over || audio.paused) return;
  audio.pause();
  setSleep('');
}

function update(force) {
  if (!book) return;
  const at = now(), i = chapterAt(at), c = book.chapters[i], rate = audio.defaultPlaybackRate, span = c.end - c.start;
  if (i !== chapter || force) {
    const moved = i !== chapter;
    chapter = i;
    $('chapter-title').textContent = c.title;
    $('seek').max = Math.floor(span);
    [...$('strip').children].forEach((s, k) => { s.className = k === i ? 'on' : ''; s.style.setProperty('--p', k < i ? '100%' : '0%'); });
    [...$('chapter-list').children].forEach((li, k) => {
      li.firstChild.className = k < i ? 'done' : '';
      if (k === i) li.firstChild.setAttribute('aria-current', 'true'); else li.firstChild.removeAttribute('aria-current');
    });
    if (moved) showCurrent();
    $('next').disabled = $('read-next').disabled = i === book.chapters.length - 1;
    reader.draw(i);
    lockScreen(c);
  }
  const inside = Math.min(Math.max(0, at - c.start), span);
  if (!dragging) { $('seek').value = inside; drawSeek(inside, span); }
  $('strip').children[i].style.setProperty('--p', `${inside / span * 100}%`);
  $('whole-text').textContent = `Chapter ${i + 1} of ${book.chapters.length}, ${long((book.duration - at) / rate)} left in the book`;
  if (force) lockPosition(inside, span);
}

function drawSeek(inside, span) {
  $('seek').style.setProperty('--p', `${inside / span * 100}%`);
  $('seek').setAttribute('aria-valuetext', `${time(inside)} of ${time(span)}`);
  $('elapsed').textContent = time(inside);
  $('remaining').textContent = `-${time(span - inside)}`;
}

function showCurrent() {
  const row = $('chapter-list').children[chapter], box = $('chapters');
  if (row) box.scrollTop = row.offsetTop - box.offsetTop - box.clientHeight / 3;
}

function list(on) {
  $('player').classList.toggle('list', on);
  $('open-chapters').setAttribute('aria-expanded', on);
  if (on) { $('toast').hidden = true; showCurrent(); $('close-chapters').focus(); }
}

// --- lock screen, Control Center, headphones ---

const reader = makeReader({ audio, now, seek, title: i => book.chapters[i].title });
const session = navigator.mediaSession;

function lockScreen(c) {
  if (!session) return;
  session.metadata = new MediaMetadata({
    title: c.title, artist: book.title, album: book.author,
    artwork: artUrl ? [{ src: artUrl, sizes: '512x512', type: book.cover.type }] : [{ src: new URL('icon-512.png', location).href, sizes: '512x512', type: 'image/png' }],
  });
}

function lockPosition(position, duration) {
  try { session?.setPositionState({ duration, position: Math.min(position, duration), playbackRate: audio.defaultPlaybackRate }); } catch { /* optional */ }
}

// Chapter buttons are left out on purpose: iOS would show them in place of the 15 and 30 second skips.
for (const [action, handler] of Object.entries({
  play, pause: () => audio.pause(),
  seekbackward: () => seek(now() - 15), seekforward: () => seek(now() + 30),
  seekto: e => { if (book) seek(book.chapters[chapter].start + e.seekTime); },
})) try { session?.setActionHandler(action, handler); } catch { /* not on this browser */ }

// --- events ---

audio.addEventListener('loadedmetadata', () => { if (wanted !== null) { audio.currentTime = wanted; wanted = null; } update(true); });
audio.addEventListener('timeupdate', () => {
  if (!book || wanted !== null) return;
  update();
  checkSleep(audio.currentTime);
  if (Date.now() - savedAt > 4000 && !audio.paused) { savedAt = Date.now(); savePosition(book.id, audio.currentTime); }
});
for (const event of ['play', 'pause', 'ended']) audio.addEventListener(event, () => {
  $('player').classList.toggle('playing', !audio.paused);
  for (const id of ['play', 'read-play']) $(id).setAttribute('aria-label', audio.paused ? 'Play' : 'Pause');
  if (session) session.playbackState = audio.paused ? 'paused' : 'playing';
  if (book && wanted === null) { savePosition(book.id, audio.currentTime); update(true); }
});
audio.addEventListener('error', () => {
  if (!book || !audio.error) return;
  console.error(audio.error);
  const { title } = book;
  unload();
  show('library');
  tell(`"${title}" won't play. Close the app and open it again. If that doesn't help, import the file again and you'll carry on where you stopped.`);
});
const keep = () => { if (book) savePosition(book.id, now()); };
addEventListener('pagehide', keep);
addEventListener('resize', () => { if (book) showCurrent(); }); // unfolding the phone changes the layout
document.addEventListener('visibilitychange', () => { if (document.hidden) keep(); else update(true); checkMac(); });

$('play').onclick = $('read-play').onclick = toggle;
$('rewind').onclick = () => seek(now() - 15);
$('forward').onclick = () => seek(now() + 30);
$('prev').onclick = $('read-prev').onclick = () => step(-1);
$('next').onclick = $('read-next').onclick = () => step(1);
$('seek').oninput = () => { dragging = true; drawSeek(+$('seek').value, +$('seek').max); };
$('seek').onchange = () => { dragging = false; const c = book.chapters[chapter]; jump(c.start + +$('seek').value, time(+$('seek').value)); };
$('speed').onchange = () => { audio.defaultPlaybackRate = audio.playbackRate = +$('speed').value; saveSetting('speed', $('speed').value); update(true); };
$('sleep').onchange = () => setSleep($('sleep').value);
$('back').onclick = () => { keep(); reader.close(); show('library'); };
$('open-read').onclick = () => reader.open(chapterAt(now()));
$('open-chapters').onclick = () => list(true);
$('close-chapters').onclick = () => { list(false); $('open-chapters').focus(); };
$('edit').onclick = () => { editing = !editing; drawLibrary(); };
$('file').onchange = () => { const [file] = $('file').files; $('file').value = ''; if (file) importFile(file); };
$('epub').onchange = () => { const [file] = $('epub').files; $('epub').value = ''; if (file) convert(file); };
$('mac-start').onclick = () => {
  const open = $('mac-setup').hidden;
  $('mac-setup').hidden = !open;
  $('mac-start').setAttribute('aria-expanded', open);
  if (open) { $('mac-setup').scrollIntoView({ block: 'nearest' }); $('mac-address').focus(); }
};
$('mac-connect').onclick = async () => {
  $('mac-connect').disabled = true;
  tellMac('');
  try { await connect($('mac-address').value); checkMac(); } catch (error) { tellMac(error.message); }
  $('mac-connect').disabled = false;
};
$('mac-address').onkeydown = e => { if (e.key === 'Enter') $('mac-connect').click(); };
$('mac-forget').onclick = () => { forgetMac(); macBooks = []; tellMac(''); checkMac(); };
$('import-cancel').onclick = () => importing?.abort(new Error('cancelled'));
$('skip-setup').onclick = () => { saveSetting('in-safari', true); show('library'); };
document.addEventListener('keydown', e => {
  if ($('player').hidden || /SELECT|INPUT/.test(e.target.tagName) || e.metaKey || e.ctrlKey || e.altKey) return;
  if (e.key === ' ' && e.target.tagName !== 'BUTTON') { e.preventDefault(); toggle(); }
  if (e.key === 'ArrowLeft') seek(now() - 15);
  if (e.key === 'ArrowRight') seek(now() + 30);
  if (e.key === 'Escape') { list(false); reader.close(); }
});

// --- start ---

const speed = String(setting('speed', '1'));
if ([...$('speed').options].some(o => o.value === speed)) $('speed').value = speed;
audio.defaultPlaybackRate = audio.playbackRate = +$('speed').value;
audio.preservesPitch = true;

const installed = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
navigator.serviceWorker?.register('sw.js').catch(console.error);
try {
  books = await allBooks();
  const opened = setting('opened', {});
  for (const b of books) b.opened = opened[b.id];
  sweep(books).catch(console.error);
} catch (error) {
  console.error(error);
  tell("This browser won't let the player store books. Private Browsing does this, so open it from your Home Screen instead.");
}
show('standalone' in navigator && !installed && !books.length && !setting('in-safari') ? 'setup' : 'library');
