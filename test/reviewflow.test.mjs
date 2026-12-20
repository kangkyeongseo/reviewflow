import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Writable } from 'node:stream';
import { finished } from 'node:stream/promises';
import { validateReview } from '../review.mjs';
import { sceneDurations, musicWav } from '../video.mjs';

const data = await mkdtemp(join(tmpdir(), 'reviewflow-test-'));
process.env.DATA_DIR = data;
const { handler } = await import('../server.mjs');

async function request(method, path, body, headers = {}) {
  const request = Readable.from(body === undefined ? [] : [Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body))]);
  Object.assign(request, { method, url: path, headers });
  const chunks = [];
  const response = new Writable({ write(chunk, _, done) { chunks.push(chunk); done(); } });
  response.writeHead = (status, headers) => { response.status = status; response.headers = headers; response.headersSent = true; return response; };
  await handler(request, response);
  await finished(response);
  const buffer = Buffer.concat(chunks);
  return { status: response.status, headers: response.headers, body: response.headers['Content-Type'].includes('application/json') ? JSON.parse(buffer) : buffer };
}

test('project, upload, editable review, media download, delete', async () => {
  const { body: project, status } = await request('POST', '/api/projects', { name: '테스트 카페', kind: 'restaurant' });
  assert.equal(status, 201);
  const path = `/api/projects/${project.id}`;
  const source = Buffer.from('test picture bytes');
  const photo = (await request('POST', `${path}/media`, source, { 'x-file-name': encodeURIComponent('케이크.jpg') })).body.media[0];
  const audio = (await request('POST', `${path}/media`, Buffer.from('audio'), { 'x-file-name': 'recording.webm', 'x-media-kind': 'audio' })).body.media[1];
  assert.equal(audio.kind, 'audio');
  const review = { title: '맛있는 케이크', sections: [{ heading: '후기', body: '케이크가 맛있었어요.', imageIds: [photo.id, photo.id, 'unknown'] }], tags: ['#카페'], scenes: [{ mediaId: photo.id, caption: '달콤한 케이크' }, { mediaId: audio.id, caption: '잘못된 장면' }] };
  const edited = (await request('PATCH', path, { transcript: '케이크가 맛있었어요.', review })).body;
  assert.deepEqual(edited.review.sections[0].imageIds, [photo.id]);
  assert.equal(edited.review.scenes.length, 1);
  assert.deepEqual(edited.review.tags, ['카페']);
  assert.equal((await request('GET', path)).body.transcript, '케이크가 맛있었어요.');
  const download = await request('GET', `${path}/media/${photo.id}?download=1`);
  assert.deepEqual(download.body, source);
  assert.match(download.headers['Content-Disposition'], /attachment/);
  const range = await request('GET', `${path}/media/${photo.id}`, undefined, { range: 'bytes=0-3' });
  assert.equal(range.status, 206);
  assert.deepEqual(range.body, source.subarray(0, 4));
  assert.equal((await request('POST', `${path}/media`, source, { 'x-file-name': 'unsafe.html' })).status, 400);
  assert.equal((await request('DELETE', `${path}/media/${photo.id}`)).body.review.scenes.length, 0);
  assert.equal((await request('DELETE', path)).status, 200);
  assert.equal((await request('GET', path)).status, 404);
  assert.deepEqual((await request('GET', '/api/projects')).body, []);
});

test('transcription and AI review use uploaded material through the API', async () => {
  const previousFetch = globalThis.fetch;
  const previousKey = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = 'test-key';
  const created = (await request('POST', '/api/projects', { name: '제품 후기', kind: 'product' })).body;
  const path = `/api/projects/${created.id}`;
  const photo = (await request('POST', `${path}/media`, Buffer.from('photo'), { 'x-file-name': 'photo.jpg' })).body.media[0];
  await request('POST', `${path}/media`, Buffer.from('audio'), { 'x-file-name': 'audio.mp3' });
  try {
    globalThis.fetch = async (endpoint, options) => {
      assert.equal(options.headers.Authorization, 'Bearer test-key');
      if (endpoint.endsWith('/audio/transcriptions')) {
        assert.equal(options.body.get('language'), 'ko');
        assert.equal(options.body.get('file').name, 'recording.mp3');
        return Response.json({ text: '가볍고 쓰기 편했어요.' });
      }
      const payload = JSON.parse(options.body);
      assert.match(payload.messages[1].content[0].text, /가볍고 쓰기 편했어요/);
      assert.ok(payload.messages[1].content.some(item => item.type === 'image_url'));
      return Response.json({ choices: [{ message: { content: JSON.stringify({ title: '제품 사용 후기', sections: [{ heading: '사용감', body: '가볍고 쓰기 편했어요.', imageIds: [] }], tags: ['제품리뷰'], scenes: [{ mediaId: photo.id, caption: '가벼운 사용감' }] }) } }] });
    };
    assert.equal((await request('POST', `${path}/transcribe`)).body.transcript, '가볍고 쓰기 편했어요.');
    const result = await request('POST', `${path}/generate`);
    assert.equal(result.status, 200);
    assert.equal(result.body.review.title, '제품 사용 후기');
    assert.deepEqual(result.body.review.sections[0].imageIds, [photo.id]);
    assert.equal(result.body.review.scenes[0].caption, '가벼운 사용감');
  } finally {
    globalThis.fetch = previousFetch;
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
    await request('DELETE', path);
  }
});

test('review validation requires a title and body', () => {
  assert.throws(() => validateReview({ title: '', sections: [] }, []), /제목과 본문/);
});

test('30 second scene timing and original WAV audio', () => {
  for (let count = 1; count <= 10; count++) assert.equal(Math.round(sceneDurations(count).reduce((a, b) => a + b, 0) * 30), 900);
  assert.throws(() => sceneDurations(0));
  const music = musicWav();
  assert.equal(music.toString('ascii', 0, 4), 'RIFF');
  assert.equal(music.readUInt32LE(40), 22050 * 30 * 2);
});

test.after(() => rm(data, { recursive: true, force: true }));
