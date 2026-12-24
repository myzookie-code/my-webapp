/* =====================================================================
   글자 숲 · 우리 반 실물화상기 — 앱스 스크립트(비밀값 보관소)

   API 키와 관리자 비밀번호는 Firebase가 아니라 여기 「스크립트 속성」에만 둡니다.
   학생 화면은 이 스크립트에 손글씨 그림만 보내고, 키는 끝까지 보지 못합니다.

   스크립트 속성(프로젝트 설정 → 스크립트 속성)
     GEMINI_API_KEY : Google AI Studio에서 새로 만든 키
     ADMIN_ID       : 선생님 아이디
     ADMIN_PW       : 선생님 비밀번호
   ===================================================================== */

const DAY_LIMIT = 800;          // 하루 AI 채점 상한(학생 전체)
const GAP_MS = 1500;            // 같은 기기에서 다시 부탁할 수 있는 간격
const IMG_MAX = 600000;         // 손글씨 그림 크기 상한(글자 수, 약 450KB)
const LOGIN_FAILS = 5;          // 이만큼 틀리면 그 기기는 잠시 잠김
const LOCK_SEC = 600;           // 잠기는 시간(초)
const FALLBACK_MODELS = ['gemini-flash-lite-latest', 'gemini-flash-latest'];

function doGet() { return out_({ ok: true, app: '글자 숲 비밀값 보관소' }); }

function doPost(e) {
  let q = {};
  try { q = JSON.parse((e && e.postData && e.postData.contents) || '{}'); } catch (_) { return out_({ ok: false, err: 'bad' }); }
  try {
    if (q.a === 'hand') return out_(hand_(q));
    if (q.a === 'login') return out_(login_(q));
    if (q.a === 'ping') return out_({ ok: true, ai: !!prop_('GEMINI_API_KEY') });
    return out_({ ok: false, err: 'bad' });
  } catch (err) {
    console.error('server ' + (err && err.message));
    return out_({ ok: false, err: 'server' });
  }
}

/* ---------- 손글씨 읽기 ---------- */
function hand_(q) {
  const key = prop_('GEMINI_API_KEY');
  if (!key) return { ok: false, err: 'nokey' };
  const len = Math.floor(Number(q.len));
  const img = String(q.img || '');
  const dev = dev_(q.d);
  if (!(len >= 1 && len <= 12)) return { ok: false, err: 'bad' };
  if (!img || img.length > IMG_MAX || !/^[A-Za-z0-9+/=]+$/.test(img)) return { ok: false, err: 'bad' };

  const cache = CacheService.getScriptCache();
  if (cache.get('gap_' + dev)) return { ok: false, err: 'busy' };
  cache.put('gap_' + dev, '1', Math.max(1, Math.ceil(GAP_MS / 1000)));
  if (!count_()) return { ok: false, err: 'limit' };

  const prompt = '초등학교 1학년 어린이가 칸에 펜으로 쓴 한글 손글씨예요. ' + len + '글자 칸이 있어요.\n' +
    '맞춤법을 고치거나 낱말을 짐작하지 말고, 보이는 글자를 쓰인 그대로 읽어 주세요. 받침이 빠졌으면 빠진 대로, 틀린 글자는 틀린 대로 적어요.\n' +
    '알아볼 수 없는 칸은 "?"로 적어요. JSON 하나만 답하세요: {"text":"읽은 글자"}';
  const parts = [{ text: prompt }, { inline_data: { mime_type: 'image/jpeg', data: img } }];

  const models = models_(key);
  for (let i = 0; i < models.length; i++) {
    const model = models[i];
    for (let plain = 0; plain < 2; plain++) {
      const gc = { responseMimeType: 'application/json', temperature: 0 };
      if (!plain) gc.thinkingConfig = /2\.5/.test(model) ? { thinkingBudget: 0 } : { thinkingLevel: 'minimal' };
      const r = UrlFetchApp.fetch('https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent', {
        method: 'post', contentType: 'application/json', muteHttpExceptions: true,
        headers: { 'x-goog-api-key': key },
        payload: JSON.stringify({ contents: [{ role: 'user', parts: parts }], generationConfig: gc })
      });
      const code = r.getResponseCode();
      if (code === 400 && !plain) continue;          // 생각 설정을 모르는 모델이면 설정 없이 한 번 더
      if (code !== 200) { console.error('gemini ' + model + ' ' + code); break; }
      let d = {};
      try { d = JSON.parse(r.getContentText()); } catch (_) { break; }
      const c = (d.candidates && d.candidates[0]) || {};
      const t = ((c.content && c.content.parts) || []).filter(function (p) { return !p.thought; }).map(function (p) { return p.text || ''; }).join('');
      const m = t.match(/\{[\s\S]*\}/);
      let o = null;
      try { o = m ? JSON.parse(m[0]) : null; } catch (_) { o = null; }
      if (o && typeof o.text === 'string') return { ok: true, text: o.text.replace(/\s+/g, '').slice(0, 40) };
      break;
    }
  }
  return { ok: false, err: 'ai' };
}

