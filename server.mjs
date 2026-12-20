import { createServer } from 'node:http';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, writeFile, readdir, rename, rm, stat } from 'node:fs/promises';
import { createReadStream } from 'node:fs';
import { join, extname, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { transcribe, generateReview, validateReview } from './review.mjs';
import { renderVideo } from './video.mjs';

const root = dirname(fileURLToPath(import.meta.url));
const data = process.env.DATA_DIR || join(root, 'data');
const host = process.env.HOST || '127.0.0.1';
const port = Number(process.env.PORT || 3000);
const password = process.env.APP_PASSWORD;
const busy = new Set();
const uuid = /^[0-9a-f-]{36}$/;
const supported = new Map(Object.entries({ '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.heic': 'image/heic', '.heif': 'image/heif', '.avif': 'image/avif', '.mp4': 'video/mp4', '.mov': 'video/quicktime', '.m4v': 'video/mp4', '.webm': 'video/webm', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.flac': 'audio/flac', '.aac': 'audio/aac' }));

function fail(message, status = 400) { throw Object.assign(new Error(message), { status }); }
function json(res, status, value) { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(value)); }
async function readBody(req, max = 1024 * 1024) {
  const chunks = []; let length = 0;
  for await (const chunk of req) { length += chunk.length; if (length > max) fail('파일 또는 요청 크기가 너무 큽니다.', 413); chunks.push(chunk); }
  return Buffer.concat(chunks);
}
async function input(req) { try { return JSON.parse((await readBody(req)).toString()); } catch (error) { if (error.status) throw error; fail('잘못된 요청입니다.'); } }
function directory(id) { if (!uuid.test(id)) fail('프로젝트를 찾을 수 없습니다.', 404); return join(data, id); }
async function load(id) { try { return JSON.parse(await readFile(join(directory(id), 'project.json'), 'utf8')); } catch (error) { if (error.code === 'ENOENT') fail('프로젝트를 찾을 수 없습니다.', 404); throw error; } }
async function save(project) { const dir = directory(project.id); project.updatedAt = new Date().toISOString(); await writeFile(join(dir, 'project.tmp'), JSON.stringify(project, null, 2)); await rename(join(dir, 'project.tmp'), join(dir, 'project.json')); }
function str(value, max = 10000) { return typeof value === 'string' ? value.trim().slice(0, max) : ''; }
async function locked(id, action) { if (busy.has(id)) fail('이 프로젝트의 작업이 진행 중입니다.', 409); busy.add(id); try { return await action(); } finally { busy.delete(id); } }

async function streamFile(req, res, path, type, downloadName) {
  const { size } = await stat(path);
  const headers = { 'Content-Type': type, 'Accept-Ranges': 'bytes', 'X-Content-Type-Options': 'nosniff' };
  if (downloadName) headers['Content-Disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(downloadName)}`;
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (range && (range[1] || range[2])) {
    const start = range[1] ? Number(range[1]) : Math.max(0, size - Number(range[2]));
    const end = range[1] && range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
    if (start >= size || start > end) { res.writeHead(416, { 'Content-Range': `bytes */${size}` }); res.end(); return; }
    res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1 });
    createReadStream(path, { start, end }).pipe(res); return;
  }
  res.writeHead(200, { ...headers, 'Content-Length': size }); createReadStream(path).pipe(res);
}

function authorized(req) {
  if (!password) return true;
  const supplied = Buffer.from(req.headers.authorization || '');
  const expected = Buffer.from(`Basic ${Buffer.from(`reviewflow:${password}`).toString('base64')}`);
  return supplied.length === expected.length && timingSafeEqual(supplied, expected);
}

export async function handler(req, res) {
  try {
    if (!authorized(req)) { res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="ReviewFlow"' }); return res.end('Login required'); }
    if (!['GET', 'HEAD'].includes(req.method) && req.headers['sec-fetch-site'] === 'cross-site') fail('외부 사이트에서 보낸 요청입니다.', 403);
    const url = new URL(req.url, 'http://localhost');
    const [, api, resource, id, action, mediaId] = url.pathname.split('/');
    if (api !== 'api') {
      const asset = { '/': ['index.html', 'text/html'], '/app.js': ['app.js', 'text/javascript'], '/style.css': ['style.css', 'text/css'] }[url.pathname];
      if (!asset || req.method !== 'GET') fail('페이지를 찾을 수 없습니다.', 404);
      return await streamFile(req, res, join(root, 'public', asset[0]), `${asset[1]}; charset=utf-8`);
    }
    if (resource !== 'projects') fail('경로를 찾을 수 없습니다.', 404);
    if (!id && req.method === 'GET') {
      const projects = await Promise.all((await readdir(data)).filter(name => uuid.test(name)).map(load));
      return json(res, 200, projects.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)));
    }
    if (!id && req.method === 'POST') {
      const body = await input(req); const name = str(body.name, 100); if (!name) fail('리뷰 대상을 입력해 주세요.');
      const project = { id: randomUUID(), name, kind: body.kind === 'product' ? 'product' : 'restaurant', notes: '', transcript: '', media: [], review: null, rendered: false };
      await mkdir(directory(project.id)); await save(project); return json(res, 201, project);
    }
    const project = await load(id); const dir = directory(id);
    if (req.method === 'GET' && !action) return json(res, 200, project);
    if (req.method === 'GET' && action === 'media') {
      const item = project.media.find(m => m.id === mediaId); if (!item) fail('미디어를 찾을 수 없습니다.', 404);
      return await streamFile(req, res, join(dir, item.file), item.type, url.searchParams.has('download') ? item.name : undefined);
    }
    if (req.method === 'GET' && action === 'short') {
      if (!project.rendered) fail('먼저 영상을 제작해 주세요.', 404);
      return await streamFile(req, res, join(dir, 'short.mp4'), 'video/mp4', url.searchParams.has('download') ? `${project.name}-short.mp4` : undefined);
    }
    return await locked(id, async () => {
      const current = await load(id);
      if (req.method === 'DELETE' && !action) { await rm(dir, { recursive: true, force: true }); return json(res, 200, { deleted: true }); }
      if (req.method === 'PATCH' && !action) {
        const body = await input(req);
        if ('name' in body) { const name = str(body.name, 100); if (!name) fail('리뷰 대상을 입력해 주세요.'); current.name = name; }
        if ('notes' in body) current.notes = str(body.notes);
        if ('transcript' in body) current.transcript = str(body.transcript, 100000);
        if ('review' in body) { const review = validateReview(body.review, current.media); if (JSON.stringify(review.scenes) !== JSON.stringify(current.review?.scenes)) current.rendered = false; current.review = review; }
      } else if (req.method === 'POST' && action === 'media') {
        if (current.media.length >= 30) fail('프로젝트당 최대 30개 파일을 추가할 수 있습니다.');
        const name = str(decodeURIComponent(req.headers['x-file-name'] || ''), 180); const ext = extname(name).toLowerCase();
        let type = supported.get(ext); if (!type) fail('지원하지 않는 파일 형식입니다.');
        if (['.webm', '.mp4', '.ogg'].includes(ext) && req.headers['x-media-kind'] === 'audio') type = ext === '.mp4' ? 'audio/mp4' : `audio/${ext.slice(1)}`;
        const kind = type.split('/')[0]; const fileId = randomUUID(); const file = `${fileId}${ext}`;
        const bytes = await readBody(req, 100 * 1024 * 1024); if (!bytes.length) fail('빈 파일은 추가할 수 없습니다.');
        await writeFile(join(dir, file), bytes); current.media.push({ id: fileId, name, file, kind, type });
      } else if (req.method === 'DELETE' && action === 'media') {
        const item = current.media.find(m => m.id === mediaId); if (!item) fail('미디어를 찾을 수 없습니다.', 404);
        current.media = current.media.filter(m => m.id !== mediaId);
        if (current.review) { current.review = validateReview(current.review, current.media); current.rendered = false; }
        await save(current); await rm(join(dir, item.file), { force: true }); return json(res, 200, current);
      } else if (req.method === 'POST' && action === 'transcribe') {
        const audio = current.media.filter(m => m.kind === 'audio'); if (!audio.length) fail('음성 파일을 추가해 주세요.');
        const parts = []; for (const item of audio) parts.push(await transcribe(join(dir, item.file)));
        current.transcript = parts.join('\n\n');
      } else if (req.method === 'POST' && action === 'generate') {
        if (!current.transcript && !current.notes) fail('음성을 전사하거나 후기 메모를 입력해 주세요.');
        current.review = await generateReview(current, dir); current.rendered = false;
      } else if (req.method === 'POST' && action === 'render') {
        if (!current.review) fail('먼저 리뷰를 작성해 주세요.');
        await renderVideo(current, dir); current.rendered = true;
      } else fail('경로를 찾을 수 없습니다.', 404);
      await save(current); return json(res, 200, current);
    });
  } catch (error) {
    if (res.headersSent) return res.destroy();
    const message = error.code === 'ENOENT' ? '파일을 찾을 수 없거나 FFmpeg가 설치되지 않았습니다.' : error.cmd ? '미디어 처리에 실패했습니다. FFmpeg 설치와 파일 형식을 확인해 주세요.' : error.message;
    json(res, error.status || 500, { error: message });
  }
}

export async function start() {
  if (!['127.0.0.1', 'localhost', '::1'].includes(host) && !password) throw new Error('외부 기기에서 접속하려면 APP_PASSWORD를 설정하세요.');
  await mkdir(data, { recursive: true });
  const server = createServer(handler); server.requestTimeout = 0;
  server.listen(port, host, () => console.log(`ReviewFlow: http://${host}:${port}`));
  return server;
}
if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await start();
