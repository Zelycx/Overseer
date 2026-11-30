/**
 * Retrieval-Augmented Generation (RAG) for Overseer study materials.
 *
 * No existing embeddings/vector infrastructure exists, so this implements the
 * simplest maintainable retrieval: discover the current user's OWN study
 * materials + lessons, extract text, split into sized chunks with source
 * metadata, build an in-memory index per query, retrieve relevant chunks with
 * keyword scoring, and provide them as context with accurate citations.
 *
 * - Per-user only: callers pass the current signed-in user's own data
 *   (AppData materials/lessons; Firestore `users/{uid}/...`, owner-scoped
 *   rules). Never another user's documents. No cross-user retrieval.
 * - No external vector DB, no new backend, no paid service, no new schema.
 * - No automatic indexing at upload time; index built transiently per query.
 * - Only retrieved chunks are sent to Gemini; only when relevant; minimal.
 * - Never fabricate citations; cite only retrieved chunks; source page/section
 *   included only when actually known.
 *
 * Supported document formats = whatever Overseer already stores as text:
 * study materials (TXT / Markdown / HTML imported + extracted in-browser, or
 * created/edited text) and lesson text. PDF/other binary are NOT ingested by
 * Overseer today and are not claimed. See `SUPPORTED_RAG_SOURCES`.
 */

export type RagSourceType = 'material' | 'lesson'

export interface SourceDocument {
  id: string
  type: RagSourceType
  title: string
  content: string
  fileName?: string
  courseId?: string | null
}

export interface SourceChunk {
  chunkId: string
  sourceId: string
  sourceType: RagSourceType
  sourceTitle: string
  fileName?: string
  courseId?: string | null
  /** Section/heading when detectable, else undefined. */
  section?: string
  /** Page number only when the source explicitly marks it; never invented. */
  page?: number
  text: string
  chunkIndex: number
  totalChunks: number
}

export interface SourceCitation {
  /** 1-based citation number as shown to the user/model. */
  n: number
  sourceId: string
  sourceType: RagSourceType
  title: string
  fileName?: string
  section?: string
  page?: number
  excerpt: string
}

export const RAG_CHUNK_CHARS = 1200
export const RAG_CHUNK_OVERLAP = 150
export const RAG_DEFAULT_TOP_K = 4
export const RAG_MAX_CONTEXT_CHARS = 4000
export const SUPPORTED_RAG_SOURCES = ['TXT', 'Markdown', 'HTML (extracted to text)', 'lesson text', 'study material text'] as const

/* ------------------------------ text extraction ------------------------------ */

/** Strip HTML to readable text (materials store already-extracted text, but be safe). */
export function htmlToText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim()
}

/** Extract a `<!-- page: N -->` / `<!-- Page N -->` marker if present; never invented. */
function pageMarker(text: string): number | undefined {
  const m = text.match(/<!--\s*page[:\s]+(\d+)\s*-->/i)
  return m ? parseInt(m[1], 10) : undefined
}

/** Detect a markdown heading section for a chunk. */
function sectionFor(textBefore: string): string | undefined {
  const lines = textBefore.split('\n')
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const h = lines[i].match(/^#{1,6}\s+(.+?)\s*$/)
    if (h) return h[1].trim()
  }
  return undefined
}

/* ------------------------------ chunking ------------------------------ */