/* 쓸 수 있는 가벼운 flash 모델을 6시간마다 다시 고름(전과 같은 기준) */
function models_(key) {
  const cache = CacheService.getScriptCache();
  const hit = cache.get('models');
  if (hit) { try { return JSON.parse(hit); } catch (_) {} }
  let list = FALLBACK_MODELS;
  try {
    const r = UrlFetchApp.fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=200', { muteHttpExceptions: true, headers: { 'x-goog-api-key': key } });
    if (r.getResponseCode() === 200) {
      const d = JSON.parse(r.getContentText());
      const names = (d.models || []).filter(function (m) { return (m.supportedGenerationMethods || []).indexOf('generateContent') >= 0; })
        .map(function (m) { return String(m.name).replace(/^models\//, ''); })
        .filter(function (n) { return /flash/i.test(n) && !/image|tts|audio|live|embed|native|thinking|exp|computer|robotics|8b/i.test(n); });
      const ver = function (n) { const m = n.match(/gemini-(\d+(?:\.\d+)?)/); return m ? parseFloat(m[1]) : 0; };
      names.sort(function (a, b) { return ((/lite/i.test(b)) - (/lite/i.test(a))) || ((/preview/i.test(a)) - (/preview/i.test(b))) || (ver(b) - ver(a)); });
      if (names.length) list = names.slice(0, 3);
    }
  } catch (err) { console.error('models ' + (err && err.message)); }
  cache.put('models', JSON.stringify(list), 21600);
  return list;
}

/* 하루 상한(서울 날짜 기준). 넘으면 false */
function count_() {
  const l = LockService.getScriptLock();
  l.waitLock(10000);
  try {
    const p = PropertiesService.getScriptProperties();
    const day = Utilities.formatDate(new Date(), 'Asia/Seoul', 'yyyyMMdd');
    const raw = p.getProperty('USE') || '';
    const n = raw.indexOf(day + ':') === 0 ? Number(raw.split(':')[1]) || 0 : 0;
    if (n >= DAY_LIMIT) return false;
    p.setProperty('USE', day + ':' + (n + 1));
    return true;
  } finally { l.releaseLock(); }
}

/* ---------- 선생님 로그인 ---------- */
function login_(q) {
  const id = prop_('ADMIN_ID'), pw = prop_('ADMIN_PW');
  if (!id || !pw) return { ok: false, err: 'noadmin' };
  const dev = dev_(q.d);
  const cache = CacheService.getScriptCache();
  const fails = Number(cache.get('fail_' + dev)) || 0;
  if (fails >= LOGIN_FAILS) return { ok: false, err: 'locked' };
  if (String(q.id || '').trim() === id && String(q.pw || '') === pw) {
    cache.remove('fail_' + dev);
    return { ok: true };
  }
  cache.put('fail_' + dev, String(fails + 1), LOCK_SEC);
  return { ok: false, err: 'wrong' };
}

/* ---------- 도우미 ---------- */
function prop_(k) { return PropertiesService.getScriptProperties().getProperty(k) || ''; }
function dev_(d) { const s = String(d || '').replace(/[^a-z0-9]/gi, '').slice(0, 16); return s || 'none'; }
function out_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

/* 편집기에서 실행해 연결을 확인합니다(키 값은 보여 주지 않음). */
function 연결시험() {
  const key = prop_('GEMINI_API_KEY');
  if (!key) { console.log('✗ 스크립트 속성에 GEMINI_API_KEY가 없어요.'); return; }
  const r = UrlFetchApp.fetch('https://generativelanguage.googleapis.com/v1beta/models?pageSize=5', { muteHttpExceptions: true, headers: { 'x-goog-api-key': key } });
  const code = r.getResponseCode();
  if (code === 200) console.log('✓ 연결 성공. 쓸 모델: ' + models_(key).join(', '));
  else if (code === 400 || code === 403) console.log('✗ 키가 맞지 않아요(' + code + '). 새 키를 다시 붙여 넣어 주세요.');
  else console.log('✗ 연결 실패(' + code + '). 잠시 뒤 다시 해 보세요.');
  console.log(prop_('ADMIN_ID') && prop_('ADMIN_PW') ? '✓ 선생님 아이디·비밀번호가 있어요.' : '✗ ADMIN_ID 또는 ADMIN_PW가 없어요.');
}
