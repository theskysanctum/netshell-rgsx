'use strict'

// The catalogue page. Everything it knows comes from the main process over `netshellRgsx`: the
// platform list, a platform's games, and the download queue as it moves.

const api = window.netshellRgsx

const platformsEl = document.getElementById('platforms')
const gamesEl = document.getElementById('games')
const emptyEl = document.getElementById('empty')
const gamesEmpty = document.getElementById('games-empty')
const crumbEl = document.getElementById('crumb')
const platformTitle = document.getElementById('platform-title')
const platformCount = document.getElementById('platform-count')
const filterEl = document.getElementById('filter')
const gameFilterEl = document.getElementById('game-filter')
const summaryEl = document.getElementById('summary')
const subtitle = document.getElementById('subtitle')
const romsRootEl = document.getElementById('roms-root')
const syncButton = document.getElementById('sync')
const backButton = document.getElementById('back')
const pickRootButton = document.getElementById('pick-root')
const openRootButton = document.getElementById('open-root')
const queueEl = document.getElementById('queue')
const queueList = document.getElementById('queue-list')
const queueToggle = document.getElementById('queue-toggle')
const toastEl = document.getElementById('toast')
const catalogSourceEl = document.getElementById('catalog-source')
const catalogBrowseButton = document.getElementById('catalog-browse')
const catalogSaveButton = document.getElementById('catalog-save')
const catalogStateEl = document.getElementById('catalog-state')
const rdTokenEl = document.getElementById('rd-token')
const rdSaveButton = document.getElementById('rd-save')
const rdClearButton = document.getElementById('rd-clear')
const rdStateEl = document.getElementById('rd-state')
const engineStateEl = document.getElementById('engine-state')
const iaEmailEl = document.getElementById('ia-email')
const iaPasswordEl = document.getElementById('ia-password')
const iaSignInButton = document.getElementById('ia-signin')
const iaSignOutButton = document.getElementById('ia-signout')
const iaStateEl = document.getElementById('ia-state')

let platforms = []
let currentPlatform = null
let currentGames = []
let jobs = []
let toastTimer = null
let queueHidden = false
let catalogSource = ''

function formatBytes(bytes) {
  const value = Number(bytes) || 0
  if (!value) return ''
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let size = value
  let unit = 0
  while (size >= 1024 && unit < units.length - 1) {
    size /= 1024
    unit += 1
  }
  return `${size >= 100 || unit < 2 ? Math.round(size) : size.toFixed(1)} ${units[unit]}`
}

function showToast(message) {
  toastEl.textContent = message
  toastEl.hidden = false
  clearTimeout(toastTimer)
  toastTimer = setTimeout(() => {
    toastEl.hidden = true
  }, 3200)
}

function applyAccent(colour) {
  document.documentElement.style.setProperty('--accent', colour)
}

// A failed or cancelled job no longer holds the row, so its Download button can be used again.
function downloadFor(name) {
  return jobs.find((job) => job.name === name && job.state !== 'cancelled' && job.state !== 'failed')
}

function badgeFor(source) {
  if (source === 'torrent' || source === 'magnet') {
    return { text: 'Torrent', className: 'badge torrent' }
  }
  if (source === 'hoster') return { text: '1fichier', className: 'badge hoster' }
  return null
}

function showCatalog(state) {
  const source = String((state && state.catalogSource) || '')
  catalogSource = source
  catalogSourceEl.value = source
  catalogStateEl.textContent = source ? 'Using the folder you set.' : 'No catalogue folder yet: the list stays empty.'
}

function showDebrid(state) {
  const hasToken = Boolean(state && state.hasToken)
  rdTokenEl.value = ''
  rdTokenEl.placeholder = hasToken ? 'Token saved — paste a new one to replace it' : 'API token — for 1fichier pages'
  rdClearButton.hidden = !hasToken
  rdStateEl.textContent = hasToken
    ? 'Token saved. 1fichier rows are unrestrict-ed before download.'
    : 'No token: 1fichier rows cannot download.'
}

