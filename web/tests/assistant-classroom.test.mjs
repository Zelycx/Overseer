import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { after, before, test } from 'node:test'
import { createServer } from 'vite'

let vite
let classroom
let plainText
let config
let tools

before(async () => {
  vite = await createServer({
    configFile: false,
    envDir: false,
    root: fileURLToPath(new URL('..', import.meta.url)),
    logLevel: 'silent',
    server: { middlewareMode: true },
    appType: 'custom',
  })
  classroom = await vite.ssrLoadModule('/src/ai/classroom.ts')
  plainText = await vite.ssrLoadModule('/src/ai/plainText.ts')
  config = await vite.ssrLoadModule('/src/ai/assistantConfig.ts')
  tools = await vite.ssrLoadModule('/src/ai/tools.ts')
})

after(async () => {
  await vite?.close()
})

/* --------------------------- Classroom intent/tools --------------------------- */

test('the three required read-only Classroom operations are declared and cloud-only', () => {
  const names = tools.ASSISTANT_TOOLS.map((tool) => tool.name)
  for (const required of ['get_classroom_courses', 'get_classroom_coursework', 'get_classroom_submissions']) {
    assert.ok(names.includes(required), `${required} must be a declared tool`)
    const tool = tools.ASSISTANT_TOOLS.find((entry) => entry.name === required)
    assert.equal(tool.readOnly, true)
    assert.equal(tool.requiresCloud, true)
  }
  assert.equal(tools.ASSISTANT_TOOLS.length, 5)
})

test('classroom intent detection maps explicit requests to the right tool and stays conservative', () => {
  assert.equal(classroom.detectClassroomIntent('What Google Classroom courses do I have?'), 'get_classroom_courses')
  assert.equal(classroom.detectClassroomIntent('Check my Classroom for assignments due soon'), 'get_classroom_coursework')
  assert.equal(classroom.detectClassroomIntent('Which of my assignments are missing or not submitted?'), 'get_classroom_submissions')
  assert.equal(classroom.detectClassroomIntent('Explain photosynthesis to me'), null)
  assert.equal(classroom.detectClassroomIntent('Summarize my notes about the French Revolution'), null)
})

test('formatting reports only provided data and never invents assignments', () => {
  const courses = [{ id: 'c1', name: 'Algebra', section: 'Period 2' }]
  const courseText = classroom.formatCoursesForModel(courses)
  assert.match(courseText, /Algebra/)
  assert.doesNotMatch(courseText, /Chemistry/)

  const noCourses = classroom.formatCoursesForModel([])
  assert.doesNotMatch(noCourses, /\b(?:Essay|Homework|Quiz)\b/, 'empty data must not produce fabricated items')

  const coursework = [{ id: 'w1', courseId: 'c1', title: 'Worksheet 3', dueDate: { year: 2026, month: 12, day: 4 }, submission: null }]
  const workText = classroom.formatCourseworkForModel(coursework, new Map([['c1', 'Algebra']]), Date.parse('2026-11-30T00:00:00Z'), 'UTC')
  assert.match(workText, /Worksheet 3/)
  assert.match(workText, /submission status not available/i)
  assert.doesNotMatch(workText, /TURNED_IN|MISSING/, 'absent submission state must never be claimed')
})

/* --------------------------- plain-text rendering --------------------------- */

