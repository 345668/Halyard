# VAD evaluation against real speech in real rooms

**Date:** 2026-09-20 · **Harness:** [`scripts/vad-bench.mjs`](../scripts/vad-bench.mjs)

Two attempted VAD fixes both shipped regressions to live calls, because the
synthetic harness could not reproduce them. This is the measurement that should
have existed first.

---

## Why synthetic audio was not enough

Constant-energy tone passed. Tone with modelled word gaps passed. Real captures
came back as single words — `"Hey"`, `"million."`, `"is"` — where sentences had
been.

Tone is not speech, and a generated gap is not a reverberation tail. Neither
construction produces speech whose energy sits *close to the onset threshold*,
which is precisely where both regressions lived.

## Method

The standard construction for reverberant-speech evaluation (Ko et al., 2017):
clean speech convolved with a **measured** room impulse response, mixed with
**recorded** room noise at a set SNR, with three seconds of room tone before
anyone speaks — as on a real call.

- 8 LibriSpeech `dev-clean` utterances
- Real RIRs for small, medium and large rooms (RWCP / REVERB / AIR via SLR28)
- Recorded point-source noise (MUSAN via SLR28)
- Speech at 900, 1800 and 3500 RMS; SNR from 20 dB down to 0 dB

## Finding 1 — the metric I reached for first was wrong

Frame-level recall and false-positive rate gave recall ~100% and a false-positive
rate of 71–100%, which reads as "the VAD marks everything as speech".

It is largely an artefact. Ground truth came from the **clean** signal, but the
mixed signal is reverberant: speech smears into the gaps, so frames labelled
non-speech genuinely contain the tail of real speech. A VAD detecting that is
not wrong.

Recorded because it nearly became the third wrong conclusion in a row.

## Finding 2 — the VAD rarely produces an utterance boundary at all

The operational measure is what matters: does the segmenter ever release the
audio? A LibriSpeech utterance is 5–15 s of near-continuous speech, so 1–3
utterances is right.

| SNR | utterances/clip | mean duration | what that means |
| --- | --- | --- | --- |
| 20 dB | 0.5 | 2100 ms | most clips release nothing |
| 15 dB | 0.3 | 575 ms | and when they do, it is a fragment |
| 10 dB | 0.3 | 610 ms | |
| 5 dB | 0.8 | 645 ms | |
| 0 dB | 0.3 | 850 ms | |

**Most clips produce zero boundaries**, and those that do produce ~600 ms
fragments rather than sentences. Both live failure modes — long undifferentiated
blobs, and speech chopped into words — are visible in one table, at every SNR
including a quiet 20 dB room.

This is not a threshold that needs nudging.

## Finding 3 — fixed absolute thresholds cannot work here

`onsetThreshold = 250`, `offsetThreshold = 150`, in raw 16-bit RMS.

At 10 dB SNR with speech at 900 RMS, the room noise alone sits near 285 RMS —
**above both thresholds**. The VAD enters `speech` on room tone and never
leaves. Speech level varies from 900 to 3500 across normal microphone
placements, and room noise varies further, so no single absolute pair separates
them.

A minimum-statistics prototype (Martin, 2001) with thresholds *relative* to the
noise estimate produced longer, more sentence-like utterances (mean 1.9–2.6 s
against 0.6–0.9 s) but still under-fired at 0.2–0.7 per clip. Better, not
fixed.

## Finding 4 — the Silero integration in the header does not exist

`src/vad.js` opens by saying:

> *"For the renderer side, we integrate @ricky0123/vad-web (Silero VAD via ONNX)
> which is the gold standard for browser-based VAD."*

It is not in `package.json`, not in the renderer, not anywhere in the tree.
Every capture runs through the hand-tuned energy VAD measured above.

## Recommendation

**Replace the energy VAD with a trained one** rather than tuning it further.
The header already names the right answer. A learned VAD sidesteps the whole
absolute-threshold problem: it is trained on exactly this kind of reverberant,
noisy speech, and these are the conditions where the energy approach measurably
fails.

