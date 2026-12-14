import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Own short stereo PCM WAV (440 Hz beep) — not from any music service. */
const root = dirname(fileURLToPath(import.meta.url))
const outDir = join(root, 'fixtures')
mkdirSync(outDir, { recursive: true })

const sampleRate = 48000
const durationSec = 8
const freq = 440
const numSamples = sampleRate * durationSec
const dataSize = numSamples * 2
const buffer = Buffer.alloc(44 + dataSize)

buffer.write('RIFF', 0)
buffer.writeUInt32LE(36 + dataSize, 4)
buffer.write('WAVE', 8)
buffer.write('fmt ', 12)
buffer.writeUInt32LE(16, 16)
buffer.writeUInt16LE(1, 20) // PCM
buffer.writeUInt16LE(1, 22) // mono
buffer.writeUInt32LE(sampleRate, 24)
buffer.writeUInt32LE(sampleRate * 2, 28)
buffer.writeUInt16LE(2, 32)
buffer.writeUInt16LE(16, 34)
buffer.write('data', 36)
buffer.writeUInt32LE(dataSize, 40)

for (let i = 0; i < numSamples; i += 1) {
  const t = i / sampleRate
  const envelope = t < 0.05 ? t / 0.05 : t > durationSec - 0.05 ? (durationSec - t) / 0.05 : 1
  const sample = Math.sin(2 * Math.PI * freq * t) * 0.35 * envelope
  buffer.writeInt16LE(Math.max(-32767, Math.min(32767, Math.floor(sample * 32767))), 44 + i * 2)
}

const outPath = join(outDir, 'tone.wav')
writeFileSync(outPath, buffer)
console.log(JSON.stringify({ outPath, bytes: buffer.length, sampleRate, durationSec, freq }))
