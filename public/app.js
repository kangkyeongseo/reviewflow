const $ = selector => document.querySelector(selector);
const workspace = $('#workspace');
const notice = $('#notice');
const dialog = $('#create-dialog');
let projects = [];
let project = null;
let tab = 'materials';
let working = false;
let recorder;
let recordingStream;
let recordingChunks = [];

const escape = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
const url = (suffix = '') => `/api/projects/${project.id}${suffix}`;
const mediaUrl = id => url(`/media/${id}`);
const media = id => project.media.find(item => item.id === id);
const visual = () => project.media.filter(item => item.kind !== 'audio');
const photos = () => project.media.filter(item => item.kind === 'image');

async function api(path, method = 'GET', body, headers = {}) {
  const response = await fetch(path, { method, headers: body && !(body instanceof Blob) ? { 'Content-Type': 'application/json', ...headers } : headers, body: body instanceof Blob ? body : body === undefined ? undefined : JSON.stringify(body) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || '요청을 처리하지 못했습니다.');
  return result;
}
function message(text, error = false) { notice.hidden = !text; notice.className = error ? 'error' : ''; notice.textContent = text; }
function update(next) { project = next; projects = [next, ...projects.filter(item => item.id !== next.id)]; }
function setWorking(value) {
  working = value;
  document.querySelectorAll('button, input, textarea, select').forEach(el => {
    if (value && el.dataset.wasDisabled === undefined) { el.dataset.wasDisabled = String(el.disabled); el.disabled = true; }
    if (!value && el.dataset.wasDisabled !== undefined) { el.disabled = el.dataset.wasDisabled === 'true'; delete el.dataset.wasDisabled; }
  });
}
async function task(label, action, success = '저장했습니다.') {
  if (working) return;
  setWorking(true); message(label);
  try { await action(); render(); message(success); }
  catch (error) { message(error.message, true); }
  finally { setWorking(false); }
}
function renderProjects() {
  $('#projects').innerHTML = projects.map(p => `<button class="project-button ${p.id === project?.id ? 'active' : ''}" data-project="${p.id}">${p.kind === 'product' ? '◇' : '⌂'} &nbsp;${escape(p.name)}</button>`).join('');
}
function home() {
  return `<div class="workspace-inner"><div class="hero"><div><p class="eyebrow">리뷰 콘텐츠 스튜디오</p><h1>일상의 기록을,<br>하나의 리뷰로.</h1><p class="muted">대화와 사진, 짧은 영상만으로 네이버 블로그 후기와 숏폼을 만들어 보세요.</p><button class="primary" data-action="new">＋ 새 리뷰 시작하기</button></div><div class="hero-art" aria-hidden="true"><div class="sheet"><div></div><div></div><div></div><div></div><div></div><div></div></div><div class="film">▶</div></div></div><h2>리뷰 제작 과정</h2><div class="cards"><div class="card"><h3>자료 수집</h3><p class="muted">녹음한 음성과 촬영한 사진, 영상을 한 곳에 모아요.</p></div><div class="card"><h3>AI 후기 작성</h3><p class="muted">대화의 핵심과 사진을 연결해 자연스러운 블로그 글을 만들어요.</p></div><div class="card"><h3>숏폼 & 게시</h3><p class="muted">30초 영상과 글을 검토하고 네이버 블로그로 옮겨요.</p></div></div></div>`;
}
function mediaThumb(m) { if (m.kind === 'image') return `<img src="${mediaUrl(m.id)}" alt="${escape(m.name)}">`; if (m.kind === 'video') return `<video src="${mediaUrl(m.id)}" preload="metadata" muted playsinline></video>`; return '<div class="media-icon" aria-hidden="true">♫</div>'; }
function mediaCards() { return project.media.map(m => `<div class="media-card">${mediaThumb(m)}${m.kind === 'audio' ? `<audio src="${mediaUrl(m.id)}" controls preload="metadata"></audio>` : ''}<div class="media-meta"><span title="${escape(m.name)}">${escape(m.name)}</span><button class="icon-button" data-remove-media="${m.id}" aria-label="${escape(m.name)} 삭제">×</button></div></div>`).join(''); }
function materials() {
  return `<section class="panel"><div class="panel-header"><div><h2>음성 · 사진 · 영상</h2><p class="muted">일행과 나눈 대화나 직접 녹음한 후기, 촬영 자료를 추가하세요.</p></div><button id="record" data-action="record">● 음성 녹음</button></div><label class="upload" for="media-upload"><strong>＋ 파일 추가하기</strong><small>사진, 영상, 음성 · 파일당 최대 100MB</small><input id="media-upload" type="file" accept="image/*,video/*,audio/*,.heic,.m4a,.wav,.mp3,.mov,.webm" multiple></label><div class="media-grid">${mediaCards()}</div></section><section class="panel"><div class="panel-header"><div><h2>리뷰 원본</h2><p class="muted">전사 결과를 확인하고 추가로 전달할 내용을 메모하세요.</p></div><button data-action="transcribe" ${project.media.some(m => m.kind === 'audio') ? '' : 'disabled'}>음성 전사</button></div><div class="field"><label for="transcript">음성 전사</label><textarea id="transcript" placeholder="전사된 대화가 여기에 표시됩니다.">${escape(project.transcript)}</textarea></div><div class="field"><label for="notes">추가 후기 메모</label><textarea id="notes" placeholder="방문 계기, 메뉴, 가격, 인상 깊었던 점 등을 기록하세요.">${escape(project.notes)}</textarea></div><div class="actions"><button data-action="save">저장</button><button class="primary" data-action="generate">✦ AI로 블로그 후기 만들기</button></div></section>`;
}
function photoOptions(section) { return photos().map(m => `<label class="photo-option"><input type="checkbox" value="${m.id}" ${section.imageIds.includes(m.id) ? 'checked' : ''}><img src="${mediaUrl(m.id)}" alt="${escape(m.name)}"></label>`).join(''); }
function article() {
  if (!project.review) return '<section class="panel"><h2>아직 작성된 후기가 없어요.</h2><p class="muted">자료를 추가하고 AI로 블로그 후기를 만들어 보세요.</p><button data-tab="materials">자료로 이동</button></section>';
  return `<section class="panel"><div class="panel-header"><div><h2>블로그 후기 편집</h2><p class="muted">제목과 내용을 다듬고 사진 배치를 선택하세요.</p></div><button class="primary" data-action="save">변경사항 저장</button></div><div class="field"><label for="article-title">제목</label><input id="article-title" value="${escape(project.review.title)}" maxlength="200"></div>${project.review.sections.map((s, i) => `<div class="section-editor" data-section="${i}"><div class="panel-header"><h3>본문 ${i + 1}</h3><button class="icon-button danger" data-delete-section="${i}" aria-label="본문 ${i + 1} 삭제">×</button></div><div class="field"><label for="heading-${i}">소제목</label><input id="heading-${i}" value="${escape(s.heading)}"></div><div class="field"><label for="body-${i}">본문</label><textarea id="body-${i}" rows="5">${escape(s.body)}</textarea></div><label>사진 배치</label><div class="photo-options">${photoOptions(s) || '<span class="small">업로드된 사진이 없습니다.</span>'}</div></div>`).join('')}<button data-action="add-section">＋ 본문 추가</button><div class="field" style="margin-top:20px"><label for="tags">해시태그 (쉼표로 구분)</label><input id="tags" value="${escape(project.review.tags.join(', '))}"></div><div class="actions"><button class="primary" data-action="save">저장</button><button data-tab="short">숏폼 편집 →</button></div></section>`;
}
function short() {
  if (!project.review) return '<section class="panel"><h2>블로그 후기를 먼저 작성해 주세요.</h2><button data-tab="materials">자료로 이동</button></section>';
  return `<section class="panel"><div class="panel-header"><div><h2>숏폼 편집</h2><p class="muted">9:16 · 30초 · 요약 자막 · 배경음악</p></div><button class="primary" data-action="render" ${project.review.scenes.length ? '' : 'disabled'}>▶ 영상 제작</button></div>${project.review.scenes.map((s, i) => `<div class="scene" data-scene="${i}"><span class="order">${i + 1}</span>${media(s.mediaId) ? mediaThumb(media(s.mediaId)) : ''}<div class="field"><label for="scene-media-${i}">장면 및 자막</label><select id="scene-media-${i}">${visual().map(m => `<option value="${m.id}" ${m.id === s.mediaId ? 'selected' : ''}>${escape(m.name)}</option>`).join('')}</select><input id="caption-${i}" value="${escape(s.caption)}" maxlength="30" placeholder="짧은 요약 자막"></div><div class="scene-controls"><button data-move="${i}:-1" aria-label="위로 이동" ${i === 0 ? 'disabled' : ''}>↑</button><button data-move="${i}:1" aria-label="아래로 이동" ${i === project.review.scenes.length - 1 ? 'disabled' : ''}>↓</button><button data-delete-scene="${i}" aria-label="장면 삭제">×</button></div></div>`).join('')}<div class="actions"><button data-action="add-scene" ${visual().length && project.review.scenes.length < 10 ? '' : 'disabled'}>＋ 장면 추가</button><button data-action="save">저장</button></div></section>${project.rendered ? `<section class="panel"><h2>완성된 숏폼</h2><video class="short-preview" src="${url('/short')}?v=${encodeURIComponent(project.updatedAt)}" controls playsinline></video><p class="actions"><a href="${url('/short')}?download=1">MP4 다운로드 ↓</a></p></section>` : ''}`;
}
function preview() {
  if (!project.review) return '<section class="panel"><h2>리뷰를 작성하면 미리보기가 표시됩니다.</h2><button data-tab="materials">자료로 이동</button></section>';
  const review = project.review;
  const imageIds = review.sections.flatMap(s => s.imageIds.map(id => ({ id, heading: s.heading || '본문' })));
  return `<div class="preview-layout"><article class="blog-preview"><h1>${escape(review.title)}</h1>${review.sections.map(s => `${s.heading ? `<h2>${escape(s.heading)}</h2>` : ''}<p>${escape(s.body)}</p>${s.imageIds.map(id => `<img src="${mediaUrl(id)}" alt="${escape(media(id)?.name)}">`).join('')}`).join('')}${project.rendered ? `<video class="short-preview" src="${url('/short')}?v=${encodeURIComponent(project.updatedAt)}" controls playsinline></video>` : '<p class="small">본문 끝에 숏폼을 삽입하세요.</p>'}<p class="muted">${review.tags.map(t => `#${escape(t)}`).join(' ')}</p></article><aside class="panel export-panel"><h2>네이버 게시</h2><p class="muted">제목과 본문을 복사하고 사진과 숏폼을 순서대로 업로드하세요.</p><button data-action="copy-title">제목 복사</button><button data-action="copy-body">본문 복사</button><button data-action="download-text">본문 텍스트 다운로드</button>${imageIds.map(({ id, heading }, i) => `<div class="download-item"><img src="${mediaUrl(id)}" alt=""><a href="${mediaUrl(id)}?download=1">${i + 1}. ${escape(media(id)?.name)} ↓<br><span class="small">${escape(heading)}</span></a></div>`).join('')}${project.rendered ? `<a href="${url('/short')}?download=1">숏폼 MP4 다운로드 ↓</a>` : '<p class="small">숏폼 제작 후 다운로드할 수 있습니다.</p>'}<a class="primary" style="padding:12px;border-radius:9px" href="https://blog.naver.com/" target="_blank" rel="noopener noreferrer">네이버 블로그 열기 ↗</a></aside></div>`;
}
function render() {
  renderProjects();
  if (!project) { workspace.innerHTML = home(); return; }
  const tabs = [['materials', '자료 수집'], ['article', '블로그 후기'], ['short', '숏폼 제작'], ['preview', '미리보기 · 게시']];
  workspace.innerHTML = `<div class="workspace-inner"><div class="project-heading"><div><p class="eyebrow">${project.kind === 'product' ? '제품 리뷰' : '식당 · 카페 리뷰'}</p><h1>${escape(project.name)}</h1><p class="muted">${project.media.length}개 자료 · ${project.review ? '후기 작성 완료' : '자료 수집 중'}</p></div><button class="danger" data-action="delete-project">프로젝트 삭제</button></div><nav class="tabs" aria-label="제작 단계">${tabs.map(([key, label]) => `<button class="tab ${tab === key ? 'active' : ''}" data-tab="${key}">${label}</button>`).join('')}</nav>${({ materials, article, short, preview })[tab]()}</div>`;
  if (working) setWorking(true);
}
function capture() {
  if (tab === 'materials' && $('#notes')) return { notes: $('#notes').value, transcript: $('#transcript').value };
  if (tab === 'article' && $('#article-title')) {
    const sections = [...document.querySelectorAll('[data-section]')].map(el => { const i = el.dataset.section; return { heading: $(`#heading-${i}`).value, body: $(`#body-${i}`).value, imageIds: [...el.querySelectorAll('input[type=checkbox]:checked')].map(input => input.value) }; });
    return { review: { ...project.review, title: $('#article-title').value, sections, tags: $('#tags').value.split(',').map(s => s.trim()) } };
  }
  if (tab === 'short' && project.review) return { review: { ...project.review, scenes: [...document.querySelectorAll('[data-scene]')].map(el => { const i = el.dataset.scene; return { mediaId: $(`#scene-media-${i}`).value, caption: $(`#caption-${i}`).value }; }) } };
  return {};
}
async function saveCurrent() { const value = capture(); if (Object.keys(value).length) update(await api(url(), 'PATCH', value)); }
async function upload(files) {
  await saveCurrent();
  for (const file of files) update(await api(url('/media'), 'POST', file, { 'X-File-Name': encodeURIComponent(file.name), 'X-Media-Kind': file.type.split('/')[0] }));
}
function copyText(text) { if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text); const el = document.createElement('textarea'); el.value = text; document.body.append(el); el.select(); const copied = document.execCommand('copy'); el.remove(); if (!copied) throw new Error('복사할 수 없습니다. 텍스트 다운로드를 이용해 주세요.'); }
function bodyText() { return project.review.sections.map(s => [s.heading, s.body].filter(Boolean).join('\n')).join('\n\n') + '\n\n' + project.review.tags.map(t => `#${t}`).join(' '); }
function downloadText() { const href = URL.createObjectURL(new Blob([`${project.review.title}\n\n${bodyText()}`], { type: 'text/plain;charset=utf-8' })); const a = document.createElement('a'); a.href = href; a.download = `${project.name}.txt`; a.click(); setTimeout(() => URL.revokeObjectURL(href), 1000); }
async function record() {
  if (recorder?.state === 'recording') { recorder.stop(); return; }
  if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) throw new Error('음성 녹음은 HTTPS 또는 localhost에서 지원됩니다. 녹음 파일을 업로드할 수도 있어요.');
  recordingStream = await navigator.mediaDevices.getUserMedia({ audio: true });
  recordingChunks = [];
  recorder = new MediaRecorder(recordingStream);
  recorder.ondataavailable = event => { if (event.data.size) recordingChunks.push(event.data); };
  recorder.onstop = async () => {
    recordingStream.getTracks().forEach(track => track.stop());
    const type = recorder.mimeType || 'audio/webm'; const ext = type.includes('mp4') ? 'm4a' : type.includes('ogg') ? 'ogg' : 'webm';
    const file = new File(recordingChunks, `녹음-${Date.now()}.${ext}`, { type });
    recorder = null; setWorking(false); await task('녹음을 저장하는 중…', () => upload([file]), '녹음을 추가했습니다.');
  };
  recorder.start(); setWorking(true); $('#record').disabled = false; $('#record').textContent = '■ 녹음 종료'; message('녹음 중입니다. 종료 버튼을 누르면 파일을 저장합니다.');
}

