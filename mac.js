// Talks to Audiobook Maker on the owner's Mac, over their private Tailscale network.
// The Mac's address is typed in once and kept on this phone. It is never part of this site.
import { setting, saveSetting } from './store.js';

const PIECE_TRIES = 6;
const wait = ms => new Promise(done => setTimeout(done, ms));
const inView = () => document.hidden ? new Promise(done => document.addEventListener('visibilitychange', done, { once: true })) : null;

export const macAddress = () => setting('mac', '');
export const forgetMac = () => saveSetting('mac', '');

export class Unreachable extends Error {
  constructor() { super("Can't reach your Mac. Check that Tailscale is on, on this iPhone and on the Mac, and that the Mac is awake."); }
}

async function ask(path, options = {}, address = macAddress()) {
  let answer;
  try { answer = await fetch(`https://${address}/api${path}`, { cache: 'no-store', ...options }); } catch (error) {
    if (options.signal?.aborted) throw error;
    throw new Unreachable();
  }
  if (!answer.ok) throw Object.assign(new Error((await answer.json().catch(() => ({}))).message || 'The Mac gave an answer the player doesn\'t understand.'), { status: answer.status });
  return answer;
}

export async function connect(typed) {
  const address = typed.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)*\.ts\.net(:\d+)?$/.test(address)) throw new Error('That address should look like my-mac.example.ts.net:8443.');
  await ask('/jobs', { signal: AbortSignal.timeout(15000) }, address).catch(error => { throw error.name === 'TimeoutError' ? new Unreachable() : error; });
  saveSetting('mac', address);
}

export const jobs = async () => {
  try { return (await (await ask('/jobs', { signal: AbortSignal.timeout(15000) })).json()).jobs; } catch (error) {
    throw error.name === 'TimeoutError' ? new Unreachable() : error;
  }
};
export const send = file => ask(`/jobs?name=${encodeURIComponent(file.name)}`, { method: 'POST', body: file, headers: { 'Content-Type': 'application/epub+zip' } });
export const drop = id => ask(`/jobs/${id}`, { method: 'DELETE' });

// Stands in for a File: the import reads it piece by piece, and each piece comes from the Mac.
// A piece that fails is asked for again, so a short loss of signal or a locked screen doesn't end the import.
export function remoteBook(job, signal) {
  const path = `/jobs/${job.id}/audio?v=${encodeURIComponent(job.version)}`;
  return {
    name: `${job.title}.m4b`, size: job.size,
    slice: (start, end) => ({
      async arrayBuffer() {
        end = Math.min(end, job.size);
        if (end <= start) return new ArrayBuffer(0);
        for (let attempt = 1; ; attempt++) {
          signal.throwIfAborted();
          await inView();
          try {
            const answer = await ask(path, { headers: { Range: `bytes=${start}-${end - 1}` }, signal });
            const data = await answer.arrayBuffer();
            if (answer.status === 206 && data.byteLength === end - start) return data;
            throw new Unreachable();
          } catch (error) {
            if (signal.aborted || error.status || attempt === PIECE_TRIES) throw error;
            await wait(1000 * attempt);
          }
        }
      },
    }),
  };
}
