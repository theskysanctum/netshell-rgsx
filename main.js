'use strict'

// NetShell RGSX — Retro Game Sets Xtra, as a NetShell program.
//
// The original RGSX is a Python/pygame downloader for Batocera, Knulli and RetroBat: it reads a
// central catalogue of platforms and games and puts the files in the platform folders
// EmulationStation scans. This is that catalogue in Electron.
//
// No catalogue address is built in. The window has a settings row for it, and until one is pasted
// there the list stays empty. That way the address is the user's choice, not something this
// folder carries. The app keeps platform artwork beside its own settings and hands the files to
// the family's own transfer engines.
//
// Three kinds of catalogue row, three ways to get the file:
//   http(s) to a file        the plain HTTP downloader below, with resume.
//   rgsx+torrent://…         aria2c, selecting the one file out of the torrent the row names.
//   1fichier / hoster page   Real-Debrid unrestrict, then the resolved link is downloaded.
// A row with no engine behind it (no aria2c, no Real-Debrid token) says so; it never disappears.
//
// Not ported: qBittorrent, AllDebrid/TorBox/debrid-link, ScreenScraper metadata, gamelist.xml
// updates, controller mapping and the darkOS install path.

const { app, BrowserWindow, dialog, ipcMain, net, shell } = require('electron')
const { spawn } = require('node:child_process')
const crypto = require('node:crypto')
const fs = require('node:fs')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const { Readable, Transform } = require('node:stream')
const { pipeline } = require('node:stream/promises')

const paths = require('./paths')
const engine = require('./engine')

app.setName('NetShell RGSX')

const USER_AGENT = 'NetShell-RGSX/0.1 (RGSX catalogue client)'
const ASSET_PAGE = 100
const ASSET_PARALLEL = 4
const MAX_ASSET_BYTES = 12 * 1024 * 1024
const MAX_HTTP_DOWNLOADS = 2
const MAX_TORRENT_BYTES = 8 * 1024 * 1024
const TIMEOUT_MS = 30000

let mainWindow = null
const artwork = new Map()
const gamesByPlatform = new Map()
const jobs = []
let platforms = null
let platformsAt = 0
let activeHttp = 0
let assetRun = null
let pollTimer = null

// aria2 is started on the first torrent and left running for the session; it owns its own queue.
const aria2 = {
  process: null,
  client: null,
  state: { running: false, error: '', version: '' },
}

// Torrent files are fetched once and kept: a GameCube collection is one .torrent behind thousands
// of catalogue rows, and handing aria2 the bytes is more predictable than asking it to follow a URL.
const torrentCache = new Map()

function appFile(name) {
  return path.join(app.getPath('userData'), name)
}

function artworkFolder() {
  return appFile('artwork')
}

function catalogFile() {
  return appFile('catalog.json')
}

function settingsFile() {
  return appFile('settings.json')
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    return fallback
  }
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
}

function readSettings() {
  const raw = readJson(settingsFile(), {})
  const archive = raw.archiveCookies && typeof raw.archiveCookies === 'object' ? raw.archiveCookies : {}
  return {
    catalogSource: typeof raw.catalogSource === 'string' ? raw.catalogSource.trim() : '',
    realdebridToken: typeof raw.realdebridToken === 'string' ? raw.realdebridToken : '',
    archiveCookies: {
      user: typeof archive.user === 'string' ? archive.user : '',
      sig: typeof archive.sig === 'string' ? archive.sig : '',
    },
    archiveScreenname: typeof raw.archiveScreenname === 'string' ? raw.archiveScreenname : '',
  }
}

function saveSettings(patch) {
  const next = { ...readSettings(), ...patch }
  writeJson(settingsFile(), next)
  return next
}

function archiveSession() {
  const settings = readSettings()
  return {
    signedIn: Boolean(settings.archiveCookies.user && settings.archiveCookies.sig),
    screenname: settings.archiveScreenname,
  }
}

function shellAccent() {
  try {
    const prefs = JSON.parse(fs.readFileSync(path.join(app.getPath('appData'), 'netshell', 'settings.json'), 'utf8'))
    const accent = String(prefs.accent || '')
    return /^#[0-9a-f]{6}$/i.test(accent) ? accent.toLowerCase() : '#f2f2f2'
  } catch {
    return '#f2f2f2'
  }
}

