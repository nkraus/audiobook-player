# Audiobook Player

A web app that plays chapterized M4B audiobooks from an iPhone's Home Screen, offline. Needs iOS 26 or later.

It is plain static files with no build step. Serve this folder from any HTTPS address (GitHub Pages, Netlify and so on).
Books made by the current Audiobook Maker also carry their own pages: **Read along** shows the text and pictures, lights up each word as it is spoken, and says a tapped word on its own (`pages.js` reads them from the file, `reader.js` shows them).
Audiobooks are imported on the phone and stay there. The player can also send an EPUB to Audiobook Maker on your own Mac over Tailscale and collect the finished audiobook (`mac.js`). The Mac's address is typed in on the phone, so never put it in this repository. Never put an audiobook in this folder.

When you change a file, raise the number in `CACHE` in `sw.js`, or phones keep the old version. The update shows the second time the app is opened.
