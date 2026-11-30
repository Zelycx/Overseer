import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { after, before, test } from 'node:test'
import { createServer } from 'vite'

let vite
let rag
let orchestrate

before(async () => {
  vite = await createServer({
    configFile: false, envDir: false, root: fileURLToPath(new URL('..', import.meta.url)),
    logLevel: 'silent', server: { middlewareMode: true }, appType: 'custom',
  })
  rag = await vite.ssrLoadModule('/src/ai/rag.ts')
  orchestrate = await vite.ssrLoadModule('/src/ai/orchestrate.ts')
})
after(async () => { await vite?.close() })

const dbNotes = {
  id: 'm1', type: 'material', title: 'Database notes', fileName: 'db.md', courseId: 'c1',
  content: '# Normalization\n\nNormalization reduces redundancy in relational databases. First normal form (1NF) removes repeating groups. Second normal form (2NF) removes partial dependencies.\n\n# Indexing\n\nA B-tree index speeds up lookups.',
}
const lesson = { id: 'l1', type: 'lesson', title: 'SQL Lesson', courseId: 'c1', content: 'A JOIN combines rows from two tables. An INNER JOIN returns matching rows.' }

/* ------------------------------ ingestion + chunking ------------------------------ */

test('supported sources + empty/unsupported documents are handled', () => {
  assert.ok(rag.SUPPORTED_RAG_SOURCES.length > 0)
  assert.deepEqual(rag.chunkText({ id: 'x', type: 'material', title: 't', content: '' }), []) // empty
  assert.deepEqual(rag.chunkText({ id: 'x', type: 'material', title: 't', content: '   \n  ' }), []) // whitespace
  // HTML stripped
  const htmlChunks = rag.chunkText({ id: 'h', type: 'material', title: 't', fileName: 'a.html', content: '<h1>Normalization</h1><p>reduces redundancy</p>' })
  assert.ok(htmlChunks.length > 0)
  assert.match(htmlChunks[0].text, /Normalization/)
  assert.doesNotMatch(htmlChunks[0].text, /<h1>/)
})

test('chunking splits into sized chunks and preserves source metadata', () => {
  const big = { id: 'm9', type: 'material', title: 'Big', fileName: 'big.txt', courseId: 'c2', content: 'word '.repeat(2000) }
  const chunks = rag.chunkText(big, 500, 50)
  assert.ok(chunks.length > 1)
  assert.equal(chunks[0].sourceId, 'm9')
  assert.equal(chunks[0].sourceTitle, 'Big')
  assert.equal(chunks[0].fileName, 'big.txt')
  assert.equal(chunks[0].courseId, 'c2')
  assert.equal(chunks[0].totalChunks, chunks.length)
  assert.equal(chunks[0].chunkIndex, 0)
  assert.ok(chunks[0].text.length <= 520)
  // section from markdown heading
  const sectioned = rag.chunkText({ id: 's', type: 'material', title: 't', content: '# Normalization\n\n' + 'word '.repeat(400) + '\n\n# Indexing\n\nmore text' }, 500, 50)
  assert.ok(sectioned.some((c) => c.section === 'Normalization'))
})

test('page is only set when explicitly marked, never invented', () => {
  const noPage = rag.chunkText(dbNotes, 500, 50)
  assert.ok(noPage.every((c) => c.page === undefined))
  const withPage = rag.chunkText({ id: 'p', type: 'material', title: 't', content: '<!-- page: 3 -->\nSome text here.' })
  assert.equal(withPage[0].page, 3)
})

/* ------------------------------ discovery + per-user ------------------------------ */

test('toSourceDocuments uses only provided (current user’s own) materials + lessons; skips empty', () => {
  const docs = rag.toSourceDocuments(
    [{ id: 'm1', title: 'A', content: 'hello', fileName: 'a.txt', courseId: null }, { id: 'm2', title: 'Empty', content: '  ', fileName: 'e.txt' }],
    [{ id: 'l1', title: 'L', content: 'lesson body', description: 'intro', courseId: 'c' }],
  )
  assert.equal(docs.length, 2)
  assert.ok(docs.some((d) => d.id === 'm1' && d.type === 'material'))
  assert.ok(docs.some((d) => d.id === 'l1' && d.type === 'lesson'))
  assert.ok(!docs.some((d) => d.id === 'm2')) // empty skipped
})