$('#new-project').addEventListener('click', () => dialog.showModal());
$('#close-dialog').addEventListener('click', () => dialog.close());
$('#create-form').addEventListener('submit', event => {
  event.preventDefault(); const body = Object.fromEntries(new FormData(event.target));
  task('프로젝트를 만드는 중…', async () => { if (project) await saveCurrent(); update(await api('/api/projects', 'POST', body)); tab = 'materials'; dialog.close(); event.target.reset(); }, '새 리뷰 프로젝트를 만들었습니다.');
});
$('#projects').addEventListener('click', event => {
  const id = event.target.closest('[data-project]')?.dataset.project;
  if (!id || id === project?.id) return;
  task('프로젝트 불러오는 중…', async () => { if (project) await saveCurrent(); update(await api(`/api/projects/${id}`)); tab = 'materials'; }, '');
});
workspace.addEventListener('change', event => { if (event.target.id === 'media-upload' && event.target.files.length) { const files = [...event.target.files]; task('자료 업로드 중…', () => upload(files), '자료를 추가했습니다.'); } });
workspace.addEventListener('click', async event => {
  const button = event.target.closest('button'); if (!button) return;
  const { action, tab: nextTab, removeMedia, deleteSection, move, deleteScene } = button.dataset;
  if (action === 'record') { try { await record(); } catch (error) { recordingStream?.getTracks().forEach(track => track.stop()); setWorking(false); message(error.message, true); } return; }
  if (working) return;
  if (action === 'new') return dialog.showModal();
  if (nextTab) return task('변경사항 저장 중…', async () => { await saveCurrent(); tab = nextTab; }, '');
  if (removeMedia) { if (confirm('이 자료를 삭제하시겠어요?')) return task('자료 삭제 중…', async () => { await saveCurrent(); update(await api(url(`/media/${removeMedia}`), 'DELETE')); }); return; }
  if (action === 'delete-project') { if (confirm('프로젝트와 모든 자료를 삭제하시겠어요?')) return task('프로젝트 삭제 중…', async () => { await api(url(), 'DELETE'); projects = projects.filter(p => p.id !== project.id); project = null; }, '프로젝트를 삭제했습니다.'); return; }
  if (['copy-title', 'copy-body', 'download-text'].includes(action)) { try { if (action === 'download-text') downloadText(); else { await copyText(action === 'copy-title' ? project.review.title : bodyText()); message('클립보드에 복사했습니다.'); } } catch (error) { message(error.message, true); } return; }
  if (action === 'generate' && project.review && !confirm('기존 후기와 숏폼 구성을 새로 생성하시겠어요?')) return;
  if (action === 'transcribe' && project.transcript && !confirm('기존 전사 내용을 다시 작성하시겠어요?')) return;
  const operations = { transcribe: ['음성 전사 중…', '음성 전사가 완료되었습니다.'], generate: ['AI가 리뷰와 숏폼 구성을 작성하는 중…', '후기를 작성했습니다.'], render: ['30초 MP4 렌더링 중…', '숏폼이 완성되었습니다.'], save: ['변경사항 저장 중…', '저장했습니다.'] };
  if (operations[action]) return task(operations[action][0], async () => { await saveCurrent(); if (action !== 'save') update(await api(url(`/${action}`), 'POST')); if (action === 'generate') tab = 'article'; }, operations[action][1]);
  if (deleteSection !== undefined || action === 'add-section' || deleteScene !== undefined || action === 'add-scene' || move !== undefined) {
    const value = capture(); const review = value.review;
    if (!review) return;
    if (deleteSection !== undefined) { if (review.sections.length === 1) return message('본문은 최소 한 개가 필요합니다.', true); review.sections.splice(Number(deleteSection), 1); }
    if (action === 'add-section') review.sections.push({ heading: '', body: '', imageIds: [] });
    if (deleteScene !== undefined) review.scenes.splice(Number(deleteScene), 1);
    if (action === 'add-scene') review.scenes.push({ mediaId: visual()[0].id, caption: '' });
    if (move !== undefined) { const [i, offset] = move.split(':').map(Number); [review.scenes[i], review.scenes[i + offset]] = [review.scenes[i + offset], review.scenes[i]]; }
    return task('변경사항 저장 중…', async () => update(await api(url(), 'PATCH', { review })));
  }
});

try { projects = await api('/api/projects'); if (projects.length) project = projects[0]; render(); } catch (error) { message(error.message, true); render(); }
