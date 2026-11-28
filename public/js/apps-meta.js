// App identity: every app gets its own colour pair and a one-line description, used by the Nexus navigation,
// the app launcher, Home and the Nebulix OS desktop. Colours are fixed per app (not per theme) so each app is
// recognisable at a glance. 16.11: every app of the navigation and of the desktop has an entry (before, about fifty fell
// back to one shared lavender tile — or to grey on the desktop) and no first colour is grey or near-black any more.
import { h } from './util.js';
import { icon } from './icons.js';

export const APP_META = {
  home: ['#6366f1', '#8b5cf6', 'Your command centre'], live: ['#ef4444', '#f97316', 'Everything happening now'], season: ['#f59e0b', '#ef4444', 'Free monthly reward track'], browse: ['#0ea5e9', '#2563eb', 'Private, unblocked browsing'],
  // Learn
  study: ['#2563eb', '#7c3aed', 'Notes, flashcards and exams'], 'study/cards': ['#0891b2', '#2563eb', 'Spaced-repetition flashcards'], 'study/tutor': ['#7c3aed', '#db2777', 'A step-by-step AI teacher'],
  'study/live': ['#dc2626', '#f59e0b', 'Study together, live'], ref: ['#0284c7', '#16a34a', 'Maths, tables and utilities'],
  // Social
  echo: ['#3b82f6', '#06b6d4', 'Posts and trends'], clips: ['#ec4899', '#f43f5e', 'Short vertical videos'], tv: ['#dc2626', '#7c3aed', 'Videos and channels'], lens: ['#f472b6', '#a855f7', 'Photos, filters and stories'],
  forum: ['#f97316', '#eab308', 'Communities and threads'], chat: ['#8b5cf6', '#6366f1', 'Servers, channels and roles'], dm: ['#22c55e', '#14b8a6', 'Encrypted private messages'], clans: ['#be185d', '#7c3aed', 'Clan bank and Clan War'],
  squads: ['#0d9488', '#22c55e', 'Find teammates now'], events: ['#2563eb', '#7c3aed', 'Game nights and RSVPs'], recruit: ['#dc2626', '#db2777', 'Teams and players wanted'],
  // Play
  games: ['#7c3aed', '#ec4899', 'Every game in one hub'], discover: ['#0d9488', '#2563eb', 'Free games and store deals'], arena: ['#7c3aed', '#0e7490', 'Battle royale, 5 vs 5 and duels'],
  fusion: ['#9333ea', '#f59e0b', 'Combine elements, discover new ones'], dash: ['#ec4899', '#8b5cf6', 'A rhythm runner'], ranked: ['#b91c1c', '#f59e0b', 'Ranked, seasons and duels'],
  gtools: ['#16a34a', '#0891b2', 'Sensitivity, FOV and crosshairs'], matches: ['#7c3aed', '#2563eb', 'Your stats, win rate and K/D'], vault: ['#2563eb', '#7c3aed', 'The game store of Nebulix'],
  retro: ['#e11d48', '#7c3aed', 'Classic consoles in the browser'], cloud: ['#0ea5e9', '#22c55e', 'Big games streamed to you'], shop: ['#be185d', '#7c3aed', 'Daily Shop and your Locker'],
  worlds: ['#0f766e', '#6d28d9', '3D worlds and the builder'], boss: ['#dc2626', '#9333ea', 'Everyone vs one monster'], tournaments: ['#b45309', '#eab308', 'Prizes every hour'],
  cups: ['#d97706', '#dc2626', 'Bracket tournaments by players'], leagues: ['#0e7490', '#6366f1', 'Climb a division every week'], quiz: ['#7c3aed', '#ec4899', 'Live quizzes with a PIN'],
  word: ['#16a34a', '#ca8a04', 'A new secret word every day'], play: ['#0ea5e9', '#6366f1', 'Hundreds of web games'], music: ['#be185d', '#7c3aed', 'Music, radio and DJ'],
  arcade: ['#4f46e5', '#06b6d4', 'Quick games and duels'], library: ['#d97706', '#7c3aed', 'Your backlog and hours'], casino: ['#16a34a', '#ca8a04', 'Play money only'], casino3d: ['#be185d', '#4338ca', 'Walk the casino floor'],
  // Economy
  wallet: ['#ca8a04', '#f59e0b', 'Coins, gems and transfers'], life: ['#e11d48', '#f97316', 'Needs, homes and studies'], work: ['#0369a1', '#0ea5e9', 'Jobs and salaries'], invest: ['#15803d', '#22c55e', 'Stocks and crypto'],
  perks: ['#a21caf', '#6366f1', 'Boosts and upgrades'], market: ['#db2777', '#f59e0b', 'Profile cosmetics'], plaza: ['#ea580c', '#db2777', 'Shops, pets and booths'], avatar: ['#1d4ed8', '#9333ea', 'Your 3D look'],
  // Create
  code: ['#16a34a', '#0f766e', 'Repos, branches and PRs'], devtools: ['#0f766e', '#0ea5e9', 'JSON, regex, colours and more'], studio: ['#2563eb', '#06b6d4', 'A full code editor'],
  photo: ['#db2777', '#f97316', 'Layers, filters and templates'], model3d: ['#0891b2', '#7c3aed', 'GLB, glTF, STL and OBJ'], audio: ['#0d9488', '#6366f1', 'Record, cut and mix audio'],
  videoed: ['#dc2626', '#9333ea', 'Clips, text and music'], hub: ['#f97316', '#db2777', 'Share files and apps'], gamedev: ['#f59e0b', '#16a34a', 'Game API and a starter template'],
  gamemaker: ['#ea580c', '#e11d48', 'Build a platformer, no code'], pixel: ['#ec4899', '#6366f1', 'Pixel art, sprites and animations'], beats: ['#8b5cf6', '#ef4444', 'Make beats with a step sequencer'],
  drive: ['#0284c7', '#22c55e', 'Your files in the cloud'], downloads: ['#0284c7', '#6366f1', 'Save links into your Drive'],
  docs: ['#2563eb', '#60a5fa', 'Documents'], sheets: ['#15803d', '#4ade80', 'Spreadsheets'], slides: ['#c2410c', '#fb923c', 'Presentations'], notes: ['#ca8a04', '#facc15', 'Your scratchpad'],
  calendar: ['#2563eb', '#db2777', 'Events, reminders and tasks'], ptools: ['#16a34a', '#ca8a04', 'Habits, journal and a vault'], forms: ['#7c3aed', '#0ea5e9', 'Surveys and sign-up sheets'],
  nova: ['#7c3aed', '#22d3ee', 'Ask the AI anything'], translate: ['#0891b2', '#6366f1', '19 languages'], look: ['#6d28d9', '#ec4899', 'Layouts and designs'], mods: ['#d946ef', '#6366f1', 'Change how Nebulix looks'],
  themes: ['#9333ea', '#f43f5e', 'Create and share themes'], terminal: ['#16a34a', '#0f766e', 'A real Linux shell'], vm: ['#4f46e5', '#0891b2', 'A whole PC in your browser'],
  android: ['#16a34a', '#3ddc84', 'Real Android devices'], cloudpc: ['#6366f1', '#0ea5e9', 'Linux machines in the cloud'], security: ['#dc2626', '#0f766e', 'Passwords, scans and ciphers'],
  vpn: ['#0f766e', '#6366f1', 'Private browsing mode'], links: ['#0ea5e9', '#8b5cf6', 'Mirrors and short links'], nerd: ['#059669', '#0ea5e9', 'Benchmarks and Linux'], changelog: ['#8b5cf6', '#ec4899', 'Every update'],
  // More, account and the desktop-only tools of Nebulix OS
  ext: ['#0ea5e9', '#14b8a6', 'Add-ons'], pro: ['#b45309', '#fbbf24', 'Nebulix PRO'], admin: ['#dc2626', '#7f1d1d', 'Staff tools'], settings: ['#6366f1', '#0891b2', 'Account and privacy'], progress: ['#ca8a04', '#a855f7', 'Levels and achievements'],
  profile: ['#0891b2', '#8b5cf6', 'Your public profile'], dj: ['#e11d48', '#7c3aed', 'Mix two decks'], calc: ['#f97316', '#ef4444', 'Quick maths'], timer: ['#dc2626', '#f97316', 'Focus sessions'],
  monitor: ['#059669', '#0ea5e9', 'CPU, memory and network'], files: ['#f59e0b', '#ea580c', 'Your Drive as folders'], texted: ['#0ea5e9', '#2563eb', 'Plain text files'], agents: ['#a855f7', '#6366f1', 'AI agents that do tasks for you'],
  command: ['#06b6d4', '#6366f1', 'Quick settings and status'], widgets: ['#ec4899', '#8b5cf6', 'Desktop widgets'], camera: ['#0891b2', '#6366f1', 'Photos and video'], taskmgr: ['#16a34a', '#0ea5e9', 'Open apps and memory'],
  clipboard: ['#7c3aed', '#ec4899', 'Clipboard history'], screenshot: ['#0891b2', '#22c55e', 'Capture the screen'],
};
// An app without an entry still gets a lively colour pair of its own (never grey): picked from this list by its name.
const SPARE = [['#6366f1', '#8b5cf6'], ['#0ea5e9', '#6366f1'], ['#ec4899', '#f97316'], ['#16a34a', '#0891b2'], ['#f59e0b', '#ef4444'], ['#7c3aed', '#ec4899'], ['#0d9488', '#22c55e'], ['#dc2626', '#9333ea'], ['#2563eb', '#06b6d4'], ['#ea580c', '#db2777']];
const spare = (id) => { let n = 0; for (const c of String(id)) n = (n * 31 + c.charCodeAt(0)) >>> 0; return SPARE[n % SPARE.length]; };
export const metaOf = (id) => APP_META[id] || [...spare(id), ''];
// a rounded gradient tile with the app's icon
export const appTile = (id, ic, size = 34) => { const [a, b] = metaOf(id); return h('span.apx-tile', { style: { background: `linear-gradient(135deg, ${a}, ${b})`, width: size + 'px', height: size + 'px', borderRadius: Math.round(size * 0.3) + 'px' } }, icon(ic, Math.round(size * 0.52))); };
