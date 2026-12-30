import assert from 'node:assert/strict'
import { test } from 'node:test'
import { videoClock, videoDuration, videoObjectNodes, videoObjectSchema } from '../../shared/youtube-video.ts'

const page = 'https://example.com/blog/walkthrough'
const video = (data: Record<string, unknown>) => ({ type: 'video', data: { url: 'https://youtu.be/abc123DEF45', title: 'Walkthrough', ...data } })

test('a video without a valid upload date has no VideoObject', () => {
  for (const upload_date of [undefined, '', '2026-02-30', 'last week']) {
    assert.deepEqual(videoObjectNodes([video({ upload_date })], page), [])
  }
})

test('every YouTube address form produces the same VideoObject', () => {
  const nodes = ['https://www.youtube.com/watch?v=abc123DEF45', 'https://youtu.be/abc123DEF45', 'https://www.youtube.com/shorts/abc123DEF45', 'https://www.youtube.com/embed/abc123DEF45', 'https://m.youtube.com/watch?v=abc123DEF45&t=30']
    .map(url => videoObjectSchema({ url, name: 'Walkthrough', uploadDate: '2026-11-01' }, `${page}#video-1`))
  assert.deepEqual(nodes[0], {
    '@type': 'VideoObject', '@id': `${page}#video-1`, name: 'Walkthrough', uploadDate: '2026-11-01T00:00:00Z',
    thumbnailUrl: 'https://i.ytimg.com/vi/abc123DEF45/hqdefault.jpg', embedUrl: 'https://www.youtube.com/embed/abc123DEF45', url: 'https://www.youtube.com/watch?v=abc123DEF45',
  })
  for (const node of nodes) assert.deepEqual(node, nodes[0])
})

test('a duration is stored and emitted as ISO 8601, and anything else is refused', () => {
  assert.equal(videoDuration('12:30'), 'PT12M30S')
  assert.equal(videoDuration('1:02:03'), 'PT1H2M3S')
  assert.equal(videoDuration('PT12M30S'), 'PT12M30S')
  assert.equal(videoDuration('P1DT2M'), 'PT24H2M')
  for (const value of ['', 'P', 'PT', 'P1DT', '12', '12:3', '1:60:00', '12:60', 'twelve minutes', '0:00', 'P0D', 750, `PT${'9'.repeat(400)}H`]) assert.equal(videoDuration(value), null)
  assert.equal(videoObjectNodes([video({ upload_date: '2026-11-01', duration: '1:02:03' })], page)[0]?.duration, 'PT1H2M3S')
})

test('a stored length reads as a clock, no length as empty, and anything unread as written', () => {
  assert.equal(videoClock('PT45S'), '0:45')
  assert.equal(videoClock('PT12M30S'), '12:30')
  assert.equal(videoClock('PT1H2M3S'), '1:02:03')
  assert.equal(videoClock('PT0S'), '')
  assert.equal(videoClock('twelve minutes'), 'twelve minutes')
})

test('the first VideoObject carries the transcript', () => {
  const nodes = videoObjectNodes([video({ upload_date: '2026-11-01' }), video({ upload_date: '2026-11-02' })], page, ' Welcome back. ')
  assert.equal(nodes.length, 2)
  assert.equal(nodes[0]?.transcript, 'Welcome back.')
  assert.equal(nodes[1]?.transcript, undefined)
})