function send(channel, payload) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, payload)
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

// --- The catalogue --------------------------------------------------------------------------------
//
// A catalogue is a folder of JSON files:
//
//   <folder>.json       the games of the platform whose folder that is: snes.json, 3do.json
//   platforms.json      optional list of platforms, when you want names, order or artwork
//   artwork/<id>.png    optional picture for a platform
//
// The address in the settings row is either that folder on this PC, or an http(s) address to a copy
// of it: a raw GitHub folder, an archive.org item folder, or any web server. One reader serves both,
// so nothing here knows or needs a particular catalogue site.

function catalogSource() {
  return readSettings().catalogSource
}

function isRemote(source) {
  return /^https?:\/\//i.test(source)
}

function baseAddress(source) {
  return source.endsWith('/') ? source : `${source}/`
}

async function fetchCatalogueFile(relative, label) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)
  try {
    const response = await net.fetch(new URL(relative, baseAddress(catalogSource())).toString(), {
      headers: { accept: 'application/json', 'user-agent': USER_AGENT },
      signal: controller.signal,
    })
    // A missing file is not an error: that is how a catalogue says it has no such platform.
    if (response.status === 404) return null
    if (!response.ok) throw new Error(`${label} answered ${response.status}`)
    return await response.text()
  } finally {
    clearTimeout(timer)
  }
}

/** The text of one catalogue file, or null when a local folder has no such file. */
async function readCatalogueFile(relative, label) {
  const source = catalogSource()
  if (!source) throw new Error('Choose a catalogue folder first, in the settings row at the top of the window.')
  if (isRemote(source)) return fetchCatalogueFile(relative, label)
  try {
    return fs.readFileSync(path.join(source, ...relative.split('/')), 'utf8')
  } catch {
    return null
  }
}

/** The rows in a catalogue file: a bare array, or one array under `key`. */
function catalogueRows(text, key) {
  let parsed = null
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error(`That file is not JSON: ${text.slice(0, 40)}`)
  }
  if (Array.isArray(parsed)) return parsed
  if (parsed && Array.isArray(parsed[key])) return parsed[key]
  return []
}

