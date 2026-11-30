import { afterEach, describe, expect, it, vi } from 'vitest'
import { env } from 'cloudflare:test'
import { loadStudentSubmissions, persistCredential, submissionItems } from '../src/index.js'
import { SCOPES, type Env } from '../src/types.js'

const bindings = {
  ...(env as unknown as Env),
  GOOGLE_WEB_CLIENT_ID: 'web',
  GOOGLE_ANDROID_CLIENT_ID: 'android',
  GOOGLE_WEB_CLIENT_SECRET: 'secret',
  TOKEN_ENCRYPTION_CURRENT_VERSION: 'v1',
  TOKEN_ENCRYPTION_KEYS: JSON.stringify({ v1: btoa(String.fromCharCode(...new Uint8Array(32).fill(7))) }),
} as Env

const setupCredential = () =>
  persistCredential(bindings, 'submission-user', 'classroom', 'android', { sub: 'google-submission-user' }, SCOPES.classroom.join(' '), 'refresh-value')

afterEach(async () => {
  vi.unstubAllGlobals()
  await bindings.DB.prepare('DELETE FROM google_credentials WHERE firebase_uid=?').bind('submission-user').run()
})

const items = [
  { courseId: 'course-1', courseWorkId: 'work-1' },
  { courseId: 'course-1', courseWorkId: 'work-2' },
]

describe('Classroom student submissions', () => {
  it('validates, deduplicates, and bounds explicit coursework items', () => {
    expect(submissionItems({ items: [...items, items[0]] })).toEqual(items)
    expect(() => submissionItems({})).toThrow(Response)
    expect(() => submissionItems({ items: [] })).toThrow(Response)
    expect(() => submissionItems({ items: [{ courseId: '../escape', courseWorkId: 'work' }] })).toThrow(Response)
    expect(() => submissionItems({ items: [{ courseId: 'course', courseWorkId: 'x'.repeat(201) }] })).toThrow(Response)
    expect(() => submissionItems({ items: Array.from({ length: 41 }, (_, index) => ({ courseId: 'c', courseWorkId: `w${index}` })) })).toThrow(Response)
  })

  it('requests only the authenticated user\'s own submission and returns minimal latest state', async () => {
    await setupCredential()
    const seen: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      seen.push(url)
      if (url.includes('oauth2.googleapis.com/token')) return Response.json({ access_token: 'short-lived-access', scope: SCOPES.classroom.join(' ') })
      if (url.includes('/courseWork/work-1/')) {
        expect(url).toContain('userId=me')
        return Response.json({
          studentSubmissions: [
            { id: 'old', state: 'NOT_SUBMITTED', updateTime: '2026-11-01T10:00:00Z' },
            { id: 'new', state: 'TURNED_IN', late: true, updateTime: '2026-11-30T10:00:00Z' },
          ],
        })
      }
      expect(url).toContain('userId=me')
      return Response.json({ studentSubmissions: [{ id: 'missing', state: 'MISSING', late: false, updateTime: '2026-11-29T10:00:00Z' }] })
    }))

    const result = await loadStudentSubmissions(bindings, 'submission-user', items)

    expect(result.status).toBe(200)
    expect(result.body.error).toBeUndefined()
    expect(result.body.submissions).toEqual([
      { courseId: 'course-1', courseWorkId: 'work-1', id: 'new', state: 'TURNED_IN', late: true, updateTime: '2026-11-30T10:00:00Z' },
      { courseId: 'course-1', courseWorkId: 'work-2', id: 'missing', state: 'MISSING', late: false, updateTime: '2026-11-29T10:00:00Z' },
    ])
    expect(seen.filter((url) => url.includes('classroom.googleapis.com'))).toHaveLength(2)
    expect(JSON.stringify(result.body)).not.toContain('short-lived-access')
    expect(JSON.stringify(result.body)).not.toContain('refresh-value')
  })

  it('maps a missing read-only coursework scope to a reconnect instruction', async () => {
    await setupCredential()
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => String(input).includes('oauth2.googleapis.com/token')
      ? Response.json({ access_token: 'short-lived-access', scope: SCOPES.classroom.join(' ') })
      : new Response('private-provider-scope-body', { status: 403 })))

    const result = await loadStudentSubmissions(bindings, 'submission-user', [items[0]!])

    expect(result.status).toBe(403)
    expect(result.body.error).toMatchObject({ code: 'GOOGLE_CLASSROOM_SCOPE_REQUIRED', retryable: false })
    expect(result.body.error?.message).toMatch(/reconnect/i)
    expect(JSON.stringify(result.body)).not.toContain('private-provider-scope-body')
  })

  it('returns partial submission data with an honest retryable error', async () => {
    await setupCredential()
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('oauth2.googleapis.com/token')) return Response.json({ access_token: 'short-lived-access', scope: SCOPES.classroom.join(' ') })
      if (url.includes('/work-2/')) return new Response('temporary upstream failure', { status: 503 })
      return Response.json({ studentSubmissions: [{ id: 's1', state: 'TURNED_IN', updateTime: '2026-11-30T10:00:00Z' }] })
    }))

    const result = await loadStudentSubmissions(bindings, 'submission-user', items)

    expect(result.status).toBe(206)
    expect(result.body.submissions.map((row) => row.courseWorkId)).toEqual(['work-1'])
    expect(result.body.error).toMatchObject({ code: 'GOOGLE_UPSTREAM_UNAVAILABLE', retryable: true })
    expect(JSON.stringify(result.body)).not.toContain('temporary upstream failure')
  })

  it('does not call Google or fabricate submissions when Classroom is not connected', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const result = await loadStudentSubmissions(bindings, 'not-connected-user', [items[0]!])
    expect(result.status).toBe(409)
    expect(result.body.submissions).toEqual([])
    expect(result.body.error?.code).toBe('GOOGLE_REAUTH_REQUIRED')
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
