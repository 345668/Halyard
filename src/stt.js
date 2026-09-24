// Speech-to-text factory. Decoupled from the LLM provider because Anthropic has
// no audio API — we transcribe with whatever audio-capable key is available, and
// fall back across providers. Returns { text, provider } or { text:'', error }.
const { pcmToWav } = require('./wav');
const { formatProviderErrorMessage, isQuotaError, CURRENT_GEMINI_DEFAULT } = require('./llm');

const BASE_VOCAB = 'CI/CD, Docker, Kubernetes, Terraform, Jenkins, AWS, Azure, GCP, ' +
  'CodeCommit, CodePipeline, CodeBuild, CodeDeploy, DevOps, SRE, microservices, deployment, ' +
  'pipeline, container, orchestration, Ansible, Prometheus, Grafana, Helm, EKS, ECS, Lambda, ' +
  'S3, EC2, IAM, GitHub Actions, GitLab, Kafka, PostgreSQL, Redis, MongoDB, REST API, gRPC';

function looksLikeHallucination(raw) {
  const trimmed = (raw || '').trim();
  if (!trimmed) return true;
  // Musical notes are as common a silence artefact as "thank you" and are not
  // Emoji_Presentation, so the pictographic classes alone let ♪♪ straight
  // through into transcripts.
  if (/^[\p{Emoji_Presentation}\p{Extended_Pictographic}\u2669-\u266F\s]+$/u.test(trimmed)) return true;

  // Whisper emits these in runs on silence — "Thank you for watching. Thanks
  // for watching. Bye!" arrived as ONE turn, and an exact-match set cannot see
  // it. A turn is an artefact when every sentence in it is one.
  const sentences = trimmed
    .split(/(?<=[.!?…])\s+/)
    .map((part) => part.replace(/[.,!?…♪♫\s]+$/g, '').replace(/^[\s♪♫]+/g, '').trim().toLowerCase())
    .filter(Boolean);
  if (!sentences.length) return true;
  return sentences.every((sentence) => ARTIFACTS.has(sentence));
}

const ARTIFACTS = new Set([
  'thank you', 'thank you very much', 'thank you so much', 'thanks', 'thanks a lot',
  'thank you for watching', 'thanks for watching', 'thank you for listening',
  'please subscribe', 'like and subscribe', 'subscribe',
  'bye-bye', 'bye bye', 'bye', 'goodbye', 'see you', 'see you next time',
  'you', 'okay', 'ok', 'mm-hmm', 'mmhmm', 'uh', 'um',
]);