function cleanPlatform(row, index) {
  const name = String(row.name || row.platform_name || row.title || '').trim()
  return {
    id: Number(row.id) || index + 1,
    name,
    source: String(row.source || '').trim(),
    folder: String(row.folder || name).trim().replace(/[\\/:*?"<>|]/g, ''),
    order: Number(row.order) || index,
  }
}

/** A folder's platform files: every .json except the optional platforms.json. */
function platformFiles(folder) {
  try {
    return fs
      .readdirSync(folder)
      .filter((name) => /\.json$/i.test(name) && name.toLowerCase() !== 'platforms.json')
      .sort((a, b) => a.localeCompare(b))
  } catch {
    return []
  }
}

function cachedPlatforms() {
  const saved = readJson(catalogFile(), null)
  // A list read from one source is not the list of another, so the cache names its source.
  if (!saved || saved.source !== catalogSource()) return { items: [], at: 0 }
  const items = Array.isArray(saved.platforms) ? saved.platforms : []
  return { items: items.filter((entry) => entry && entry.id && entry.name), at: Number(saved.at) || 0 }
}

async function loadPlatforms(force = false) {
  if (!catalogSource()) return []
  if (!force) {
    if (platforms) return platforms
    const saved = cachedPlatforms()
    if (saved.items.length) {
      platforms = saved.items
      platformsAt = saved.at
      return platforms
    }
  }
  const text = await readCatalogueFile('platforms.json', 'platforms.json')
  if (text !== null) {
    platforms = catalogueRows(text, 'platforms').map(cleanPlatform).filter((entry) => entry.name)
  } else {
    // Without a platform list, each platform file names its own platform: snes.json is "snes".
    const source = catalogSource()
    if (isRemote(source)) {
      throw new Error('That address has no platforms.json. Add one that lists the platform files.')
    }
    const files = platformFiles(source)
    if (!files.length) throw new Error('That folder has no platform files, such as snes.json.')
    platforms = files.map((name, index) => {
      const base = name.replace(/\.json$/i, '')
      return { id: index + 1, name: base, source: '', folder: base, order: index }
    })
  }
  platformsAt = Date.now()
  writeJson(catalogFile(), { source: catalogSource(), at: platformsAt, platforms })
  return platforms
}

async function fetchArtworkBytes(relative) {
  if (isRemote(catalogSource())) {
    const response = await net.fetch(new URL(relative, baseAddress(catalogSource())).toString(), {
      headers: { 'user-agent': USER_AGENT },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (!response.ok) return null
    return Buffer.from(await response.arrayBuffer())
  }
  try {
    return fs.readFileSync(path.join(catalogSource(), ...relative.split('/')))
  } catch {
    return null
  }
}

async function artworkFor(platform) {
  if (artwork.has(platform.id)) return artwork.get(platform.id)
  const file = path.join(artworkFolder(), `${platform.id}.png`)
  if (fs.existsSync(file)) {
    artwork.set(platform.id, file)
    return file
  }
  const buffer = await fetchArtworkBytes(`artwork/${platform.id}.png`)
  if (!buffer || !buffer.length || buffer.length > MAX_ASSET_BYTES) return ''
  fs.mkdirSync(artworkFolder(), { recursive: true })
  fs.writeFileSync(file, buffer)
  artwork.set(platform.id, file)
  return file
}

async function fillArtwork(list) {
  if (assetRun) return assetRun
  assetRun = (async () => {
    const queue = list.filter((platform) => !artwork.has(platform.id))
    let index = 0
    const worker = async () => {
      while (index < queue.length) {
        const platform = queue[index]
        index += 1
        try {
          const file = await artworkFor(platform)
          if (file) send('catalog:artwork', { id: platform.id, url: pathToFileURL(file).href })
        } catch {
          // A platform without artwork keeps its initial.
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(ASSET_PARALLEL, queue.length || 1) }, worker))
  })().finally(() => {
    assetRun = null
  })
  return assetRun
}

function publicPlatform(platform) {
  const file = artwork.get(platform.id)
  return {
    id: platform.id,
    name: platform.name,
    source: platform.source,
    folder: platform.folder,
    order: platform.order,
    artwork: file ? pathToFileURL(file).href : '',
  }
}

// What a row's url actually is, so the page can label it and the queue can pick an engine.
function sourceOf(url) {
  const torrent = engine.parseTorrentUrl(url)
  if (torrent) return { kind: 'torrent', torrent }
  if (/^magnet:/i.test(String(url || ''))) return { kind: 'magnet', magnet: String(url) }
  if (engine.isHosterLink(url)) return { kind: 'hoster' }
  if (/^https?:\/\//i.test(String(url || ''))) return { kind: 'direct' }
  return { kind: 'unsupported' }
}

function sizeToBytes(text) {
  const match = /^\s*([\d.]+)\s*(B|K|KB|M|MB|G|GB|T|TB)\s*$/i.exec(String(text || ''))
  if (!match) return 0
  const units = { b: 1, kb: 1024, mb: 1024 ** 2, gb: 1024 ** 3, tb: 1024 ** 4 }
  return Math.round(Number(match[1]) * units[match[2].toLowerCase()])
}

async function gamesFor(platformId) {
  const key = Number(platformId)
  if (gamesByPlatform.has(key)) return gamesByPlatform.get(key)
  const list = platforms || (await loadPlatforms(false))
  const platform = list.find((entry) => entry.id === key)
  // The file is named after the platform folder first, then a games folder, then the plain id.
  const names = []
  if (platform && platform.folder) names.push(`${platform.folder}.json`, `games/${platform.folder}.json`)
  names.push(`games/${key}.json`)
  let text = null
  for (const name of names) {
    text = await readCatalogueFile(name, name)
    if (text !== null) break
  }
  const rows = text === null ? [] : catalogueRows(text, 'games')
  const games = rows
    .map((item, index) => {
      const row = Array.isArray(item) ? { name: item[0], url: item[1], size: item[2] } : item
      const url = String(row.url || row.link || '').trim()
      const source = sourceOf(url)
      const file = String(row.file || row.filename || row.name || '').trim()
      return {
        id: Number(row.id) || index + 1,
        name: String(row.display_name || row.title || row.name || file).trim(),
        file,
        url,
        size: String(row.size || '').trim(),
        bytes: Number(row.size_bytes) || sizeToBytes(row.size),
        source: source.kind,
        torrent: source.torrent || null,
      }
    })
    .filter((game) => game.name && game.url)
  gamesByPlatform.set(key, games)
  return games
}

// --- aria2 ----------------------------------------------------------------------------------------

function aria2Binary() {
  if (readJson(settingsFile(), {}).aria2Path) {
    const saved = String(readJson(settingsFile(), {}).aria2Path)
    if (fs.existsSync(saved)) return saved
  }
  const candidates = [
    path.join(app.getAppPath(), 'aria2c.exe'),
    path.join(__dirname, 'aria2c.exe'),
    path.join(__dirname, '..', 'netshell-downloads', 'aria2c.exe'),
    process.env.ProgramFiles && path.join(process.env.ProgramFiles, 'aria2', 'aria2c.exe'),
    process.env['ProgramFiles(x86)'] && path.join(process.env['ProgramFiles(x86)'], 'aria2', 'aria2c.exe'),
    process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'Programs', 'aria2', 'aria2c.exe'),
  ].filter(Boolean)
  return (
    candidates.find((candidate) => {
      try {
        return fs.statSync(candidate).isFile()
      } catch {
        return false
      }
    }) || ''
  )
}

async function ensureAria2() {
  if (aria2.state.running || aria2.process) return aria2.state
  const binary = aria2Binary()
  if (!binary) {
    aria2.state = { running: false, error: 'aria2c.exe is not in the app folder.', version: '' }
    send('engine:state', aria2.state)
    return aria2.state
  }
  const port = 6810 + Math.floor(Math.random() * 80)
  const secret = crypto.randomBytes(8).toString('hex')
  aria2.process = spawn(
    binary,
    [
      '--enable-rpc',
      `--rpc-listen-port=${port}`,
      `--rpc-secret=${secret}`,
      '--rpc-listen-all=false',
      '--continue=true',
      '--auto-file-renaming=false',
      '--seed-time=0',
      '--follow-torrent=true',
      '--bt-save-metadata=false',
      '--summary-interval=0',
      '--max-concurrent-downloads=3',
      '--quiet=true',
      '--no-conf',
    ],
    { windowsHide: true, stdio: 'ignore' },
  )
  aria2.process.on('exit', () => {
    aria2.process = null
    aria2.client = null
    aria2.state = { running: false, error: 'aria2c stopped.', version: aria2.state.version }
    send('engine:state', aria2.state)
  })
  aria2.client = new engine.Aria2Client({ port, secret })
  for (let attempt = 0; attempt < 40; attempt += 1) {
    await wait(150)
    try {
      const info = await aria2.client.version()
      aria2.state = { running: true, error: '', version: String(info.version || '') }
      send('engine:state', aria2.state)
      return aria2.state
    } catch {
      // still starting
    }
  }
  aria2.state = { running: false, error: 'aria2c started but its RPC did not answer.', version: '' }
  send('engine:state', aria2.state)
  return aria2.state
}

// --- Downloads ------------------------------------------------------------------------------------

function safeName(value) {
  const name = path.basename(String(value || '')).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim()
  return name
}

function publicJob(job) {
  return {
    id: job.id,
    name: job.name,
    platform: job.platform,
    file: job.target || '',
    bytes: job.bytes,
    received: job.received,
    state: job.state,
    error: job.error,
    source: job.source,
    speed: job.speed || 0,
  }
}

function broadcast() {
  send('downloads:update', jobs.map(publicJob))
}

function enqueue(platform, game) {
  if (!platform || !game) return { ok: false, error: 'That game has nothing to download.' }
  const source = sourceOf(game.url)
  if (source.kind === 'unsupported') return { ok: false, error: 'That row has no link this app can read.' }
  const folder = path.join(paths.read().romsRoot, safeName(platform.folder) || 'downloads')
  const file = safeName(game.file || game.name)
  const target = path.join(folder, file || `${game.id}.bin`)
  if (jobs.some((job) => job.target === target && (job.state === 'queued' || job.state === 'downloading' || job.state === 'starting' || job.state === 'resolving'))) {
    return { ok: false, error: 'That file is already in the queue.' }
  }
  const job = {
    id: `${game.id}-${Date.now()}`,
    name: String(game.name || file),
    platform: String(platform.name || ''),
    source: source.kind,
    url: game.url,
    torrent: source.torrent || null,
    folder,
    target,
    file,
    bytes: Number(game.bytes) || 0,
    received: 0,
    speed: 0,
    state: 'queued',
    error: '',
    gid: '',
    controller: null,
    lastTick: 0,
  }
  jobs.push(job)
  broadcast()
  pump()
  return { ok: true, id: job.id }
}

function pump() {
  // aria2 keeps its own queue, so every torrent is handed over straight away rather than waiting
  // behind the plain downloads below.
  for (const job of jobs) {
    if (job.state === 'queued' && (job.source === 'torrent' || job.source === 'magnet')) startTorrent(job)
  }
  while (activeHttp < MAX_HTTP_DOWNLOADS) {
    const job = jobs.find((candidate) => candidate.state === 'queued' && (candidate.source === 'direct' || candidate.source === 'hoster'))
    if (!job) return
    activeHttp += 1
    const run = job.source === 'hoster' ? hosterDownload(job) : httpDownload(job)
    run
      .catch(() => {})
      .finally(() => {
        activeHttp -= 1
        pump()
      })
  }
}

async function loadTorrent(source) {
  if (torrentCache.has(source)) return torrentCache.get(source)
  const key = crypto.createHash('sha1').update(source).digest('hex')
  const file = path.join(appFile('torrents'), `${key}.torrent`)
  let bytes = null
  try {
    bytes = fs.readFileSync(file)
  } catch {
    bytes = null
  }
  if (!bytes || !bytes.length) {
    const response = await net.fetch(source, {
      headers: { 'user-agent': USER_AGENT },
      signal: AbortSignal.timeout(TIMEOUT_MS * 2),
    })
    if (!response.ok) throw new Error(`the torrent link answered ${response.status}`)
    bytes = Buffer.from(await response.arrayBuffer())
    if (!bytes.length || bytes.length > MAX_TORRENT_BYTES) throw new Error('the torrent link did not return a torrent')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, bytes)
  }
  const base64 = bytes.toString('base64')
  torrentCache.set(source, base64)
  return base64
}

async function startTorrent(job) {
  job.state = 'starting'
  broadcast()
  const state = await ensureAria2()
  if (!state.running) {
    job.state = 'failed'
    job.error = `${state.error} Torrent rows need aria2c, which ships beside this app.`
    broadcast()
    return
  }
  try {
    fs.mkdirSync(job.folder, { recursive: true })
    const options = {
      dir: job.folder,
      'seed-time': '0',
      'follow-torrent': 'true',
      'bt-save-metadata': 'true',
      'auto-file-renaming': 'false',
      'allow-overwrite': 'false',
      'continue': 'true',
      'check-integrity': 'false',
    }
    if (job.torrent) {
      // One file out of the torrent: the catalogue row names its 1-based position.
      options['select-file'] = String(job.torrent.index)
    }
    const archiveUrl = (job.torrent && job.torrent.source) || job.url
    const archiveCookie = engine.archiveCookieHeaderFor(archiveUrl, readSettings().archiveCookies)
    if (archiveCookie) options.header = [`Cookie: ${archiveCookie}`]
    const torrentFile = job.torrent && /^https?:/i.test(job.torrent.source) ? await loadTorrent(job.torrent.source) : ''
    job.gid = torrentFile ? await aria2.client.addTorrent(torrentFile, options) : await aria2.client.addUri(job.url, options)
    job.state = 'downloading'
    job.lastTick = 0
    broadcast()
    if (!pollTimer) pollTimer = setInterval(pollAria2, 700)
  } catch (error) {
    job.state = 'failed'
    job.error = String((error && error.message) || error)
    broadcast()
  }
}

async function pollAria2() {
  const tracked = jobs.filter((job) => job.gid && (job.state === 'downloading' || job.state === 'starting'))
  if (!tracked.length) {
    clearInterval(pollTimer)
    pollTimer = null
    return
  }
  for (const job of tracked) {
    if (!aria2.client) continue
    try {
      const info = await aria2.client.tellStatus(job.gid, [
        'status',
        'totalLength',
        'completedLength',
        'downloadSpeed',
        'errorMessage',
        'files',
      ])
      job.received = Number(info.completedLength) || 0
      job.bytes = Number(info.totalLength) || job.bytes
      job.speed = Number(info.downloadSpeed) || 0
      if (info.status === 'complete') {
        const file = Array.isArray(info.files) ? info.files[0] : null
        if (file && file.path) job.target = String(file.path)
        const gid = job.gid
        job.state = 'done'
        job.gid = ''
        aria2.client.removeDownloadResult(gid).catch(() => {})
      } else if (info.status === 'error' || info.status === 'removed') {
        job.state = info.status === 'removed' ? 'cancelled' : 'failed'
        job.error = job.state === 'failed' ? String(info.errorMessage || 'aria2 could not fetch that torrent.') : ''
        const gid = job.gid
        job.gid = ''
        aria2.client.removeDownloadResult(gid).catch(() => {})
      }
      broadcast()
    } catch (error) {
      job.state = 'failed'
      job.error = String((error && error.message) || error)
      job.gid = ''
      broadcast()
    }
  }
}

// A hoster page is not a file: Real-Debrid turns it into one, then the plain downloader fetches that.
async function hosterDownload(job) {
  const token = readSettings().realdebridToken
  if (!token) {
    job.state = 'failed'
    job.error = 'That is a 1fichier page, not a file. Add a Real-Debrid token in Settings to download it.'
    broadcast()
    return
  }
  job.state = 'resolving'
  broadcast()
  try {
    const resolved = await engine.unrestrictLink(job.url, token)
    job.url = resolved.url
    const name = safeName(resolved.fileName || job.file || job.name)
    if (name) {
      job.target = path.join(job.folder, name)
      job.file = name
    }
    await httpDownload(job)
  } catch (error) {
    job.state = 'failed'
    job.error = `Real-Debrid: ${(error && error.message) || error}`
    broadcast()
  }
}

async function httpDownload(job) {
  job.state = 'downloading'
  job.error = ''
  job.controller = new AbortController()
  broadcast()
  const part = `${job.target}.part`
  try {
    fs.mkdirSync(path.dirname(job.target), { recursive: true })
    if (fs.existsSync(job.target)) {
      const existing = fs.statSync(job.target).size
      if (!job.bytes || existing === job.bytes) {
        job.state = 'done'
        job.received = existing
        broadcast()
        return
      }
    }
    let start = 0
    try {
      start = fs.statSync(part).size
    } catch {
      start = 0
    }
    const headers = { 'user-agent': USER_AGENT }
    // archive.org items that ask for an account read the session from these two cookies; the helper
    // only hands them over for https addresses, so a plain http row cannot carry the session away.
    const archiveCookie = engine.archiveCookieHeaderFor(job.url, readSettings().archiveCookies)
    if (archiveCookie) headers.cookie = archiveCookie
    if (start > 0) headers.range = `bytes=${start}-`
    const response = await net.fetch(job.url, {
      headers,
      redirect: 'follow',
      signal: job.controller.signal,
    })
    if (!response.ok && response.status !== 206) throw new Error(`the server answered ${response.status}`)
    if (!response.body) throw new Error('the server sent no file')
    const resumed = response.status === 206 && start > 0
    const length = Number(response.headers.get('content-length')) || 0
    job.received = resumed ? start : 0
    if (length) job.bytes = resumed ? start + length : length
    const counter = new Transform({
      transform(chunk, _encoding, callback) {
        job.received += chunk.length
        const now = Date.now()
        if (now - job.lastTick > 250) {
          job.lastTick = now
          broadcast()
        }
        callback(null, chunk)
      },
    })
    await pipeline(Readable.fromWeb(response.body), counter, fs.createWriteStream(part, { flags: resumed ? 'a' : 'w' }))
    fs.rmSync(job.target, { force: true })
    fs.renameSync(part, job.target)
    job.state = 'done'
    broadcast()
  } catch (error) {
    const aborted = job.controller && job.controller.signal.aborted
    job.error = aborted ? '' : String((error && error.message) || error)
    job.state = aborted ? 'cancelled' : 'failed'
    broadcast()
  } finally {
    job.controller = null
  }
}

function cancel(id) {
  const job = jobs.find((candidate) => candidate.id === String(id))
  if (!job) return { ok: false, error: 'That download is no longer in the queue.' }
  if (job.state === 'queued' || job.state === 'starting') {
    job.state = 'cancelled'
    broadcast()
    return { ok: true }
  }
  if (job.gid && aria2.client) {
    aria2.client
      .forceRemove(job.gid)
      .catch(() => {})
      .finally(() => {
        aria2.client.removeDownloadResult(job.gid).catch(() => {})
      })
    job.state = 'cancelled'
    job.gid = ''
    broadcast()
    return { ok: true }
  }
  if (job.controller) job.controller.abort()
  return { ok: true }
}

// --- The window -----------------------------------------------------------------------------------

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1240,
    height: 820,
    minWidth: 900,
    minHeight: 600,
    title: 'NetShell RGSX',
    backgroundColor: '#06070a',
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  })
  mainWindow.loadFile(path.join(__dirname, 'index.html'))
  mainWindow.once('ready-to-show', () => mainWindow.show())
  mainWindow.on('closed', () => {
    mainWindow = null
  })
}