test('assistant answers strip Markdown headings and bold from prose only', () => {
  const raw = '# Study plan\n\nYou should **focus** on algebra tomorrow.\n\n- Review __vectors__'
  const blocks = plainText.parseAssistantContent(raw)
  assert.equal(blocks.length, 1)
  assert.equal(blocks[0].type, 'text')
  assert.doesNotMatch(blocks[0].text, /^# /m, 'heading markers must be removed')
  assert.doesNotMatch(blocks[0].text, /\*\*/, 'bold markers must be removed')
  assert.doesNotMatch(blocks[0].text, /__/, 'bold markers must be removed')
  assert.match(blocks[0].text, /Study plan/)
  assert.match(blocks[0].text, /focus on algebra tomorrow/)
  assert.match(blocks[0].text, /Review vectors/)
})

test('code blocks, inline code, indentation, and math are preserved verbatim', () => {
  const raw = [
    'Run this:',
    '',
    '```python',
    'def solve(x):',
    '    # a heading-like comment **not** bold',
    '    return x ** 2  # keep ** and #',
    '```',
    '',
    'Use `solve(2)` inline. Math stays: $\\frac{a}{b}$ and $$E = mc^2$$.',
  ].join('\n')

  const blocks = plainText.parseAssistantContent(raw)
  const codeBlocks = blocks.filter((block) => block.type === 'code')
  assert.equal(codeBlocks.length, 1)
  assert.equal(codeBlocks[0].language, 'python')
  assert.equal(codeBlocks[0].text, 'def solve(x):\n    # a heading-like comment **not** bold\n    return x ** 2  # keep ** and #', 'code indentation and markers must survive untouched')

  const prose = blocks.filter((block) => block.type === 'text').map((block) => block.text).join('\n')
  assert.match(prose, /Use `solve\(2\)` inline/)
  assert.match(prose, /\$\\frac\{a\}\{b\}\$/, 'inline math is preserved')
  assert.match(prose, /\$\$E = mc\^2\$\$/, 'display math is preserved')

  const inline = plainText.parseInlineCode('Use `solve(2)` and unmatched ` backtick')
  assert.deepEqual(inline.map((segment) => segment.type), ['text', 'code', 'text'])
  assert.equal(inline[1].text, 'solve(2)')
  assert.match(inline[2].text, /unmatched ` backtick/, 'unmatched backticks stay literal')
})

test('unclosed code fences keep the remainder as code instead of mangling it', () => {
  const blocks = plainText.parseAssistantContent('text\n```js\nconst a = 1\nstill code **bold**')
  assert.equal(blocks[0].type, 'text')
  assert.equal(blocks[1].type, 'code')
  assert.equal(blocks[1].text, 'const a = 1\nstill code **bold**')
})

test('system instructions forbid Markdown headings/bold but allow code and math', () => {
  assert.match(config.ASSISTANT_SYSTEM_INSTRUCTION, /Do not use Markdown headings/)
  assert.match(config.ASSISTANT_SYSTEM_INSTRUCTION, /do not use bold emphasis/)
  assert.match(config.ASSISTANT_SYSTEM_INSTRUCTION, /Code blocks, inline code, indentation, and math/)
  assert.doesNotMatch(config.ASSISTANT_SYSTEM_INSTRUCTION, /Use Markdown formatting/)
})

/* --------------------------- orchestration wiring --------------------------- */

test('orchestration runs Classroom only on explicit requests and injects read-only results', async () => {
  const source = await readFile(new URL('../src/ai/orchestrate.ts', import.meta.url), 'utf8')
  assert.match(source, /detectClassroomIntent/)
  assert.match(source, /getClassroomData/)
  assert.match(source, /classroomConnected/)
  assert.match(source, /CLASSROOM_REQUIRES_ONLINE_MESSAGE/)
  // Live Classroom data requires cloud inference.
  assert.match(source, /requires an internet connection/)
  assert.doesNotMatch(source, /fetch\(|classroom\.googleapis\.com/, 'orchestration must not call Google directly')
})

test('classroom executor reuses the Worker, checks scopes, and keeps tokens out of the model', async () => {
  const source = await readFile(new URL('../src/firebase/classroomTool.ts', import.meta.url), 'utf8')
  const client = await readFile(new URL('../src/google/workerClient.ts', import.meta.url), 'utf8')

  assert.match(source, /googleWorker/)
  assert.match(source, /hasClassroomCourseworkScope/)
  assert.match(source, /MAX_SUBMISSION_LOOKUPS/)
  assert.match(source, /CLASSROOM_SCOPE_REAUTH/)

  // No direct Google calls, no credentials in prompts/responses.
  assert.doesNotMatch(source, /classroom\.googleapis\.com|oauth2\.googleapis\.com/)
  assert.doesNotMatch(source, /access_token|refresh_token|client_secret|Authorization:/i)

  // Submissions use the dedicated bounded POST route.
  assert.match(client, /classroomSubmissions/)
  assert.match(client, /\/v1\/google\/classroom\/submissions/)
  assert.match(client, /method: 'POST'/)

  // Read-only: the executor never sends write verbs.
  assert.doesNotMatch(source, /method:\s*'(PUT|PATCH|DELETE)'|\/createCourse|\/modifyCourse|\/turnIn/i)
})

test('assistant page renders answers through the plain-text renderer and exposes Classroom status', async () => {
  const page = await readFile(new URL('../src/pages/AssistantPage.tsx', import.meta.url), 'utf8')
  assert.match(page, /<AssistantText text=\{message\.content\} \/>/)
  assert.match(page, /parseAssistantContent/)
  assert.match(page, /runClassroomTool/)
  assert.match(page, /getClassroomConnectionStatus/)
  assert.match(page, /Classroom \{classroomConnected/)
  // User-authored raw text is still rendered as text, never as HTML.
  assert.match(page, /isUser \? <p className="assistant-message__text">\{message\.content\}<\/p>/)
  assert.doesNotMatch(page, /dangerouslySetInnerHTML/)
})
