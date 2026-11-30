import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { after, before, test } from 'node:test'
import { createServer } from 'vite'

let vite
let messages
let orchestrate
let aiLogicSource

before(async () => {
  vite = await createServer({
    configFile: false, envDir: false, root: fileURLToPath(new URL('..', import.meta.url)),
    logLevel: 'silent', server: { middlewareMode: true }, appType: 'custom',
  })
  messages = await vite.ssrLoadModule('/src/ai/assistantMessages.ts')
  orchestrate = await vite.ssrLoadModule('/src/ai/orchestrate.ts')
  aiLogicSource = await readFile(new URL('../src/firebase/aiLogic.ts', import.meta.url), 'utf8')
})
after(async () => { await vite?.close() })

test('existing PREFER_IN_CLOUD hybrid is preserved; model unchanged; no new backend/OAuth', () => {
  assert.match(aiLogicSource, /InferenceMode\.PREFER_IN_CLOUD/)
  assert.match(aiLogicSource, /GoogleAIBackend/)
  assert.match(aiLogicSource, /gemini-3\.8-flash|ASSISTANT_CLOUD_MODEL/)
  assert.doesNotMatch(aiLogicSource, /ONLY_IN_CLOUD|ONLY_ON_DEVICE|PREFER_ON_DEVICE/)
  // calendar/RAG layer doesn't create a second model or backend or OAuth
  assert.doesNotMatch(aiLogicSource, /GoogleAIBackend\(\).*GoogleAIBackend|getAI\(.*getAI\(/)
})

test('actual inference source is still reported per response (not inferred from mode)', async () => {
  const onDevice = { sendMessageStream: async () => ({ stream: (async function* () { yield { text: () => 'x', inferenceSource: 'on_device' } })(), response: Promise.resolve({ text: () => 'x', inferenceSource: 'on_device' }) }) }
  const r = await messages.runAssistantTurn(onDevice, 'q')
  assert.equal(r.inferenceSource, 'on_device')
})

test('orchestration never rewrites inference source and never claims on-device performed Calendar/RAG', async () => {
  // prepareTurn only composes context; inferenceSource comes from Firebase on the model call.
  const prepared = await orchestrate.prepareTurn('check my calendar tomorrow', {
    online: true, studyChunks: [],
    getCalendarEvents: async () => ({ ok: true, kind: 'events', contextText: '...', eventCount: 1, range: { timeMin: '', timeMax: '', timeZone: 'UTC', label: '' }, truncated: false }),
  })
  assert.ok(!('inferenceSource' in prepared))
  // local does not claim to have retrieved live calendar; app retrieved it
  const offline = await orchestrate.prepareTurn('check my calendar', { online: false, studyChunks: [], getCalendarEvents: async () => { throw new Error('nope') } })
  assert.ok(offline.shortCircuitMessage)
  assert.doesNotMatch(offline.shortCircuitMessage, /generated on your device|Gemini Nano performed/i)
})

test('existing AI conversation behavior intact; no fabricated tool calls', async () => {
  const page = await readFile(new URL('../src/pages/AssistantPage.tsx', import.meta.url), 'utf8')
  // still uses Firebase ChatSession + streaming + actual source + retry + new conversation
  assert.match(page, /createAssistantChat/)
  assert.match(page, /runAssistantTurn/)
  assert.match(page, /inferenceSource/)
  assert.match(page, /New conversation/)
  assert.match(page, /retry|Retry/)
  assert.doesNotMatch(page, /mockResponse|fakeResponse/i)
  // cloud-first info preserved
  assert.match(page, /PREFER_IN_CLOUD/)
})