/** Split text into ~RAG_CHUNK_CHARS chunks with overlap, preserving section metadata. */
export function chunkText(
  source: SourceDocument,
  chunkChars: number = RAG_CHUNK_CHARS,
  overlap: number = RAG_CHUNK_OVERLAP,
): SourceChunk[] {
  const raw = (source.fileName?.endsWith('.html') || source.fileName?.endsWith('.htm'))
    ? htmlToText(source.content) : source.content
  const text = raw.replace(/\r\n/g, '\n').trim()
  if (!text) return []

  const pieces: Array<{ text: string; before: string; page?: number }> = []
  let start = 0
  let guard = 0
  while (start < text.length && guard < 10000) {
    guard += 1
    let end = Math.min(text.length, start + chunkChars)
    if (end < text.length) {
      const breakAt = Math.max(text.lastIndexOf('\n\n', end), text.lastIndexOf('\n', end), text.lastIndexOf('. ', end))
      if (breakAt > start + chunkChars * 0.5) end = breakAt + 1
    }
    const slice = text.slice(start, end).trim()
    if (slice) pieces.push({ text: slice, before: text.slice(0, start), page: pageMarker(text.slice(Math.max(0, start - 64), start)) ?? pageMarker(slice) })
    if (end >= text.length) break
    start = Math.max(end - overlap, start + 1)
  }

  const total = pieces.length
  return pieces.map((p, i) => ({
    chunkId: `${source.type}:${source.id}#${i}`,
    sourceId: source.id,
    sourceType: source.type,
    sourceTitle: source.title,
    fileName: source.fileName,
    courseId: source.courseId ?? null,
    section: sectionFor(p.before),
    page: p.page,
    text: p.text,
    chunkIndex: i,
    totalChunks: total,
  }))
}

/** Build an in-memory index over a set of source documents. */
export function buildStudyIndex(docs: SourceDocument[]): SourceChunk[] {
  const chunks: SourceChunk[] = []
  for (const d of docs) chunks.push(...chunkText(d))
  return chunks
}

/** Discover the current user's OWN authorized study materials + lessons as source docs. */
export function toSourceDocuments(
  materials: Array<{ id: string; title: string; content: string; fileName?: string; courseId?: string | null }>,
  lessons: Array<{ id: string; title: string; content: string; description?: string; courseId?: string | null }>,
): SourceDocument[] {
  const docs: SourceDocument[] = []
  for (const m of materials) {
    if (!m.content?.trim()) continue // empty/unsupported handled: skipped
    docs.push({ id: m.id, type: 'material', title: m.title || m.fileName || 'Study material', content: m.content, fileName: m.fileName, courseId: m.courseId ?? null })
  }
  for (const l of lessons) {
    const content = [l.description, l.content].filter(Boolean).join('\n\n').trim()
    if (!content) continue
    docs.push({ id: l.id, type: 'lesson', title: l.title || 'Lesson', content, courseId: l.courseId ?? null })
  }
  return docs
}

/* ------------------------------ retrieval ------------------------------ */

const STOPWORDS = new Set(['the', 'a', 'an', 'and', 'or', 'of', 'to', 'in', 'on', 'for', 'is', 'are', 'what', 'how', 'my', 'me', 'i', 'you', 'it', 'this', 'that', 'with', 'about', 'from', 'do', 'does', 'can', 'please', 'explain', 'summarize', 'summarise', 'based'])

