import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { after, before, test } from 'node:test'
import { createServer } from 'vite'

let vite
let config
let messages
let inferenceSource
let errors
let onDevice

before(async () => {
  vite = await createServer({
    configFile: false,
    envDir: false,
    root: fileURLToPath(new URL('..', import.meta.url)),
    logLevel: 'silent',
    server: { middlewareMode: true },
    appType: 'custom',
  })
  config = await vite.ssrLoadModule('/src/ai/assistantConfig.ts')
  messages = await vite.ssrLoadModule('/src/ai/assistantMessages.ts')
  inferenceSource = await vite.ssrLoadModule('/src/ai/inferenceSource.ts')
  errors = await vite.ssrLoadModule('/src/ai/assistantErrors.ts')
  onDevice = await vite.ssrLoadModule('/src/ai/onDevice.ts')
})

after(async () => {
  await vite?.close()
})

/* ----------------------------- AI routing ----------------------------- */

test('cloud-first hybrid routing is configured with PREFER_IN_CLOUD and a supported cloud model', () => {
  assert.equal(config.ASSISTANT_INFERENCE_MODE, 'prefer_in_cloud')
  assert.equal(config.ASSISTANT_CLOUD_MODEL, 'gemini-3.8-flash')
  assert.ok(config.ASSISTANT_SYSTEM_INSTRUCTION.length > 0)
})