function showArchive(state) {
  const archive = state || {}
  iaSignOutButton.hidden = !archive.signedIn
  iaStateEl.textContent = archive.signedIn
    ? `Signed in${archive.screenname ? ` as ${archive.screenname}` : ''}.`
    : 'Signed out: items that need an account cannot download.'
  iaSignInButton.textContent = archive.signedIn ? 'Sign in again' : 'Sign in'
}

function showEngine(state) {
  const engine = state || {}
  engineStateEl.textContent = engine.running
    ? `aria2c ${engine.version || ''} ready for torrents.`
    : `Torrents need aria2c: ${engine.error || 'it starts on the first torrent.'}`
}

function stateLabel(job) {
  if (job.state === 'queued') return 'Queued'
  if (job.state === 'resolving') return 'Asking Real-Debrid…'
  if (job.state === 'starting') return 'Starting aria2…'
  if (job.state === 'downloading') {
    const total = job.bytes ? ` of ${formatBytes(job.bytes)}` : ''
    const speed = job.speed ? ` · ${formatBytes(job.speed)}/s` : ''
    return `${formatBytes(job.received)}${total}${speed}`
  }
  if (job.state === 'done') return 'Done'
  if (job.state === 'failed') return job.error || 'Failed'
  return 'Cancelled'
}

function renderQueue() {
  if (!jobs.length) {
    queueEl.hidden = true
    return
  }
  queueEl.hidden = false
  queueList.replaceChildren()
  queueToggle.textContent = queueHidden ? 'Show' : 'Hide'
  queueList.hidden = queueHidden
  for (const job of jobs) {
    const row = document.createElement('div')
    row.className = `download ${job.state}`
    const label = document.createElement('span')
    label.className = 'label'
    label.textContent = `${job.name} — ${job.platform}`
    const state = document.createElement('span')
    state.className = 'state'
    state.textContent = stateLabel(job)
    const actions = document.createElement('span')
    if (job.state === 'queued' || job.state === 'downloading') {
      const cancel = document.createElement('button')
      cancel.className = 'ghost small'
      cancel.textContent = 'Cancel'
      cancel.addEventListener('click', () => api.cancel(job.id))
      actions.append(cancel)
    } else if (job.state === 'failed' || job.state === 'cancelled') {
      const retry = document.createElement('button')
      retry.className = 'ghost small'
      retry.textContent = 'Clear'
      retry.addEventListener('click', () => {
        jobs = jobs.filter((candidate) => candidate.id !== job.id)
        renderQueue()
      })
      actions.append(retry)
    }
    const track = document.createElement('div')
    track.className = 'track'
    const fill = document.createElement('div')
    fill.className = 'fill'
    const ratio = job.bytes ? Math.min(1, job.received / job.bytes) : job.state === 'done' ? 1 : 0
    fill.style.width = `${Math.round(ratio * 100)}%`
    track.append(fill)
    row.append(label, state, actions, track)
    queueList.append(row)
  }
}

// A game row knows its file name, so the queue can mark the row that is already downloading.
function downloadButton(game) {
  const button = document.createElement('button')
  button.className = 'primary small'
  const job = downloadFor(game.name)
  if (job) {
    button.disabled = true
    button.textContent = job.state === 'done' ? 'Downloaded' : job.state === 'downloading' ? 'Downloading…' : 'Queued'
  } else {
    button.textContent = 'Download'
    button.addEventListener('click', async () => {
      button.disabled = true
      const result = await api.download(currentPlatform.id, game)
      if (!result || !result.ok) {
        button.disabled = false
        showToast((result && result.error) || 'That download could not be queued.')
      }
    })
  }
  return button
}

function renderGames() {
  const query = gameFilterEl.value.trim().toLowerCase()
  const shown = query ? currentGames.filter((game) => game.name.toLowerCase().includes(query)) : currentGames
  gamesEl.replaceChildren()
  gamesEmpty.hidden = shown.length > 0
  const fragment = document.createDocumentFragment()
  for (const game of shown.slice(0, 400)) {
    const row = document.createElement('div')
    row.className = 'game'
    const title = document.createElement('span')
    title.className = 'title'
    title.textContent = game.name
    title.title = game.file || game.name
    const badge = badgeFor(game.source)
    if (badge) {
      const tag = document.createElement('span')
      tag.className = badge.className
      tag.textContent = badge.text
      title.append(tag)
    }
    const size = document.createElement('span')
    size.className = 'size'
    size.textContent = game.size || formatBytes(game.bytes)
    row.append(title, size, downloadButton(game))
    fragment.append(row)
  }
  gamesEl.append(fragment)
  platformCount.textContent = `${currentGames.length} ${currentGames.length === 1 ? 'game' : 'games'}`
  if (shown.length > 400) {
    gamesEmpty.hidden = false
    gamesEmpty.textContent = `Showing the first 400 of ${shown.length}. Filter to narrow it down.`
  } else {
    gamesEmpty.textContent = 'No games match that filter.'
  }
}

