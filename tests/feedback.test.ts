import assert from 'node:assert/strict'
import test from 'node:test'
import { feedbackNote, outcomes } from '../src/feedback'
import { version } from '../package.json'

test('user reports describe a real selection and never copy arbitrary text or project data', () => {
  const selection = {
    device: 'macSafari',
    task: 'retakes',
    result: 'missed',
    length: 'long',
    project: 'Private name',
    file: 'location.mov',
    transcript: 'SPEECH',
    error: 'Secret',
  }
  const english = feedbackNote(selection, 'en')
  assert.ok(english.startsWith('WordCut ' + version))
  assert.match(english, /Safari.*Mac/)
  assert.match(english, /Chinese retakes/)
  assert.match(english, /Missed a retake/)
  assert.match(english, /1–3 h/)
  assert.doesNotMatch(english, /Private|location|SPEECH|Secret/)
  assert.match(feedbackNote(selection, 'zh'), /漏掉了重录/)
  for (const key of ['task', 'device', 'result', 'length']) {
    for (const value of ['constructor', '__proto__', 'toString', 'model.mov', 'a\nb'])
      assert.equal(feedbackNote({ ...selection, [key]: value }, 'en'), '')
  }
  for (const key of ['task', 'device', 'result'])
    assert.equal(feedbackNote({ ...selection, [key]: '' }, 'en'), '')
  assert.equal(feedbackNote({ ...selection, task: 'phone' }, 'en'), '')
})
test('both languages cover successful, inconclusive and failed attempts on every path', () => {
  for (const [task, choices] of Object.entries(outcomes)) {
    for (const result of Object.keys(choices)) {
      const choice = { device: 'other', task, result, length: '' }
      const zh = feedbackNote(choice, 'zh')
      const en = feedbackNote(choice, 'en')
      assert.ok(zh && en)
      assert.notEqual(zh, en)
    }
    assert.ok('ok' in choices && 'unsure' in choices && Object.keys(choices).length >= 4)
  }
})
test('desktop editor reports offer explicit sync and relink choices', () => {
  for (const task of ['premiere', 'finalCut'])
    for (const result of ['ok', 'sync', 'relink', 'open', 'unsure']) {
      assert.ok(feedbackNote({ task, result, device: 'other', length: '' }, 'zh'))
    }
})