export function tokenize(text: string): string[] {
  return (text.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((t) => t.length > 1 && !STOPWORDS.has(t))
}

function scoreChunk(queryTokens: string[], queryRaw: string, chunk: SourceChunk): number {
  if (queryTokens.length === 0) return 0
  const bodyTokens = tokenize(chunk.text)
  const titleTokens = tokenize(chunk.sourceTitle)
  const sectionTokens = chunk.section ? tokenize(chunk.section) : []
  if (bodyTokens.length === 0 && titleTokens.length === 0) return 0

  const bodyCounts = new Map<string, number>()
  for (const t of bodyTokens) bodyCounts.set(t, (bodyCounts.get(t) ?? 0) + 1)
  const querySet = new Set(queryTokens)

  let score = 0
  for (const q of querySet) {
    const tf = bodyCounts.get(q) ?? 0
    if (tf > 0) score += 1 + Math.log(tf) // term presence + mild tf
    if (titleTokens.includes(q)) score += 2.5 // title match boost
    if (sectionTokens.includes(q)) score += 1.5 // section match boost
  }
  // phrase boost
  const phrase = queryRaw.trim().toLowerCase()
  if (phrase.length > 3 && chunk.text.toLowerCase().includes(phrase)) score += 3
  // coverage
  score *= 1 + 0.1 * querySet.size
  return score
}

/** Retrieve top-k relevant chunks for a query. Returns [] when nothing relevant. */
export function retrieve(query: string, chunks: SourceChunk[], k: number = RAG_DEFAULT_TOP_K, opts?: { courseId?: string | null }): SourceChunk[] {
  const queryTokens = tokenize(query)
  if (queryTokens.length === 0) return []
  let pool = chunks
  if (opts?.courseId) pool = chunks.filter((c) => c.courseId === opts.courseId || c.courseId == null)
  return pool
    .map((c) => ({ c, s: scoreChunk(queryTokens, query, c) }))
    .filter((x) => x.s > 0)
    .sort((a, b) => b.s - a.s)
    .slice(0, k)
    .map((x) => x.c)
}

/* ------------------------------ context + citations ------------------------------ */

export function formatCitation(n: number, chunk: SourceChunk): SourceCitation {
  return {
    n,
    sourceId: chunk.sourceId,
    sourceType: chunk.sourceType,
    title: chunk.sourceTitle,
    fileName: chunk.fileName,
    section: chunk.section,
    page: chunk.page,
    excerpt: chunk.text.length > 240 ? `${chunk.text.slice(0, 240)}…` : chunk.text,
  }
}

/** Build model context + citation list from retrieved chunks (bounded). */
export function buildRetrievedContext(chunks: SourceChunk[], maxChars: number = RAG_MAX_CONTEXT_CHARS): { contextText: string; citations: SourceCitation[]; usedChars: number } {
  const citations: SourceCitation[] = []
  const blocks: string[] = []
  let used = 0
  for (const chunk of chunks) {
    const n = citations.length + 1
    const header = `[${n}] ${chunk.sourceType === 'lesson' ? 'Lesson' : 'Study material'}: ${chunk.sourceTitle}` +
      `${chunk.fileName ? ` (file: ${chunk.fileName})` : ''}` +
      `${chunk.section ? ` — section: ${chunk.section}` : ''}` +
      `${chunk.page !== undefined ? ` — page ${chunk.page}` : ''}`
    const block = `${header}\n${chunk.text}`
    if (used + block.length > maxChars && blocks.length > 0) break
    blocks.push(block)
    used += block.length
    citations.push(formatCitation(n, chunk))
  }
  const contextText = blocks.join('\n\n')
  return { contextText, citations, usedChars: used }
}

/** Friendly source reference line. */
export function citationLabel(c: SourceCitation): string {
  const kind = c.sourceType === 'lesson' ? 'Lesson' : 'Study material'
  const where = [c.section ? `section "${c.section}"` : null, c.page !== undefined ? `page ${c.page}` : null].filter(Boolean).join(', ')
  return `[${c.n}] ${kind}: ${c.title}${c.fileName ? ` (${c.fileName})` : ''}${where ? ` — ${where}` : ''}`
}

/* ------------------------------ study intent ------------------------------ */

const STUDY_HINTS = [
  'my notes', 'my note', 'my material', 'my materials', 'my lesson', 'my lessons', 'my reviewer',
  'my document', 'my documents', 'my pdf', 'my file', 'my files', 'my study', 'my class', 'my course',
  'uploaded', 'upload', 'based on my', 'according to my', 'in my notes', 'from my notes', 'from my reviewer',
  'compare these', 'compare my', 'this lesson', 'this document', 'this material', 'these lessons',
  'where in my', 'in my materials', 'quiz me on my', 'from my lesson', 'summarize my', 'summarise my',
]

/** Conservative detection: retrieve study-material context only when relevant. */
export function detectStudyMaterialIntent(text: string): boolean {
  const t = ` ${text.toLowerCase()} `
  return STUDY_HINTS.some((h) => t.includes(h))
}
