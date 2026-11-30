import assert from 'node:assert/strict'
import test from 'node:test'
import { vttToText, youtubeChapters } from '../../server/utils/youtube.ts'
import { isoDurationSeconds } from '../../shared/youtube-video.ts'

test('chapters follow YouTube\'s rule: timestamped lines, the first at 0:00, at least three, each at least ten seconds', () => {
  const description = [
    'How I moved my site onto Blawby.',
    '',
    '0:00 Intro',
    '01:15 - Why a video comes first',
    '[12:04] The article it becomes',
    '1:02:03 Wrap-up',
    'Links: https://example.test 3:00 is not a chapter',
  ].join('\n')
  assert.deepEqual(youtubeChapters(description, isoDurationSeconds('PT1H5M')), [
    { time: '00:00', title: 'Intro' },
    { time: '01:15', title: 'Why a video comes first' },
    { time: '12:04', title: 'The article it becomes' },
    { time: '1:02:03', title: 'Wrap-up' },
  ])
  assert.deepEqual(youtubeChapters('0:10 Intro\n1:00 Middle\n2:00 End', 600), [], 'the first chapter must start at 0:00')
  assert.deepEqual(youtubeChapters('0:00 Intro\n1:00 End', 600), [], 'fewer than three is no chapters')
  assert.deepEqual(youtubeChapters('0:00 Intro\n0:05 Too short\n1:00 End', 600), [], 'a chapter under ten seconds is no chapters')
  assert.deepEqual(youtubeChapters('0:00 Intro\n2:00 Later\n1:00 Earlier', 600), [], 'out of order is no chapters')
  assert.deepEqual(youtubeChapters('0:00 A\n0:10 B\n0:20 C', isoDurationSeconds('PT25S')), [], 'a last chapter under ten seconds is no chapters')
  assert.equal(youtubeChapters('0:00 A\n0:10 B\n0:20 C', isoDurationSeconds('PT30S')).length, 3)
})

test('a WebVTT track becomes plain paragraphs: no timings, tags, entities or repeated rolling lines', () => {
  const vtt = [
    'WEBVTT',
    'Kind: captions',
    'Language: en',
    '',
    'NOTE written by hand',
    '',
    '1',
    '00:00:00.000 --> 00:00:02.500 align:start position:0%',
    'Hi, I&#39;m <c.colorE5E5E5>Paul</c>',
    '',
    '00:00:02.500 --> 00:00:04.000',
    'Hi, I&#39;m Paul',
    'and this is <00:00:03.100><c>Blawby</c> &amp; video.',
    '',
    '00:00:07.000 --> 00:00:09.000',
    'After a pause, a new paragraph.',
    '',
    '00:00:09.500 --> 00:00:10.000',
    'Yes.',
    '',
    '00:00:10.500 --> 00:00:11.000',
    'Yes.',
    '',
  ].join('\r\n')
  assert.equal(vttToText(vtt), 'Hi, I\'m Paul and this is Blawby & video.\n\nAfter a pause, a new paragraph. Yes. Yes.')
})
