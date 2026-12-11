/**
 * Network/TLS diagnostics for zaycev.net — no TLS verify bypass.
 */
import { chromium } from 'playwright'
import { writeFileSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import dns from 'node:dns/promises'
import net from 'node:net'
import tls from 'node:tls'

const root = dirname(fileURLToPath(import.meta.url))
const outDir = join(root, 'artifacts', 'diag')
mkdirSync(outDir, { recursive: true })

const hosts = ['zaycev.net', 'www.zaycev.net', 'img.zaycev.net', 'api.zaycev.net']
const report = {
  startedAt: new Date().toISOString(),
  envProxy: {
    HTTP_PROXY: process.env.HTTP_PROXY ?? null,
    HTTPS_PROXY: process.env.HTTPS_PROXY ?? null,
    ALL_PROXY: process.env.ALL_PROXY ?? null,
    NO_PROXY: process.env.NO_PROXY ?? null,
    http_proxy: process.env.http_proxy ?? null,
    https_proxy: process.env.https_proxy ?? null,
  },
  dns: {},
  tcp: {},
  tls: {},
  fetch: {},
  playwright: {},
  chromeChannel: {},
  notes: [],
}

function note(msg) {
  report.notes.push(msg)
  console.log(`[diag] ${msg}`)
}

async function resolveHost(host) {
  const result = { A: [], AAAA: [], error: null }
  try {
    result.A = await dns.resolve4(host)
  } catch (error) {
    result.A_error = String(error.code || error.message)
  }
  try {
    result.AAAA = await dns.resolve6(host)
  } catch (error) {
    result.AAAA_error = String(error.code || error.message)
  }
  return result
}

function tcpConnect(host, port, family) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port, family, timeout: 8000 })
    const started = Date.now()
    socket.on('connect', () => {
      const ms = Date.now() - started
      socket.end()
      resolve({ ok: true, ms, family })
    })
    socket.on('timeout', () => {
      socket.destroy()
      resolve({ ok: false, error: 'timeout', family })
    })
    socket.on('error', (error) => {
      resolve({ ok: false, error: error.code || error.message, family })
    })
  })
}

function tlsHandshake(host, servername = host) {
  return new Promise((resolve) => {
    const started = Date.now()
    const socket = tls.connect(
      {
        host,
        port: 443,
        servername,
        rejectUnauthorized: true,
        minVersion: 'TLSv1.2',
        ALPNProtocols: ['http/1.1', 'h2'],
      },
      () => {
        const info = {
          ok: true,
          ms: Date.now() - started,
          protocol: socket.getProtocol(),
          authorized: socket.authorized,
          authorizationError: socket.authorizationError || null,
          alpn: socket.alpnProtocol || null,
          peerCert: (() => {
            const c = socket.getPeerCertificate()
            return c
              ? {
                  subject: c.subject,
                  issuer: c.issuer,
                  valid_to: c.valid_to,
                }
              : null
          })(),
        }
        socket.end()
        resolve(info)
      },
    )
    socket.setTimeout(10000)
    socket.on('timeout', () => {
      socket.destroy()
      resolve({ ok: false, error: 'timeout' })
    })
    socket.on('error', (error) => {
      resolve({
        ok: false,
        error: error.code || error.message,
        reason: error.reason || null,
      })
    })
  })
}

async function fetchHead(url) {
  const started = Date.now()
  try {
    const response = await fetch(url, {
      method: 'GET',
      redirect: 'follow',
      headers: { Accept: 'text/html,application/json,*/*' },
    })
    const text = await response.text()
    return {
      ok: response.ok,
      status: response.status,
      ms: Date.now() - started,
      contentType: response.headers.get('content-type'),
      xfo: response.headers.get('x-frame-options'),
      csp: response.headers.get('content-security-policy'),
      bodyLen: text.length,
      titleHint: (text.match(/<title[^>]*>([^<]*)/i) || [])[1] || null,
    }
  } catch (error) {
    return {
      ok: false,
      ms: Date.now() - started,
      error: error.cause?.code || error.code || error.message,
      cause: error.cause ? String(error.cause.message || error.cause) : null,
    }
  }
}

