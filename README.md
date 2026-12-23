# Audiobook Player

A web app that plays chapterized M4B audiobooks from an iPhone's Home Screen, offline. Needs iOS 26 or later.

It is plain static files with no build step. Serve this folder from any HTTPS address (GitHub Pages, Netlify and so on).
Audiobooks are imported on the phone and stay there. Never put an audiobook in this folder.

When you change a file, raise the number in `CACHE` in `sw.js`, or phones keep the old version. The update shows the second time the app is opened.