function platformCard(platform) {
  const card = document.createElement('button')
  card.className = 'platform'
  card.type = 'button'
  card.dataset.id = String(platform.id)

  const art = document.createElement('span')
  art.className = 'art'
  if (platform.artwork) {
    const image = document.createElement('img')
    image.alt = ''
    image.src = platform.artwork
    art.append(image)
  } else {
    const initial = document.createElement('span')
    initial.textContent = platform.name.slice(0, 1).toUpperCase()
    art.append(initial)
  }

  const name = document.createElement('span')
  name.className = 'name'
  name.textContent = platform.name
  const source = document.createElement('span')
  source.className = 'source'
  source.textContent = platform.source || platform.folder || ''

  card.append(art, name, source)
  card.addEventListener('click', () => openPlatform(platform))
  return card
}

function renderPlatforms() {
  const query = filterEl.value.trim().toLowerCase()
  const shown = query ? platforms.filter((platform) => platform.name.toLowerCase().includes(query)) : platforms
  platformsEl.replaceChildren()
  emptyEl.hidden = platforms.length > 0
  const fragment = document.createDocumentFragment()
  for (const platform of shown) fragment.append(platformCard(platform))
  platformsEl.append(fragment)
  const note = catalogSource ? 'from the catalogue you set' : 'no catalogue chosen'
  subtitle.textContent = `${platforms.length} platforms · ${query && !shown.length ? 'nothing matches that filter' : note}`
}

async function openPlatform(platform) {
  currentPlatform = platform
  currentGames = []
  // The grid can be hundreds of tiles tall; the game list starts at the top of the window.
  window.scrollTo(0, 0)
  platformsEl.hidden = true
  gamesEl.hidden = false
  crumbEl.hidden = false
  emptyEl.hidden = true
  platformTitle.textContent = platform.name
  platformCount.textContent = 'Reading the catalogue…'
  gameFilterEl.value = ''
  gamesEl.replaceChildren()
  gamesEmpty.hidden = true
  try {
    const result = await api.games(platform.id)
    if (!currentPlatform || currentPlatform.id !== platform.id) return
    currentGames = result.games || []
    renderGames()
  } catch (error) {
    platformCount.textContent = 'The catalogue could not be read.'
    gamesEmpty.hidden = false
    gamesEmpty.textContent = String((error && error.message) || error)
  }
}

function closePlatform() {
  currentPlatform = null
  currentGames = []
  window.scrollTo(0, 0)
  gamesEl.hidden = true
  platformsEl.hidden = false
  crumbEl.hidden = true
  gamesEmpty.hidden = true
  renderPlatforms()
}

async function syncCatalog() {
  syncButton.disabled = true
  subtitle.textContent = 'Reading the RGSX catalogue…'
  try {
    const result = await api.sync()
    platforms = result.platforms || []
    renderPlatforms()
    summaryEl.textContent = `Catalogue read ${new Date(result.syncedAt).toLocaleString()}.`
  } catch (error) {
    showToast(`The catalogue could not be read: ${(error && error.message) || error}`)
    subtitle.textContent = 'The catalogue could not be read.'
  } finally {
    syncButton.disabled = false
  }
}

async function start() {
  applyAccent(await api.accent())
  const state = await api.state()
  platforms = state.platforms || []
  jobs = state.downloads || []
  romsRootEl.textContent = state.romsRoot || '—'
  showCatalog(state)
  showDebrid(state.debrid)
  showArchive(state.archive)
  showEngine(state.engine)
  if (state.syncedAt) summaryEl.textContent = `Catalogue last read ${new Date(state.syncedAt).toLocaleString()}.`
  renderPlatforms()
  renderQueue()
  if (!platforms.length && state.catalogSource) syncCatalog()
}