async function playwrightGoto(label, launchOptions, url) {
  const started = Date.now()
  let browser
  try {
    browser = await chromium.launch(launchOptions)
    const context = await browser.newContext({
      locale: 'ru-RU',
      viewport: { width: 1280, height: 900 },
    })
    // Do not ignore HTTPS errors.
    const page = await context.newPage()
    const response = await page.goto(url, {
      waitUntil: 'domcontentloaded',
      timeout: 30000,
    })
    const title = await page.title()
    const shot = join(outDir, `${label}.png`)
    await page.screenshot({ path: shot, fullPage: true })
    const result = {
      ok: true,
      ms: Date.now() - started,
      status: response?.status() ?? null,
      url: page.url(),
      title,
      screenshot: shot,
    }
    await browser.close()
    return result
  } catch (error) {
    if (browser) {
      try {
        await browser.close()
      } catch {
        // ignore
      }
    }
    return {
      ok: false,
      ms: Date.now() - started,
      error: String(error.message || error).split('\n')[0],
    }
  }
}

function winHttpProxy() {
  try {
    const raw = execFileSync(
      'reg',
      [
        'query',
        'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings',
        '/v',
        'ProxyEnable',
      ],
      { encoding: 'utf8' },
    )
    const server = execFileSync(
      'reg',
      [
        'query',
        'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings',
        '/v',
        'ProxyServer',
      ],
      { encoding: 'utf8' },
    )
    return { ProxyEnable: raw.trim(), ProxyServer: server.trim() }
  } catch (error) {
    return { error: String(error.message || error) }
  }
}

async function main() {
  report.winHttpProxy = winHttpProxy()
  note(`env proxy keys: ${JSON.stringify(report.envProxy)}`)

  for (const host of hosts) {
    report.dns[host] = await resolveHost(host)
    note(`DNS ${host}: A=${(report.dns[host].A || []).join(',')} AAAA=${(report.dns[host].AAAA || []).join(',') || 'none'}`)
  }

  for (const host of hosts) {
    report.tcp[host] = {
      ipv4: await tcpConnect(host, 443, 4),
      ipv6: await tcpConnect(host, 443, 6),
    }
    note(
      `TCP ${host}: v4=${JSON.stringify(report.tcp[host].ipv4)} v6=${JSON.stringify(report.tcp[host].ipv6)}`,
    )
  }

  for (const host of hosts) {
    report.tls[host] = await tlsHandshake(host)
    note(`TLS ${host}: ${JSON.stringify(report.tls[host])}`)
  }

  for (const url of [
    'https://zaycev.net/',
    'https://www.zaycev.net/',
    'https://img.zaycev.net/static/97782/zayac.png',
    'https://api.zaycev.net/external/top?page=1',
  ]) {
    report.fetch[url] = await fetchHead(url)
    note(`fetch ${url}: ${JSON.stringify(report.fetch[url])}`)
  }

  // Compare "standard" allowed destinations
  for (const url of [
    'https://example.com/',
    'https://www.google.com/',
    'https://github.com/',
  ]) {
    report.fetch[url] = await fetchHead(url)
    note(`control fetch ${url}: status=${report.fetch[url].status || report.fetch[url].error}`)
  }

  report.playwright.headless = await playwrightGoto(
    'pw-headless-home',
    { headless: true },
    'https://zaycev.net/',
  )
  note(`playwright headless: ${JSON.stringify(report.playwright.headless)}`)

  report.playwright.headlessControl = await playwrightGoto(
    'pw-headless-example',
    { headless: true },
    'https://example.com/',
  )
  note(`playwright control example.com: ${JSON.stringify(report.playwright.headlessControl)}`)

  report.chromeChannel = await playwrightGoto(
    'pw-chrome-channel-home',
    { channel: 'chrome', headless: true },
    'https://zaycev.net/',
  )
  note(`chrome channel: ${JSON.stringify(report.chromeChannel)}`)

  report.finishedAt = new Date().toISOString()
  const path = join(outDir, 'network-report.json')
  writeFileSync(path, JSON.stringify(report, null, 2))
  console.log(`wrote ${path}`)
}

main().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