function buildVocabPrompt(settings) {
  const s = settings || {};
  // Names and terms from the résumé and job description help the recogniser,
  // but they are personal documents: they leave the machine only while the
  // interview skill that owns them is on (the same rule as the prompts,
  // src/skills.js). Before 2026-09-24 they went to every cloud transcription
  // request.
  const interview = !!(s.skills && s.skills.interview === true);
  const text = interview ? (s.resumeText || '') + ' ' + (s.jobDescription || '') : '';
  const proper = Array.from(new Set(text.match(/\b([A-Z][a-zA-Z0-9+.#]{2,}|[A-Z]{2,6})\b/g) || []));
  let prompt = BASE_VOCAB + (proper.length ? ', ' + proper.slice(0, 60).join(', ') : '');
  if (prompt.length > 850) prompt = prompt.slice(0, 850);
  return prompt;
}

async function transcribeOpenAI(apiKey, wav, model, baseURL, prompt) {
  const OpenAI = require('openai');
  const toFile = OpenAI.toFile || require('openai/uploads').toFile;
  const client = new OpenAI({ apiKey, baseURL });
  const file = await toFile(wav, 'audio.wav', { type: 'audio/wav' });
  const res = await client.audio.transcriptions.create({
    file,
    model: model || 'whisper-1',
    language: 'en',
    temperature: 0,
    prompt: prompt || ''
  });
  return (res.text || '').trim();
}

async function transcribeGemini(apiKey, wav) {
  const { GoogleGenAI } = require('@google/genai');
  const ai = new GoogleGenAI({ apiKey });
  const res = await ai.models.generateContent({
    model: CURRENT_GEMINI_DEFAULT,
    contents: [{ role: 'user', parts: [
      { text: 'Transcribe this audio verbatim. Return only the spoken words with no commentary. If there is no clear speech, return an empty response.' },
      { inlineData: { mimeType: 'audio/wav', data: wav.toString('base64') } }
    ] }]
  });
  return ((res && res.text) || '').trim();
}

function createSTT(settings) {
  const keys = settings.apiKeys || {};
  const selectedProvider = settings.sttProvider || 'auto';
  const vocabPrompt = buildVocabPrompt(settings);
  const chain = [];
  if ((selectedProvider === 'auto' || selectedProvider === 'openai') && keys.openai) {
    chain.push({ p: 'openai', fn: (wav) => transcribeOpenAI(keys.openai, wav, settings.sttModel, undefined, vocabPrompt) });
  }
  if ((selectedProvider === 'auto' || selectedProvider === 'groq') && keys.groq) {
    chain.push({ p: 'groq', fn: (wav) => transcribeOpenAI(keys.groq, wav, 'whisper-large-v3-turbo', 'https://api.groq.com/openai/v1', vocabPrompt) });
  }
  if ((selectedProvider === 'auto' || selectedProvider === 'gemini') && keys.gemini) {
    chain.push({ p: 'gemini', fn: (wav) => transcribeGemini(keys.gemini, wav) });
  }
  if (keys.openai && chain.length > 1) chain.unshift(chain.splice(chain.findIndex((c) => c.p === 'openai'), 1)[0]);

  /**
   * Why this path cannot transcribe, in the caller's terms.
   *
   * This builds a chain of CLOUD providers only — local Whisper runs through
   * src/local-whisper-transcriber.js on a separate path, and audio never
   * reaches here while it is running (see routeAudio in main.js). So an empty
   * chain means two very different things, and saying "add a cloud key" for
   * both of them told a local-only install to go and buy a key it had
   * deliberately avoided needing.
   */
  const unavailableReason = chain.length
    ? null
    : selectedProvider === 'local'
      ? 'Local Whisper is selected but is not running. Check the runtime and model under Settings → Audio; no audio was sent anywhere.'
      : selectedProvider !== 'auto'
        ? `${selectedProvider} is selected for transcription but has no API key. Add one in Settings, or switch provider.`
        : 'No transcription key set. Add an OpenAI (Whisper), Deepgram, or Gemini key in Settings to enable listening. Screen/LeetCode features work without it.';

  let disabledUntil = 0;
  let lastProvider = null;

  return {
    available: chain.length > 0,
    providers: chain.map((c) => c.p),
    selectedProvider,
    unavailableReason,
    async transcribe(pcm) {
      if (!chain.length || !pcm || pcm.length < 3200) return { text: '' };
      const now = Date.now();
      if (disabledUntil && now < disabledUntil) return { text: '', error: { provider: lastProvider, message: `Temporary ${lastProvider || 'provider'} quota or rate-limit; waiting 30s before retrying.` } };
      const wav = pcmToWav(pcm, 16000, 1);
      let lastErr = null;
      for (const c of chain) {
        try {
          const text = await c.fn(wav);
          disabledUntil = 0;
          lastProvider = c.p;
          if (looksLikeHallucination(text)) return { text: '', provider: c.p };
          return { text, provider: c.p };
        } catch (e) {
          // Shares detection/wording with the LLM error path (src/llm.js) so a
          // 404 (dead/misspelled model) or 429 (quota) reads the same whether it
          // came from a chat request or a transcription request.
          const quota = isQuotaError(e);
          const message = formatProviderErrorMessage(e, c.p);
          lastErr = { status: e && e.status, code: e && e.code, message, provider: c.p };
          if (quota) {
            lastProvider = c.p;
            disabledUntil = now + 30000;
            break;
          }
        }
      }
      return { text: '', error: lastErr };
    }
  };
}

module.exports = { createSTT, looksLikeHallucination, buildVocabPrompt };
