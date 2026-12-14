import { createApp } from './app.js';
import { bootCloud } from './boot.js';

// The business build (`npm run build:scrm`) marks the page <meta name="nexus-mode" content="business">: it then runs the
// multi-tenant app with Google sign-in and server sync, whatever its address. The demo build keeps "demo", and NEXUS runs
// entirely in this browser: the seeded demo, or a clean local copy with ?empty=1. ?mode=cloud switches one browser to
// the business app on any copy (for example the unbuilt files on localhost); ?mode=local switches it back.
const params = new URLSearchParams(window.location.search);
if (params.get('mode') === 'cloud') localStorage.setItem('nexus:mode', 'cloud');
if (params.get('mode') === 'local') localStorage.removeItem('nexus:mode');

const root = document.getElementById('app');
const clock = { now: () => new Date() };
const isBusinessBuild = document.querySelector('meta[name="nexus-mode"]')?.getAttribute('content') === 'business';
const isCloud = isBusinessBuild || localStorage.getItem('nexus:mode') === 'cloud';

if (isCloud) {
  bootCloud({ root, storage: localStorage, clock });
} else {
  const isCleanInstance = params.has('empty');
  createApp({
    root,
    storage: localStorage,
    clock,
    seed: !isCleanInstance,
    storageKey: isCleanInstance ? 'nexus_scrm_data' : 'nexus_data',
    demoMode: !isCleanInstance,
  }).start();
}
