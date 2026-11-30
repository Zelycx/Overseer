/**
 * Plain-text rendering helpers for assistant answers.
 *
 * AI responses are requested as plain prose (no Markdown headings or bold).
 * These helpers make the renderer safe even if a model still emits Markdown:
 * headings and bold markers are removed from prose, while fenced code blocks,
 * inline code, indentation, lists, and math are preserved verbatim.
 */

export type AssistantTextBlock =
  | { type: 'text'; text: string }
  | { type: 'code'; text: string; language?: string }

export type AssistantInlineSegment = { type: 'text' | 'code'; text: string }

const FENCE_OPEN = /^ {0,3}```([A-Za-z0-9_+.-]*)\s*$/
const FENCE_CLOSE = /^ {0,3}```\s*$/

/** Remove optional Markdown heading/bold syntax from prose, never from code. */
export function normalizeAssistantText(text: string): string {
  return text
    .split('\n')
    .map((line) => line.replace(/^(\s{0,3})#{1,6}\s+/, '$1'))
    .join('\n')
    .replace(/\*\*([^\n]+?)\*\*/g, '$1')
    .replace(/(^|[^\w])__([^\n_]+?)__(?!\w)/g, '$1$2')
}

/** Split prose into fenced code blocks and text blocks. Unclosed fences keep the remainder as code. */
export function parseAssistantContent(raw: string): AssistantTextBlock[] {
  if (!raw) return []
  const lines = raw.replace(/\r\n/g, '\n').split('\n')
  const blocks: AssistantTextBlock[] = []
  let prose: string[] = []

  const flushProse = () => {
    if (prose.length === 0) return
    const text = normalizeAssistantText(prose.join('\n'))
    if (text.length > 0) blocks.push({ type: 'text', text })
    prose = []
  }

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]
    const open = FENCE_OPEN.exec(line)
    if (!open) {
      prose.push(line)
      continue
    }

    flushProse()
    const language = open[1] || undefined
    const code: string[] = []
    index += 1
    while (index < lines.length && !FENCE_CLOSE.test(lines[index])) {
      code.push(lines[index])
      index += 1
    }
    blocks.push({ type: 'code', text: code.join('\n'), ...(language ? { language } : {}) })
  }

  flushProse()
  return blocks
}

/** Split text on inline-code spans; unmatched backticks stay literal. */
export function parseInlineCode(text: string): AssistantInlineSegment[] {
  const segments: AssistantInlineSegment[] = []
  const pattern = /`([^`\n]+)`/g
  let last = 0
  let match: RegExpExecArray | null
  while ((match = pattern.exec(text)) !== null) {
    if (match.index > last) segments.push({ type: 'text', text: text.slice(last, match.index) })
    segments.push({ type: 'code', text: match[1] })
    last = match.index + match[0].length
  }
  if (last < text.length) segments.push({ type: 'text', text: text.slice(last) })
  return segments
}