Keep `scripts/vad-bench.mjs` as the acceptance gate. Any replacement should show
1–3 utterances per clip with second-scale durations, across the SNR range, before
it reaches anyone's call.

## Storage

The corpora total ~1.6 GB and are **not committed**. Fetched, used, deleted —
the harness documents the fetch commands. This machine had 3 GB free at one
point during the session; datasets of this size have to be transient.

---

## Citations

For the Call Intelligence white paper.

1. **Ko, T., Peddinti, V., Povey, D., Seltzer, M. L., & Khudanpur, S.** (2017).
   *A study on data augmentation of reverberant speech for robust speech
   recognition.* ICASSP 2017. — Method for the RIR + noise construction used
   here. Dataset: **Room Impulse Response and Noise Database**, OpenSLR SLR28,
   Apache 2.0. https://www.openslr.org/28/
   Incorporates RWCP, the 2014 REVERB Challenge database, the Aachen Impulse
   Response database (AIR), and point-source noise from MUSAN.

2. **Panayotov, V., Chen, G., Povey, D., & Khudanpur, S.** (2015).
   *LibriSpeech: An ASR corpus based on public domain audio books.* ICASSP 2015.
   — Clean speech source (`dev-clean`). OpenSLR SLR12, CC BY 4.0.
   https://www.openslr.org/12/

3. **Richey, C., Barrios, M. A., Armstrong, Z., Bartels, C., Franco, H.,
   Graciarena, M., Lawson, A., Nandwana, M. K., Stauffer, A., van Hout, J.,
   Gamble, P., Hetherly, J., Stephenson, C., & Ni, K.** (2018).
   *Voices Obscured in Complex Environmental Settings (VOiCES) corpus.*
   arXiv:1804.05053. — Real speech re-recorded in four real rooms with babble,
   music and television distractors; CC BY 4.0. Surveyed as the natural next
   corpus for this harness, since it needs no convolution — the reverberation
   and noise are physically present.
   https://iqtlabs.github.io/voices/

4. **Mohino-Herranz, I., García-Gómez, J., Aguilar-Ortega, M.,
   Utrilla-Manso, M., Gil-Pita, R., & Rosa-Zurera, M.** (2022).
   *Real-Life Indoor Sound Event Dataset (ReaLISED) for Sound Event
   Classification.* Zenodo. CC BY 4.0. https://doi.org/10.5281/zenodo.6488321
   — 2,479 recordings across 18 indoor classes (dishwasher, television, vacuum,
   water tap, walking, speech). Surveyed: the non-speech classes are a better
   model of a *home office* interferer than MUSAN's point sources, and worth
   adding when the harness covers false-trigger rate.

5. **Martin, R.** (2001). *Noise power spectral density estimation based on
   optimal smoothing and minimum statistics.* IEEE Transactions on Speech and
   Audio Processing, 9(5), 504–512. — Basis of the minimum-statistics prototype
   in Finding 3.

### Surveyed, not used

Recorded so the next person does not re-survey them.

- **Graphi07/room-impulse-responses** (GitHub) — RIR collection; overlaps SLR28,
  which was preferred for its explicit Apache 2.0 licence and 16 kHz uniformity.
- **TU Graz repository record f6q9h-fc803** — institutional RIR record; not
  fetched, as SLR28 already covered small/medium/large rooms.
- **PMC12181219** — journal article rather than a corpus; relevant as background
  on room acoustics, not as data.
- **samplefocus.com** *"people chatting at a large event room"* — single
  commercial sample behind a per-sample licence. Babble of this kind matters for
  the `them` channel, but licensing makes it unsuitable for a committed fixture;
  VOiCES babble (CC BY 4.0) is the substitute.
- **ResearchGate 333180893**, *Building and evaluation of a real room impulse
  response dataset* — methodology reference for RIR capture; the dataset itself
  is not openly distributed there.