async function saveCatalogue(value) {
  catalogSaveButton.disabled = true
  const result = await api.saveCatalogSource(value)
  catalogSaveButton.disabled = false
  if (!result || !result.ok) {
    showToast((result && result.error) || 'That catalogue was refused.')
    return false
  }
  showCatalog(result)
  showToast('Catalogue saved. Reading it now…')
  await syncCatalog()
  return true
}

catalogBrowseButton.addEventListener('click', async () => {
  const picked = await api.pickCatalogue()
  if (!picked || !picked.ok) return
  catalogSourceEl.value = picked.folder
  await saveCatalogue(picked.folder)
})

catalogSaveButton.addEventListener('click', async () => {
  const value = catalogSourceEl.value.trim()
  if (!value) {
    showToast('Choose a catalogue folder first.')
    return
  }
  await saveCatalogue(value)
})

rdSaveButton.addEventListener('click', async () => {
  const token = rdTokenEl.value.trim()
  if (!token) {
    showToast('Paste a Real-Debrid API token first.')
    return
  }
  rdSaveButton.disabled = true
  const result = await api.saveDebrid(token)
  rdSaveButton.disabled = false
  if (result && result.ok) {
    showDebrid(result)
    const user = result.user || {}
    const days = user.premiumSeconds ? Math.round(user.premiumSeconds / 86400) : 0
    showToast(`Real-Debrid: ${user.username || 'account'} · ${user.type || 'unknown'}${days ? ` · ${days} days` : ''}`)
  } else {
    showToast((result && result.error) || 'That token was refused.')
  }
})

iaSignInButton.addEventListener('click', async () => {
  const email = iaEmailEl.value.trim()
  const password = iaPasswordEl.value
  if (!email || !password) {
    showToast('Enter your archive.org email and password first.')
    return
  }
  iaSignInButton.disabled = true
  const result = await api.archiveSignIn(email, password)
  iaSignInButton.disabled = false
  if (result && result.ok) {
    iaPasswordEl.value = ''
    showArchive(result)
    showToast(`archive.org: signed in${result.screenname ? ` as ${result.screenname}` : ''}.`)
  } else {
    showToast((result && result.error) || 'archive.org refused that sign-in.')
  }
})

iaSignOutButton.addEventListener('click', async () => {
  const result = await api.archiveSignOut()
  showArchive(result)
  showToast('archive.org signed out.')
})

rdClearButton.addEventListener('click', async () => {
  const result = await api.clearDebrid()
  showDebrid(result)
  showToast('Real-Debrid token cleared.')
})

api.onEngine((state) => showEngine(state))

api.onGamesProgress((progress) => {
  if (!currentPlatform || !progress || progress.platformId !== currentPlatform.id) return
  platformCount.textContent = `Reading the catalogue… ${Number(progress.rows || 0).toLocaleString()} games`
})

filterEl.addEventListener('input', renderPlatforms)
gameFilterEl.addEventListener('input', renderGames)
syncButton.addEventListener('click', syncCatalog)
backButton.addEventListener('click', closePlatform)
queueToggle.addEventListener('click', () => {
  queueHidden = !queueHidden
  renderQueue()
})

pickRootButton.addEventListener('click', async () => {
  const result = await api.pickRoot()
  if (result && result.ok) {
    romsRootEl.textContent = result.romsRoot
    showToast('Downloads will go to the new ROM root.')
  }
})

openRootButton.addEventListener('click', () => api.openFolder('root', 0))

api.onArtwork(({ id, url }) => {
  const platform = platforms.find((entry) => entry.id === id)
  if (!platform) return
  platform.artwork = url
  const card = platformsEl.querySelector(`.platform[data-id="${id}"] .art`)
  if (!card) return
  const image = document.createElement('img')
  image.alt = ''
  image.src = url
  card.replaceChildren(image)
})

api.onDownloads((next) => {
  jobs = next || []
  renderQueue()
  if (currentGames.length) renderGames()
})

start().catch((error) => {
  subtitle.textContent = 'NetShell RGSX could not start.'
  showToast(String((error && error.message) || error))
})
