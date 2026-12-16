'use strict'

// The games folder the whole family shares.
//
// This is deliberately not a shared module: every NetStar Shell program is built and shipped on its own,
// and this is the same few lines reading the one file Settings → Advanced owns — the games folder,
// any drive pools and the emulators folder. RGSX only needs the first: a download lands in the same
// ROM root the library scans and Setup filled with platform folders.

const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { app } = require('electron')

function defaults() {
  const home = os.homedir()
  return {
    romsRoot: path.join(home, 'NetStar Shell', 'ROMs'),
    emulatorsRoot: path.join(home, 'NetStar Shell', 'Emulators'),
    pools: [],
  }
}

/** The shell's shared settings file, whichever NetStar Shell program is asking. */
function file() {
  return path.join(app.getPath('appData'), 'netstar-shell', 'gaming.json')
}

function absolute(value) {
  const text = String(value || '').trim()
  return text.length === 0 ? '' : path.resolve(text)
}

function normalize(settings = {}) {
  const base = defaults()
  const romsRoot = absolute(settings.romsRoot) || base.romsRoot
  const pools = []
  for (const folder of Array.isArray(settings.pools) ? settings.pools : []) {
    const target = absolute(folder)
    if (target.length === 0) continue
    if (target.toLowerCase() === romsRoot.toLowerCase()) continue
    if (pools.some((pool) => pool.toLowerCase() === target.toLowerCase())) continue
    pools.push(target)
  }
  return {
    romsRoot,
    emulatorsRoot: absolute(settings.emulatorsRoot) || base.emulatorsRoot,
    pools,
  }
}

function persist(settings) {
  fs.mkdirSync(path.dirname(file()), { recursive: true })
  fs.writeFileSync(file(), `${JSON.stringify(settings, null, 2)}\n`, 'utf8')
  return settings
}

function stored() {
  try {
    const raw = JSON.parse(fs.readFileSync(file(), 'utf8'))
    return raw !== null && typeof raw === 'object' ? raw : {}
  } catch {
    return {}
  }
}

function read() {
  return normalize(stored())
}

function write(patch = {}) {
  return persist(normalize({ ...read(), ...patch }))
}

module.exports = { defaults, file, read, write, normalize }