test('Firebase AI Logic wiring uses Gemini Developer API + PREFER_IN_CLOUD, no direct client, no keys, no App Check weakening', async () => {
  const source = await readFile(new URL('../src/firebase/aiLogic.ts', import.meta.url), 'utf8')

  assert.match(source, /from 'firebase\/ai'/)
  assert.match(source, /getAI\(/)
  assert.match(source, /getGenerativeModel\(/)
  assert.match(source, /GoogleAIBackend/)
  assert.match(source, /InferenceMode\.PREFER_IN_CLOUD/)
  assert.match(source, /mode:\s*InferenceMode\.PREFER_IN_CLOUD/)
  assert.match(source, /ASSISTANT_CLOUD_MODEL/)
  assert.match(source, /getFirebaseServices/)
  assert.match(source, /initializeDeviceModel/)

  // No separate/direct Gemini API client, no hardcoded keys, no App Check bypass.
  assert.doesNotMatch(source, /generativelanguage\.googleapis\.com/i)
  assert.doesNotMatch(source, /apiKey\s*:/i)
  assert.doesNotMatch(source, /VITE_GEMINI|GEMINI_API_KEY/i)
  assert.doesNotMatch(source, /X-Firebase-AppCheck/i)
  assert.doesNotMatch(source, /appCheck\.getToken|FIREBASE_APPCHECK_DEBUG_TOKEN/i)

  // Not intentionally routing everything on-device; not disabling cloud fallback.
  assert.doesNotMatch(source, /InferenceMode\.ONLY_ON_DEVICE/)
  assert.doesNotMatch(source, /InferenceMode\.ONLY_IN_CLOUD/)
  assert.doesNotMatch(source, /InferenceMode\.PREFER_ON_DEVICE/)

  // No raw Chrome Prompt API inference is implemented here.
  assert.doesNotMatch(source, /LanguageModel\.create|\.promptStreaming\(|\.prompt\(/)
})

test('cloud multi-turn history is composed from user/assistant messages in Firebase Content shape', () => {
  const history = messages.composeCloudHistory([
    { role: 'user', content: 'What is photosynthesis?' },
    { role: 'assistant', content: 'Plants convert light to energy.' },
    { role: 'user', content: '   ' }, // dropped: empty
    { role: 'user', content: 'Explain chlorophyll.' },
  ])
  assert.deepEqual(history, [
    { role: 'user', parts: [{ type: 'text', text: 'What is photosynthesis?' }] },
    { role: 'model', parts: [{ type: 'text', text: 'Plants convert light to energy.' }] },
    { role: 'user', parts: [{ type: 'text', text: 'Explain chlorophyll.' }] },
  ])
})

test('cloud history keeps the newest turns and never starts with a model turn', () => {
  const list = []
  for (let i = 0; i < 10; i += 1) list.push({ role: i % 2 === 0 ? 'user' : 'assistant', content: `m${i}` })
  const history = messages.composeCloudHistory(list, 4)
  assert.equal(history.length <= 4, true)
  assert.equal(history[0].role, 'user')
  assert.equal(history.at(-1).parts[0].text, 'm9')
})

test('on-device context is single-turn and trimmed to local limits', () => {
  const history = []
  for (let i = 0; i < 50; i += 1) history.push({ role: 'user', content: 'x'.repeat(1000) })
  const trimmed = messages.trimHistoryForLocalContext(history, 3000)
  const total = trimmed.reduce((n, m) => n + m.content.length, 0)
  assert.ok(total <= 3000 + 100, `trimmed total ${total}`)
  assert.ok(trimmed.length < history.length)

  const prompt = messages.buildLocalSingleTurnPrompt(
    [{ role: 'user', content: 'Earlier question' }, { role: 'assistant', content: 'Earlier answer' }],
    'Follow-up question?',
  )
  assert.match(prompt, /Follow-up question\?/)
  assert.match(prompt, /Earlier answer/)
  assert.equal(messages.estimateTokens('12345678'), 2)
  assert.ok(config.ON_DEVICE_MAX_CONTEXT_TOKENS === 9216)
})

test('runAssistantTurn streams chunks, returns full text, uses ACTUAL inference source', async () => {
  const chunks = [
    { text: () => 'Hello', inferenceSource: 'in_cloud' },
    { text: () => ', world', inferenceSource: 'in_cloud' },
  ]
  const progress = []
  const chat = {
    sendMessageStream: async (request) => {
      assert.equal(request, 'hi')
      return {
        stream: (async function* () { for (const c of chunks) yield c })(),
        response: Promise.resolve({ text: () => 'Hello, world', inferenceSource: 'in_cloud' }),
      }
    },
  }
  const result = await messages.runAssistantTurn(chat, 'hi', { onProgress: (t) => progress.push(t) })
  assert.equal(result.text, 'Hello, world')
  assert.equal(result.inferenceSource, 'in_cloud')
  assert.deepEqual(progress, ['Hello', 'Hello, world'])
})

test('runAssistantTurn reports on-device source when Firebase reports ON_DEVICE', async () => {
  const chat = {
    sendMessageStream: async () => ({
      stream: (async function* () { yield { text: () => 'local answer', inferenceSource: 'on_device' } })(),
      response: Promise.resolve({ text: () => 'local answer', inferenceSource: 'on_device' }),
    }),
  }
  const result = await messages.runAssistantTurn(chat, 'question')
  assert.equal(result.inferenceSource, 'on_device')
})

test('runAssistantTurn does not invent a source when none is reported', async () => {
  const chat = {
    sendMessageStream: async () => ({
      stream: (async function* () { yield { text: () => 'answer' } })(),
      response: Promise.resolve({ text: () => 'answer' }),
    }),
  }
  const result = await messages.runAssistantTurn(chat, 'question')
  assert.equal(result.inferenceSource, 'unknown')
})

test('runAssistantTurn propagates cloud errors and rejects empty/blocked responses', async () => {
  const failing = { sendMessageStream: async () => { throw Object.assign(new Error('nope'), { name: 'FirebaseError', code: 'fetch-error' }) } }
  await assert.rejects(() => messages.runAssistantTurn(failing, 'q'), /nope/)

  const empty = {
    sendMessageStream: async () => ({
      stream: (async function* () { /* no chunks */ })(),
      response: Promise.resolve({ text: () => '', inferenceSource: 'in_cloud' }),
    }),
  }
  await assert.rejects(() => messages.runAssistantTurn(empty, 'q'), /empty response/i)

  await assert.rejects(() => messages.runAssistantTurn(failing, '   '), /empty message/i)
})

test('blocked stream chunks do not crash text extraction', () => {
  assert.equal(messages.safeChunkText({ text: () => { throw new Error('blocked') } }), '')
})

/* --------------------------- error handling --------------------------- */

test('no internet connection is explained', () => {
  const mapped = errors.mapAssistantError(new TypeError('Failed to fetch'))
  assert.equal(mapped.kind, 'offline')
  assert.match(mapped.message, /connection|offline|internet/i)
  assert.equal(mapped.retryable, true)
})

test('cloud request failure maps to cloud-fetch', () => {
  const mapped = errors.mapAssistantError(Object.assign(new Error('Error fetching from ...'), { name: 'FirebaseError', code: 'fetch-error', customErrorData: { status: 500 } }))
  assert.equal(mapped.kind, 'cloud-fetch')
})

test('quota / rate-limit exhaustion maps to cloud-quota', () => {
  const mapped = errors.mapAssistantError(Object.assign(new Error('[429] Resource has been exhausted'), { name: 'FirebaseError', code: 'fetch-error', customErrorData: { status: 429 } }))
  assert.equal(mapped.kind, 'cloud-quota')
  assert.match(mapped.message, /quota|rate limit/i)
  assert.equal(mapped.retryable, true)
})

test('authentication / permission errors map to cloud-auth', () => {
  for (const status of [401, 403]) {
    const mapped = errors.mapAssistantError(Object.assign(new Error('unauthenticated'), { name: 'FirebaseError', code: 'fetch-error', customErrorData: { status } }))
    assert.equal(mapped.kind, 'cloud-auth', `status ${status}`)
  }
  assert.equal(errors.mapAssistantError(Object.assign(new Error('permission denied'), { code: 'auth/user-token-expired' })).kind, 'cloud-auth')
})

test('Firebase App Check rejection maps to app-check', () => {
  const mapped = errors.mapAssistantError(Object.assign(new Error('App Check token is invalid'), { name: 'FirebaseError', code: 'fetch-error', customErrorData: { status: 403 } }))
  assert.equal(mapped.kind, 'app-check')
  assert.match(mapped.message, /App Check/i)
  assert.doesNotMatch(JSON.stringify(mapped), /debug token|secret/i)
})

test('Firebase AI Logic API-not-enabled maps to cloud-auth', () => {
  const mapped = errors.mapAssistantError(Object.assign(new Error('The Firebase AI API is not enabled'), { name: 'FirebaseError', code: 'api-not-enabled' }))
  assert.equal(mapped.kind, 'cloud-auth')
})

test('missing Firebase configuration maps to cloud-auth without exposing details', () => {
  const mapped = errors.mapAssistantError(new Error('Firebase is unavailable because no Firebase configuration was supplied. Configure the required VITE_FIREBASE_* variables.'))
  assert.equal(['cloud-auth', 'unknown'].includes(mapped.kind), true)
  assert.doesNotMatch(mapped.message, /VITE_FIREBASE_API_KEY=|apiKey/i)
})

test('unsupported on-device capability is explained, not faked', () => {
  const notSupported = Object.assign(new Error('NotSupportedError'), { name: 'NotSupportedError' })
  const mapped = errors.mapAssistantError(notSupported)
  assert.equal(mapped.kind, 'local-unsupported')
  assert.equal(mapped.requiresCloud, true)

  const aiUnsupported = Object.assign(new Error('Inference mode is ONLY_ON_DEVICE, but an on-device model is not available.'), { name: 'FirebaseError', code: 'unsupported' })
  assert.ok(['local-unsupported', 'local-unavailable', 'unsupported-capability'].includes(errors.mapAssistantError(aiUnsupported).kind))
})

test('on-device model unavailable / downloading / init / resource errors are distinguished', () => {
  assert.equal(errors.mapAssistantError(new Error('Language model is not available')).kind, 'local-unavailable')
  assert.equal(errors.mapAssistantError(new Error('model is downloading; still downloading')).kind, 'local-downloading')
  assert.equal(errors.mapAssistantError(Object.assign(new Error('NotReadyError'), { name: 'InvalidStateError' })).kind, 'local-downloading')
  assert.equal(errors.mapAssistantError(new Error('not enough memory / insufficient resources')).kind, 'local-resources')
  assert.equal(errors.mapAssistantError(Object.assign(new Error('x'), { name: 'NotFoundError' })).kind, 'local-unavailable')
})

test('unknown errors never leak stack traces or raw config', () => {
  const mapped = errors.mapAssistantError(new Error('boom\n    at foo (secret.js:1:1)\nVITE_FIREBASE_API_KEY=leak'))
  assert.equal(mapped.kind, 'unknown')
  assert.doesNotMatch(mapped.message, /at foo|VITE_FIREBASE_API_KEY=leak|secret\.js/)
})

/* ------------------------ inference-source display ------------------------ */

test('inference source normalization uses Firebase values only', () => {
  assert.equal(inferenceSource.resolveInferenceSource('in_cloud'), 'in_cloud')
  assert.equal(inferenceSource.resolveInferenceSource('on_device'), 'on_device')
  assert.equal(inferenceSource.resolveInferenceSource('IN_CLOUD'), 'in_cloud')
  assert.equal(inferenceSource.resolveInferenceSource('ON_DEVICE'), 'on_device')
  assert.equal(inferenceSource.resolveInferenceSource('prefer_in_cloud'), 'unknown') // mode is NOT a source
  assert.equal(inferenceSource.resolveInferenceSource(undefined), 'unknown')
  assert.equal(inferenceSource.resolveInferenceSource(null), 'unknown')
  assert.equal(inferenceSource.resolveInferenceSource('gemini-nano'), 'unknown')
})

test('inference-source display never conflates cloud and on-device', () => {
  const cloud = inferenceSource.inferenceSourceDisplay('in_cloud')
  const local = inferenceSource.inferenceSourceDisplay('on_device')
  const unknown = inferenceSource.inferenceSourceDisplay('unknown')

  assert.equal(cloud.label, 'Generated in the cloud')
  assert.doesNotMatch(cloud.label, /nano|device/i)
  assert.equal(local.label, 'Generated on your device')
  assert.doesNotMatch(local.label, /cloud gemini|Gemini.*cloud/i)
  assert.ok(unknown.label.length > 0)
  assert.notEqual(cloud.tone, local.tone)
})

test('AssistantPage renders actual per-message inference source', async () => {
  const page = await readFile(new URL('../src/pages/AssistantPage.tsx', import.meta.url), 'utf8')
  assert.match(page, /inferenceSourceDisplay\(/)
  assert.match(page, /message\.inferenceSource/)
  assert.match(page, /source\.label/)
  // Honest hybrid explanation is present.
  assert.match(page, /PREFER_IN_CLOUD/)
  assert.match(page, /HYBRID_BEHAVIOR_EXPLANATION/)
  // No fake responses.
  assert.doesNotMatch(page, /mockResponse|fakeResponse|simulate/i)
})

test('hybrid explanation is honest about cloud-first + on-device limits + privacy', () => {
  assert.match(config.HYBRID_BEHAVIOR_EXPLANATION, /PREFER_IN_CLOUD/)
  assert.match(config.HYBRID_BEHAVIOR_EXPLANATION, /single-turn/i)
  assert.match(config.HYBRID_BEHAVIOR_EXPLANATION, /Gemini Nano/i)
  assert.doesNotMatch(config.HYBRID_BEHAVIOR_EXPLANATION, /Gemini Nano 4|Nano 4/i)
  assert.match(config.HYBRID_BEHAVIOR_EXPLANATION, /email|calendar|classroom/i)
  assert.doesNotMatch(config.ON_DEVICE_MODEL_NAME, /Nano 4|Gemini Nano 4/i)
})

/* ---------------------- on-device model status ---------------------- */

test('on-device availability normalization', () => {
  assert.equal(onDevice.normalizeAvailability('available'), 'available')
  assert.equal(onDevice.normalizeAvailability('downloadable'), 'downloadable')
  assert.equal(onDevice.normalizeAvailability('downloading'), 'downloading')
  assert.equal(onDevice.normalizeAvailability('unavailable'), 'unavailable')
  assert.equal(onDevice.normalizeAvailability('something-else'), 'unavailable')
  assert.equal(onDevice.availabilityToStatus('available'), 'ready')
  assert.equal(onDevice.availabilityToStatus('downloadable'), 'downloadable')
  assert.equal(onDevice.availabilityToStatus('downloading'), 'downloading')
  assert.equal(onDevice.availabilityToStatus('unavailable'), 'unavailable')
})

test('readLocalModelStatus handles unsupported browsers, real providers, and failures', async () => {
  assert.equal(await onDevice.readLocalModelStatus(undefined), 'unsupported')
  assert.equal(await onDevice.getLanguageModelProvider({}), undefined)
  assert.equal(await onDevice.readLocalModelStatus(await onDevice.getLanguageModelProvider({ LanguageModel: {} })), 'unsupported')

  const provider = { availability: async () => 'available' }
  assert.equal(await onDevice.readLocalModelStatus(provider), 'ready')

  const downloading = { availability: async () => 'downloading' }
  assert.equal(await onDevice.readLocalModelStatus(downloading), 'downloading')

  const throwing = { availability: async () => { throw new Error('nope') } }
  assert.equal(await onDevice.readLocalModelStatus(throwing), 'error')

  assert.ok(onDevice.getLanguageModelProvider({ LanguageModel: provider }))
})

test('on-device model is not labelled with an unverified version', () => {
  assert.doesNotMatch(config.ON_DEVICE_MODEL_NAME, /nano 4|4\.0/i)
  assert.doesNotMatch(onDevice.localModelStatusDisplay('ready', null).label, /nano \d/i)
})