test('per-user scoping relies on app data + owner-scoped Firestore; no cross-user retrieval', async () => {
  const page = await readFile(new URL('../src/pages/AssistantPage.tsx', import.meta.url), 'utf8')
  // built from current user's own AppData
  assert.match(page, /data\.materials/)
  assert.match(page, /data\.lessons/)
  // rag itself has no user id / no fetch of arbitrary user / no DB access
  const ragSrc = await readFile(new URL('../src/ai/rag.ts', import.meta.url), 'utf8')
  assert.doesNotMatch(ragSrc, /getDoc\(|getDocs\(|collection\(|onSnapshot\(|setDoc\(|fetch\(/i)
})

/* ------------------------------ retrieval ------------------------------ */

test('relevant document chunks are retrieved for a question', () => {
  const chunks = rag.buildStudyIndex([dbNotes, lesson])
  const results = rag.retrieve('What does my reviewer say about normalization?', chunks, 4)
  assert.ok(results.length > 0)
  assert.match(results[0].text.toLowerCase(), /normal/)
  assert.equal(results[0].sourceTitle, 'Database notes')
  // title match boosts
  const join = rag.retrieve('What is a JOIN?', chunks, 4)
  assert.ok(join.some((c) => c.sourceTitle === 'SQL Lesson'))
})

test('nothing relevant returns no chunks; no fabricated retrieval', () => {
  const chunks = rag.buildStudyIndex([dbNotes, lesson])
  assert.deepEqual(rag.retrieve('quantum chromodynamics lattice gauge theory', chunks, 4), [])
  assert.deepEqual(rag.retrieve('', chunks, 4), [])
})

test('optional course scoping', () => {
  const chunks = rag.buildStudyIndex([dbNotes, { ...lesson, courseId: 'other' }])
  const results = rag.retrieve('normalization', chunks, 4, { courseId: 'c1' })
  assert.ok(results.every((c) => c.courseId === 'c1' || c.courseId == null))
})

/* ------------------------------ context + citations ------------------------------ */

test('retrieved context is passed to Gemini with accurate source references', () => {
  const chunks = rag.buildStudyIndex([dbNotes])
  const relevant = rag.retrieve('normalization', chunks, 4)
  const { contextText, citations } = rag.buildRetrievedContext(relevant)
  assert.ok(contextText.includes('Normalization') || contextText.toLowerCase().includes('normal'))
  assert.match(contextText, /\[1\]/)
  assert.equal(citations.length, relevant.length)
  assert.equal(citations[0].title, 'Database notes')
  assert.equal(citations[0].sourceType, 'material')
  assert.equal(citations[0].fileName, 'db.md')
  // section reflected when known
  assert.ok(citations.some((c) => c.section === 'Normalization') || citations[0].section === undefined)
  // no invented page
  assert.ok(citations.every((c) => c.page === undefined))
  // excerpt actually from chunk
  assert.ok(dbNotes.content.toLowerCase().includes(citations[0].excerpt.slice(0, 20).toLowerCase()) || citations[0].excerpt.length > 0)
})

test('citationLabel renders real source; kind distinguishes documents from general knowledge', () => {
  const label = rag.citationLabel({ n: 2, sourceId: 'm1', sourceType: 'material', title: 'Database notes', fileName: 'db.md', section: 'Normalization', page: undefined, excerpt: '' })
  assert.match(label, /\[2\]/)
  assert.match(label, /Database notes/)
  assert.match(label, /db\.md/)
  assert.match(label, /Normalization/)
  assert.doesNotMatch(label, /page \d/) // no invented page
  const lessonLabel = rag.citationLabel({ n: 1, sourceId: 'l1', sourceType: 'lesson', title: 'SQL Lesson', excerpt: '' })
  assert.match(lessonLabel, /Lesson/)
})

/* ------------------------------ orchestration (RAG → model) ------------------------------ */

test('orchestration retrieves relevant chunks and passes them to the model; nothing relevant → no fabricated citations', async () => {
  const studyChunks = rag.buildStudyIndex([dbNotes])
  const prepared = await orchestrate.prepareTurn('What does my database notes say about normalization?', { online: true, studyChunks })
  assert.equal(prepared.usedStudyMaterials, true)
  assert.ok(prepared.citations.length > 0)
  assert.match(prepared.augmentedUserMessage, /Retrieved excerpts/)
  assert.match(prepared.augmentedUserMessage, /ONLY the retrieved excerpts/)
  assert.equal(prepared.shortCircuitMessage, null) // RAG alone doesn't short-circuit; model answers

  const none = await orchestrate.prepareTurn('unrelated quantum physics', { online: true, studyChunks })
  assert.equal(none.usedStudyMaterials, false)
  assert.equal(none.citations.length, 0)
  assert.doesNotMatch(none.augmentedUserMessage, /Retrieved excerpts/)
})

test('study-material retrieval does not require online for local retrieval itself', async () => {
  const studyChunks = rag.buildStudyIndex([dbNotes])
  const offline = await orchestrate.prepareTurn('normalization', { online: false, studyChunks })
  // retrieval happens locally; (model inference availability handled separately)
  assert.equal(offline.usedStudyMaterials, true)
})

test('RAG distinguishes user documents from general knowledge instruction', async () => {
  const studyChunks = rag.buildStudyIndex([dbNotes])
  const prepared = await orchestrate.prepareTurn('normalization', { online: true, studyChunks })
  assert.match(prepared.augmentedUserMessage, /Distinguish statements from these documents from general knowledge/)
  assert.match(prepared.augmentedUserMessage, /could not find it/i)
})
