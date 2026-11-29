'use strict'

// The transfer engines, in plain Node so they can be tried without Electron.
//
// aria2c does the transfers: it accepts http(s) links, magnets and .torrent files itself, and with
// `select-file` it can fetch the one file out of a torrent that the catalogue names. Real-Debrid is
// optional and only used for hoster links: a 1fichier page is unrestrict-ed to a direct URL first,
// and the resolved URL is what aria2 or the plain HTTP downloader is given.
//
// Adapted from NetShell Downloads' queue.js, which drives the same aria2 over JSON-RPC.

const REALDEBRID_API = 'https://api.real-debrid.com/rest/1.0'
const ARCHIVE_XAUTHN = 'https://archive.org/services/xauthn/'

/** One aria2 instance's JSON-RPC, with the token prepended the way aria2 expects it. */
class Aria2Client {
  constructor({ port, secret = null, host = '127.0.0.1', fetchImpl = fetch }) {
    this.port = port
    this.secret = secret
    this.host = host
    this.fetchImpl = fetchImpl
    this.nextId = 1
  }

  async call(method, params = []) {
    const token = typeof this.secret === 'string' && this.secret.length > 0 ? [`token:${this.secret}`] : []
    const body = { jsonrpc: '2.0', id: `netshell-rgsx-${this.nextId++}`, method, params: [...token, ...params] }
    const response = await this.fetchImpl(`http://${this.host}:${this.port}/jsonrpc`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    // aria2 answers a JSON-RPC error with HTTP 400, so the body is read before the status is judged:
    // "GID ... is not found" is a better message than "HTTP 400".
    const payload = await response.json().catch(() => null)
    if (payload === null) throw new Error(`aria2 RPC answered HTTP ${response.status}`)
    if (payload.error) throw new Error(`aria2: ${payload.error.message} (${payload.error.code})`)
    if (!response.ok) throw new Error(`aria2 RPC answered HTTP ${response.status}`)
    return payload.result
  }

  addUri(uri, options = {}) {
    return this.call('aria2.addUri', [[uri], options])
  }

  addTorrent(torrentBase64, options = {}) {
    return this.call('aria2.addTorrent', [torrentBase64, [], options])
  }

  tellStatus(gid, keys = null) {
    return keys === null ? this.call('aria2.tellStatus', [gid]) : this.call('aria2.tellStatus', [gid, keys])
  }

  forceRemove(gid) {
    return this.call('aria2.forceRemove', [gid])
  }

  removeDownloadResult(gid) {
    return this.call('aria2.removeDownloadResult', [gid])
  }

  pause(gid) {
    return this.call('aria2.pause', [gid])
  }

  version() {
    return this.call('aria2.getVersion')
  }
}

/** Real-Debrid's own error codes for /unrestrict/link, as far as this app reacts to them. */
const UNSUPPORTED_HOSTER = 26

class UnrestrictError extends Error {
  constructor(message, code) {
    super(message)
    this.name = 'UnrestrictError'
    this.code = code
  }
}

/**
 * Real-Debrid unrestrict: one hoster link in, one direct link out. Only called when the user has
 * saved a token, and never for a direct file or a torrent.
 */
async function unrestrictLink(hosterUrl, token, { fetchImpl = fetch } = {}) {
  if (typeof token !== 'string' || token.length === 0) throw new UnrestrictError('no token saved', 8)
  const response = await fetchImpl(`${REALDEBRID_API}/unrestrict/link`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${token}`,
      'content-type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({ link: hosterUrl }).toString(),
  })
  let payload = null
  try {
    payload = await response.json()
  } catch {
    payload = null
  }
  if (!response.ok || payload === null || typeof payload.download !== 'string') {
    const code = Number(payload?.error_code ?? 0)
    const reason = payload?.error ? String(payload.error) : `HTTP ${response.status}`
    throw new UnrestrictError(`${reason}${code > 0 ? ` (${code})` : ''}`, code)
  }
  return { url: payload.download, fileName: payload.filename || null, size: payload.filesize || null }
}

/** The account behind a token, for the Test button: who it is and whether premium is still on. */
async function realDebridUser(token, { fetchImpl = fetch } = {}) {
  if (typeof token !== 'string' || token.length === 0) throw new UnrestrictError('no token saved', 8)
  const response = await fetchImpl(`${REALDEBRID_API}/user`, {
    headers: { authorization: `Bearer ${token}` },
  })
  const payload = await response.json().catch(() => null)
  if (!response.ok || payload === null) {
    const code = Number(payload?.error_code ?? 0)
    const reason = payload?.error ? String(payload.error) : `HTTP ${response.status}`
    throw new UnrestrictError(`${reason}${code > 0 ? ` (${code})` : ''}`, code)
  }
  return {
    username: String(payload.username || ''),
    type: String(payload.type || ''),
    premiumSeconds: Number(payload.premium || 0),
  }
}

/**
 * archive.org signs a session in with one form post, and answers with the two cookies a browser
 * carries to /download/ plus the account's S3 keys. Only the cookies are kept: they are what a
 * restricted item checks, and the password never touches disk.
 */
async function archiveSignIn(email, password, { fetchImpl = fetch } = {}) {
  const response = await fetchImpl(`${ARCHIVE_XAUTHN}?op=login`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ email: String(email || ''), password: String(password || '') }).toString(),
  })
  const payload = await response.json().catch(() => null)
  if (payload === null) throw new Error(`archive.org answered HTTP ${response.status}`)
  if (payload.success !== true) {
    const values = payload.values || {}
    const reason = String(values.reason || payload.error || 'sign-in failed')
    if (reason === 'account_not_found') throw new Error('No archive.org account has that email.')
    if (reason === 'account_bad_password') throw new Error('That password is not right.')
    if (reason === 'verification_required') {
      throw new Error('That account needs a verification code, which this app cannot ask for.')
    }
    throw new Error(reason)
  }
  const values = payload.values || {}
  const cookies = values.cookies || {}
  return {
    screenname: String(values.screenname || ''),
    cookies: {
      user: String(cookies['logged-in-user'] || ''),
      sig: String(cookies['logged-in-sig'] || ''),
    },
  }
}

/** True for archive.org itself and the item hosts under it, which is where the cookies belong. */
function isArchiveUrl(url) {
  try {
    const host = new URL(String(url || '')).hostname.toLowerCase()
    return host === 'archive.org' || host.endsWith('.archive.org')
  } catch {
    return false
  }
}

/** The Cookie header for a saved archive.org session, or nothing while signed out. */
function archiveCookieHeader(cookies) {
  const user = String((cookies && cookies.user) || '')
  const sig = String((cookies && cookies.sig) || '')
  if (!user || !sig) return ''
  return `logged-in-user=${user}; logged-in-sig=${sig}`
}

/**
 * The header to actually send for one url: nothing unless it is an https archive.org address. An
 * http row, or any other host, must never be able to read the session out of a request.
 */
function archiveCookieHeaderFor(url, cookies) {
  let protocol = ''
  try {
    protocol = new URL(String(url || '')).protocol
  } catch {
    return ''
  }
  if (protocol !== 'https:') return ''
  if (!isArchiveUrl(url)) return ''
  return archiveCookieHeader(cookies)
}

/** Hosters whose links are pages, not files: Real-Debrid has to turn them into a download. */
const HOSTERS = [
  '1fichier.com',
  'uptobox.com',
  'rapidgator.net',
  'ddownload.com',
  'nitroflare.com',
  'turbobit.net',
  'hitfile.net',
  'keep2share.cc',
  'fboom.me',
]

function isHosterLink(url) {
  try {
    const host = new URL(String(url || '')).hostname.toLowerCase().replace(/^www\./, '')
    return HOSTERS.some((hoster) => host === hoster || host.endsWith(`.${hoster}`))
  } catch {
    return false
  }
}

/**
 * `rgsx+torrent://download?source=<torrent url>&path=<file in the torrent>&index=<n>&size=<bytes>`
 *
 * One catalogue row is one file inside a torrent, not the whole torrent: a GameCube collection is a
 * single .torrent of thousands of games. `index` is the file's 1-based position, which is exactly
 * what aria2's `select-file` wants.
 */
function parseTorrentUrl(raw) {
  const value = String(raw || '')
  if (!/^rgsx\+torrent:/i.test(value)) return null
  let parsed = null
  try {
    parsed = new URL(value)
  } catch {
    return null
  }
  const source = String(parsed.searchParams.get('source') || '').trim()
  const relativePath = String(parsed.searchParams.get('path') || '').trim()
  const index = Number(parsed.searchParams.get('index') || 1)
  const bytes = Number(parsed.searchParams.get('size') || 0)
  if (!source) return null
  return {
    source,
    path: relativePath,
    // RGSX numbers torrent files from 1; a row without one asks aria2 for the first file.
    index: Number.isFinite(index) && index >= 1 ? Math.floor(index) : 1,
    bytes: Number.isFinite(bytes) && bytes > 0 ? bytes : 0,
  }
}

module.exports = {
  REALDEBRID_API,
  archiveSignIn,
  isArchiveUrl,
  archiveCookieHeader,
  archiveCookieHeaderFor,
  HOSTERS,
  UNSUPPORTED_HOSTER,
  Aria2Client,
  UnrestrictError,
  unrestrictLink,
  realDebridUser,
  isHosterLink,
  parseTorrentUrl,
}
