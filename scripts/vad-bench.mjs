#!/usr/bin/env node
// VAD bench — measures utterance segmentation against real speech in real rooms.
//
// WHY THIS EXISTS
// Two attempted VAD fixes both shipped regressions to live calls because the
// synthetic harness could not reproduce them: constant-energy tone and modelled
// word gaps both passed while real captures came back as single words. Tone is
// not speech, and a generated gap is not a reverberation tail.
//
// This builds test audio the standard way for reverberant-speech evaluation
// (Ko et al., ICASSP 2017): clean speech convolved with a MEASURED room impulse
// response, mixed with RECORDED room noise at a set SNR.
//
// DATA (not committed — ~1.4 GB, fetched on demand, delete after use)
//   RIRs + noise  https://www.openslr.org/28/  (Apache 2.0)
//     curl -L -o rirs.zip https://openslr.trmal.net/resources/28/rirs_noises.zip
//     unzip -q rirs.zip 'RIRS_NOISES/real_rirs_isotropic_noises/*' \
//                       'RIRS_NOISES/pointsource_noises/*' -d /tmp/claude-rir
//   Clean speech  https://www.openslr.org/12/  LibriSpeech dev-clean (CC BY 4.0)
//     FLAC; decode with macOS afconvert:
//     afconvert -f WAVE -d LEI16@16000 -c 1 in.flac out.wav
//
// Point RIR_ROOT and SPEECH_ROOT at those directories and run:
//   node scripts/vad-bench.mjs
//
// WHAT IT MEASURES
// Utterances emitted per clip, and their mean duration. A LibriSpeech
// utterance is 5-15 s of near-continuous speech, so 1-3 is right. Zero means
// the segmenter never released the audio; a dozen means it chopped the speech
// into words. Both have been observed in production.
import { createRequire } from 'node:module'
import { readFileSync, readdirSync } from 'node:fs'
const SPEECH = process.env.SPEECH_ROOT || '/tmp/claude-speech'
const require = createRequire('/Users/RalfMersch/Call-Intelligence/')
const { AdaptiveVAD } = require('./src/vad')
const SR = 16000
function readWav(p) {
  const b = readFileSync(p); let o = 12, f = null, d = null
  while (o + 8 <= b.length) { const id = b.toString('ascii', o, o+4), s = b.readUInt32LE(o+4)
    if (id === 'fmt ') f = { ch: b.readUInt16LE(o+10), bits: b.readUInt16LE(o+22) }
    if (id === 'data') { d = b.subarray(o+8, o+8+s); break } o += 8 + s + (s%2) }
  if (!f || !d) return null
  const n = Math.floor(d.length/2/f.ch), out = new Float32Array(n)
  for (let i = 0; i < n; i++) out[i] = d.readInt16LE(i*2*f.ch)/32768
  return out
}
const rms = x => { let s=0; for (let i=0;i<x.length;i++) s+=x[i]*x[i]; return Math.sqrt(s/x.length) }
function conv(sig, rir) { const t = Math.min(rir.length, 3000), o = new Float32Array(sig.length)
  for (let k=0;k<t;k++){ const h=rir[k]; if (Math.abs(h)<1e-5) continue; for (let i=k;i<sig.length;i++) o[i]+=sig[i-k]*h } return o }
const R = process.env.RIR_ROOT || '/tmp/claude-rir/RIRS_NOISES'
const speech = readdirSync(SPEECH).filter(f=>f.endsWith('.wav')).slice(0,6)
const rir = readWav(`${R}/real_rirs_isotropic_noises/${readdirSync(`${R}/real_rirs_isotropic_noises`).find(f=>f.includes('mediumroom'))}`)
const noise = (()=>{ for (const f of readdirSync(`${R}/pointsource_noises`).filter(f=>f.endsWith('.wav'))) { const w=readWav(`${R}/pointsource_noises/${f}`); if (w && w.length>SR*10) return w } })()

function build(clean, snr, targetRms) {
  const wet = conv(clean, rir), lead = SR*3, total = lead + wet.length + SR*2
  const m = new Float32Array(total), g = (rms(wet)/Math.pow(10,snr/20))/(rms(noise)||1)
  for (let i=0;i<total;i++) m[i] = (i>=lead && i-lead<wet.length ? wet[i-lead] : 0) + noise[i%noise.length]*g
  const cur = rms(m)||1, gain = targetRms/32768/cur, buf = Buffer.alloc(total*2)
  for (let i=0;i<total;i++) buf.writeInt16LE(Math.max(-32768,Math.min(32767,Math.round(m[i]*gain*32768))), i*2)
  return buf
}
function count(Vad, pcm, opts) {
  let ends = 0, durations = []
  const v = new Vad({ ...opts, onSpeechEnd: (ms) => { ends++; durations.push(ms) } })
  const per = Math.floor(SR*0.03)*2
  for (let o=0;o+per<=pcm.length;o+=per) v.processChunk(pcm.subarray(o,o+per))
  return { ends, avg: durations.length ? Math.round(durations.reduce((a,b)=>a+b,0)/durations.length) : 0 }
}
console.log('LibriSpeech utterances are ~5-15 s of near-continuous speech: expect 1-3 utterances each.\n')
console.log('SNR dB   utterances/clip   mean duration ms   verdict')

for (const snr of [20, 15, 10, 5, 0]) {
  const a = [], b = []
  for (const sf of speech) {
    const clean = readWav(`${SPEECH}/${sf}`); if (!clean) continue
    const pcm = build(clean, snr, 1800)
    a.push(count(AdaptiveVAD, pcm, {})); b.push(a[a.length - 1])
  }
  const avg = (arr, k) => (arr.reduce((s,x)=>s+x[k],0)/arr.length)
  const verdict = (u) => u === 0 ? 'NO BOUNDARY' : u > 8 ? 'FRAGMENTED' : 'ok'
  console.log(
    String(snr).padEnd(8),
    avg(a, 'ends').toFixed(1).padEnd(17),
    String(Math.round(avg(a, 'avg'))).padEnd(18),
    verdict(avg(a, 'ends'))
  )
}
