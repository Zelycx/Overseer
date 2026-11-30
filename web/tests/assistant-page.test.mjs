import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { after, before, test } from 'node:test'
import { createServer } from 'vite'
import { createElement } from 'react'
import { renderToString } from 'react-dom/server'

let vite
let AssistantPage
let AppDataProvider
let AuthProvider

before(async () => {
  vite = await createServer({
    configFile: false,
    envDir: false,
    root: fileURLToPath(new URL('..', import.meta.url)),
    logLevel: 'silent',
    server: { middlewareMode: true },
    appType: 'custom',
  })
  const mod = await vite.ssrLoadModule('/src/pages/AssistantPage.tsx')
  AssistantPage = mod.default
  AppDataProvider = (await vite.ssrLoadModule('/src/app/AppDataContext.tsx')).AppDataProvider
  AuthProvider = (await vite.ssrLoadModule('/src/app/AuthContext.tsx')).AuthProvider
})

after(async () => {
  await vite?.close()
})

test('AssistantPage renders a real, empty conversation with controls and honest model status', () => {
  const html = renderToString(createElement(AuthProvider, null, createElement(AppDataProvider, null, createElement(AssistantPage))))

  // Real assistant page, not a placeholder or marketing slogan.
  assert.match(html, /Study assistant/i)
  assert.doesNotMatch(html, /planned for the AI integration phase/i)
  assert.doesNotMatch(html, /does not generate answers/i)

  // Conversation area + message input + send button + new conversation.
  assert.match(html, /Conversation/i)
  assert.match(html, /textarea/)
  assert.match(html, /Send message/i)
  assert.match(html, /New conversation/i)

  // Clear model/inference status indicator: cloud-first hybrid + model name.
  assert.match(html, /PREFER_IN_CLOUD/)
  assert.match(html, /gemini-3\.8-flash/)
  assert.match(html, /Cloud Gemini first|Offline/)

  // On-device status + info.
  assert.match(html, /On-device/i)
  assert.match(html, /How it works/i)

  // No fake users / fake conversations / fake model responses.
  assert.doesNotMatch(html, /mock|fake response/i)
})

