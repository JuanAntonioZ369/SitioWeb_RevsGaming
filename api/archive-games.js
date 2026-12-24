/**
 * /api/archive-games
 * Resolución de colecciones (en orden de prioridad):
 *  1. Supabase app_config → fila 'archiveorg_uploader' → busca todos los items del uploader
 *  2. Supabase app_config → filas 'games_solo_id' / 'games_multi_id' → IDs explícitos
 *  3. Auto-discover con ARCHIVEORG_UPLOADER hardcodeado (o env var ARCHIVEORG_UPLOADER)
 *  4. FALLBACK_IDS hardcodeados
 *
 * Para agregar colecciones nuevas: solo súbelas a archive.org con la misma cuenta.
 * El sitio las descubrirá automáticamente en el siguiente request (cache 5 min).
 */

const BASE    = 'https://archive.org'
const HEADERS = { 'User-Agent': 'revsgaming-site/1.0', Accept: 'application/json' }
const ROM_EXT = /\.(iso|bin|cue|zip|7z|rar|rom|nes|sfc|smc|gba|n64|z64|v64|gb|gbc|gg|md|gen|pbp|chd|img|ccd|pce|ws|wsc)$/i

function fetchWithTimeout (url, ms = 8000) {
  const ctrl = new AbortController()
  const t = setTimeout(() => ctrl.abort(), ms)
  return fetch(url, { headers: HEADERS, signal: ctrl.signal }).finally(() => clearTimeout(t))
}

/** Extrae el identifier de una URL de archive.org o lo devuelve tal cual si no es URL */
function extractIdentifier (raw) {
  raw = raw.trim()
  try {
    const url = new URL(raw)
    const parts = url.pathname.split('/').filter(Boolean)
    // /details/IDENTIFIER  o  /download/IDENTIFIER
    const idx = parts.findIndex(p => p === 'details' || p === 'download')
    if (idx !== -1 && parts[idx + 1]) return parts[idx + 1]
  } catch (_) { /* not a URL */ }
  return raw
}

/** Determina el sistema basado en el identifier */
function detectSystem (identifier) {
  const id = identifier.toLowerCase()
  if (id.includes('ps1') || id.includes('psx') || id.includes('playstation')) return 'ps1'
  if (id.includes('snes') || id.includes('super-nes') || id.includes('super_nes')) return 'snes'
  if (id.includes('nes') && !id.includes('snes')) return 'nes'
  if (id.includes('gba') || id.includes('gameboy-advance') || id.includes('game-boy-advance')) return 'gba'
  if (id.includes('n64') || id.includes('nintendo-64') || id.includes('nintendo64')) return 'n64'
  if (id.includes('game-gear') || id.includes('gamegear') || id.includes('sega-game')) return 'gamegear'
  if (id.includes('mame') || id.includes('arcade')) return 'arcade'
  if (id.includes('gb') || id.includes('gameboy') || id.includes('game-boy')) return 'gb'
  return 'other'
}

// Fallback: todas las colecciones del uploader
const FALLBACK_IDS = [
  'ps1-1jugador',
  'ps1-multijugador',
  'SNES-ROMs-Multijugador',
  'nintendo-64-roms-collection',
  'sega-game-gear-roms-collection',
  'mame-arcade-roms-collection'
]

// Email del uploader en archive.org — usado para auto-descubrir colecciones nuevas
const ARCHIVEORG_UPLOADER = 'jazc20070815@gmail.com'
const EXCLUDE_PATTERNS    = ['scph', 'bios', 'firmware']

/** Busca todos los items públicos subidos por el uploader en archive.org */
async function fetchIdentifiersByUploader (uploader) {
  try {
    const query = encodeURIComponent(`uploader:${uploader}`)
    const r = await fetchWithTimeout(
      `${BASE}/advancedsearch.php?q=${query}&fl[]=identifier&rows=200&output=json`,
      6000
    )
    if (!r.ok) return null
    const data = await r.json()
    const ids = (data?.response?.docs || [])
      .map(item => item.identifier)
      .filter(id => !EXCLUDE_PATTERNS.some(p => id.toLowerCase().includes(p)))
    return ids.length > 0 ? ids : null
  } catch {
    return null
  }
}

/** Resuelve la lista de identifiers: Supabase → auto-discover → fallback */
async function resolveIdentifiers () {
  const supabaseUrl = process.env.SUPABASE_URL
  const supabaseKey = process.env.SUPABASE_SERVICE_KEY

  if (supabaseUrl && supabaseKey) {
    try {
      const r = await fetch(`${supabaseUrl}/rest/v1/app_config?select=key,value`, {
        headers: {
          'apikey': supabaseKey,
          'Authorization': `Bearer ${supabaseKey}`,
          'Accept': 'application/json'
        },
        signal: AbortSignal.timeout(5000)
      })
      if (r.ok) {
        const rows = await r.json()

        // Opción 1: uploader configurado en Supabase → auto-descubrir
        const uploaderRow = rows.find(row => row.key === 'archiveorg_uploader')
        if (uploaderRow?.value) {
          const ids = await fetchIdentifiersByUploader(uploaderRow.value)
          if (ids) return ids
        }

        // Opción 2: IDs explícitos en Supabase
        const gameRows = rows.filter(row =>
          row.key === 'games_solo_id' || row.key === 'games_multi_id'
        )
        if (gameRows.length > 0) {
          const identifiers = []
          for (const row of gameRows) {
            for (const url of (row.value || '').split(',')) {
              const id = extractIdentifier(url)
              if (id) identifiers.push(id)
            }
          }
          if (identifiers.length > 0) return identifiers
        }
      }
    } catch (e) {
      console.warn('[archive-games] Supabase error:', e.message)
    }
  }

  // Opción 3: auto-descubrir con uploader hardcodeado
  const uploader = process.env.ARCHIVEORG_UPLOADER || ARCHIVEORG_UPLOADER
  const autoIds = await fetchIdentifiersByUploader(uploader)
  if (autoIds) return autoIds

  // Opción 4: lista hardcodeada como último recurso
  return FALLBACK_IDS
}

/** Obtiene los archivos ROM de un identifier de archive.org */
async function fetchCollection (identifier) {
  try {
    const r = await fetchWithTimeout(`${BASE}/metadata/${identifier}`)
    if (!r.ok) return []
    const meta = await r.json()

    const collectionTitle = meta.metadata?.title || identifier
    const system = detectSystem(identifier)

    const files = (meta.files || []).filter(f => {
      const name = f.name || ''
      return ROM_EXT.test(name) && !name.startsWith('_') && (f.format || '') !== 'Metadata'
    })

    return files.map(f => ({
      identifier,
      collectionTitle,
      filename:    f.name,
      title:       f.name.replace(ROM_EXT, '').replace(/[_]/g, ' ').trim(),
      system,
      size:        f.size ? parseInt(f.size) : 0,
      downloadUrl: `${BASE}/download/${identifier}/${encodeURIComponent(f.name)}`,
      thumbUrl:    `${BASE}/services/img/${identifier}`,
      archiveUrl:  `${BASE}/details/${identifier}`
    }))
  } catch (_) {
    return []
  }
}

export default async function handler (req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*')
  res.setHeader('Cache-Control', 'public, s-maxage=300, stale-while-revalidate=3600')

  try {
    const identifiers = await resolveIdentifiers()

    if (identifiers.length === 0) {
      return res.status(200).json({ games: [] })
    }

    const results = await Promise.all(identifiers.map(fetchCollection))
    const games = results.flat()

    return res.status(200).json({ games })
  } catch (err) {
    return res.status(502).json({ error: err.message })
  }
}