function registerIpc() {
  ipcMain.handle('theme:accent', () => shellAccent())

  ipcMain.handle('catalog:state', async () => {
    const list = await loadPlatforms(false)
    fillArtwork(list).catch(() => {})
    const settings = readSettings()
    return {
      catalogSource: settings.catalogSource,
      platforms: list.map(publicPlatform),
      romsRoot: paths.read().romsRoot,
      syncedAt: platformsAt,
      downloads: jobs.map(publicJob),
      engine: aria2.state,
      debrid: { hasToken: Boolean(settings.realdebridToken) },
      archive: archiveSession(),
    }
  })

  ipcMain.handle('catalog:save-source', async (_event, value) => {
    const text = String(value || '').trim()
    if (!text) return { ok: false, error: 'Choose a folder, or paste an http(s) address to one.' }
    let saved = ''
    if (/^https?:\/\//i.test(text)) {
      try {
        saved = new URL(text).toString()
      } catch {
        return { ok: false, error: 'That address is not a whole web address.' }
      }
    } else {
      const folder = path.resolve(text)
      let stat = null
      try {
        stat = fs.statSync(folder)
      } catch {
        return { ok: false, error: 'That folder is not on this PC.' }
      }
      if (!stat.isDirectory()) return { ok: false, error: 'That is a file, not a folder.' }
      if (!fs.existsSync(path.join(folder, 'platforms.json')) && !platformFiles(folder).length) {
        return { ok: false, error: 'That folder has no JSON files.' }
      }
      saved = folder
    }
    const before = catalogSource()
    saveSettings({ catalogSource: saved })
    if (saved !== before) {
      // The list, the games, the artwork and the cache belong to the old source, so none carry over.
      platforms = null
      platformsAt = 0
      gamesByPlatform.clear()
      artwork.clear()
      fs.rmSync(catalogFile(), { force: true })
      fs.rmSync(artworkFolder(), { recursive: true, force: true })
    }
    return { ok: true, catalogSource: saved, changed: saved !== before }
  })

  ipcMain.handle('settings:pick-catalogue', async () => {
    const current = catalogSource()
    const result = await dialog.showOpenDialog(mainWindow || undefined, {
      title: 'Choose the catalogue folder',
      buttonLabel: 'Use folder',
      defaultPath: current && !isRemote(current) ? current : app.getPath('documents'),
      properties: ['openDirectory'],
    })
    if (result.canceled || !result.filePaths.length) return { ok: false, cancelled: true }
    return { ok: true, folder: result.filePaths[0] }
  })

  ipcMain.handle('catalog:sync', async () => {
    const list = await loadPlatforms(true)
    gamesByPlatform.clear()
    fillArtwork(list).catch(() => {})
    return { platforms: list.map(publicPlatform), syncedAt: platformsAt }
  })

  ipcMain.handle('catalog:games', async (_event, platformId) => {
    const list = await loadPlatforms(false)
    const platform = list.find((entry) => entry.id === Number(platformId))
    if (!platform) throw new Error('That platform is not in the catalogue.')
    const games = await gamesFor(platform.id)
    return { platform: publicPlatform(platform), games }
  })

  ipcMain.handle('downloads:start', async (_event, platformId, game) => {
    const list = await loadPlatforms(false)
    const platform = list.find((entry) => entry.id === Number(platformId))
    if (!platform) return { ok: false, error: 'That platform is not in the catalogue.' }
    return enqueue(platform, game)
  })

  ipcMain.handle('downloads:cancel', (_event, id) => cancel(id))
  ipcMain.handle('downloads:list', () => jobs.map(publicJob))

  ipcMain.handle('engine:state', () => aria2.state)

  ipcMain.handle('debrid:state', () => ({ hasToken: Boolean(readSettings().realdebridToken) }))

  ipcMain.handle('debrid:save', async (_event, token) => {
    const value = String(token || '').trim()
    if (!value) return { ok: false, error: 'Paste a Real-Debrid API token first.' }
    try {
      const user = await engine.realDebridUser(value)
      saveSettings({ realdebridToken: value })
      return { ok: true, user, hasToken: true }
    } catch (error) {
      return { ok: false, error: `Real-Debrid: ${(error && error.message) || error}` }
    }
  })

  ipcMain.handle('archive:state', () => archiveSession())

  ipcMain.handle('archive:signin', async (_event, email, password) => {
    const address = String(email || '').trim()
    if (!address || !String(password || '')) return { ok: false, error: 'Enter your archive.org email and password.' }
    try {
      const account = await engine.archiveSignIn(address, password)
      if (!account.cookies.user || !account.cookies.sig) {
        return { ok: false, error: 'archive.org signed in but sent no session cookies.' }
      }
      saveSettings({ archiveCookies: account.cookies, archiveScreenname: account.screenname || address })
      return { ok: true, ...archiveSession() }
    } catch (error) {
      return { ok: false, error: String((error && error.message) || error) }
    }
  })

  ipcMain.handle('archive:signout', () => {
    saveSettings({ archiveCookies: { user: '', sig: '' }, archiveScreenname: '' })
    return { ok: true, ...archiveSession() }
  })

  ipcMain.handle('debrid:clear', () => {
    saveSettings({ realdebridToken: '' })
    return { ok: true, hasToken: false }
  })

  ipcMain.handle('settings:pick-root', async () => {
    const current = paths.read()
    const result = await dialog.showOpenDialog(mainWindow || undefined, {
      title: 'Choose the ROM root',
      buttonLabel: 'Use folder',
      defaultPath: current.romsRoot,
      properties: ['openDirectory', 'createDirectory'],
    })
    if (result.canceled || !result.filePaths.length) return { ok: false, cancelled: true, romsRoot: current.romsRoot }
    const saved = paths.write({ romsRoot: result.filePaths[0] })
    return { ok: true, romsRoot: saved.romsRoot }
  })

  ipcMain.handle('shell:open-folder', (_event, kind, platformId) => {
    const list = platforms || []
    const platform = list.find((entry) => entry.id === Number(platformId))
    const root = paths.read().romsRoot
    const folder = platform && platform.folder ? path.join(root, platform.folder) : root
    shell.openPath(folder)
    return { ok: true, folder }
  })
}

app.whenReady().then(() => {
  registerIpc()
  createWindow()
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  app.quit()
})

app.on('before-quit', () => {
  if (pollTimer) clearInterval(pollTimer)
  if (aria2.process) {
    try {
      aria2.process.kill()
    } catch {
      // it is going anyway
    }
  }
})
