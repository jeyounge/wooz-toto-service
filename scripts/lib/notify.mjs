// 텔레그램 알림 — 배치 이벤트(배팅·심층분석·결과·실패·로그인 만료)를 사용자 텔레그램으로 보낸다.
// .env.local의 TELEGRAM_BOT_TOKEN · TELEGRAM_CHAT_ID가 없으면 아무것도 안 한다(배치는 그대로 돈다).
// 알림 실패는 배치를 멈추지 않는다(로그만). 분석·기록 톤 — 구매 권유 문구는 쓰지 않는다.
import { readFileSync, writeFileSync, mkdirSync } from 'fs';
import { execFile } from 'child_process';

const STATE = new URL('../../logs/notify-state.json', import.meta.url);
const MAX = 3800; // 텔레그램 4096자 한도 여유

export function loadState() { try { return JSON.parse(readFileSync(STATE, 'utf8')); } catch { return {}; } }
export function saveState(s) { mkdirSync(new URL('../../logs/', import.meta.url), { recursive: true }); writeFileSync(STATE, JSON.stringify(s, null, 1)); }

const kstHour = (t = Date.now()) => new Date(t + 9 * 3600e3).getUTCHours();

/**
 * @param {Record<string,string>} env .env.local 값 (TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID)
 * @param {string} text 평문
 * @param {{silent?: boolean, log?: Function}} opts silent = 소리 없이 (자정~07시는 자동으로 무음)
 */
export async function telegram(env, text, { silent, log } = {}) {
  const token = env.TELEGRAM_BOT_TOKEN || process.env.TELEGRAM_BOT_TOKEN;
  const chat = env.TELEGRAM_CHAT_ID || process.env.TELEGRAM_CHAT_ID;
  if (!token || !chat || process.env.NOTIFY === '0') return false;
  const body = text.length > MAX ? `${text.slice(0, MAX)}\n…(생략)` : text;
  try {
    const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: chat, text: body, disable_web_page_preview: true, disable_notification: silent ?? kstHour() < 7 }),
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) { log?.(`   텔레그램 전송 실패 ${res.status}: ${(await res.text()).slice(0, 200)}`); return false; }
    return true;
  } catch (e) { log?.(`   텔레그램 전송 실패: ${e.message}`); return false; }
}

/** 심층분석 오류 종류: login(인증 만료·로그아웃) / limit(구독 사용량 한도) / other */
export function errorKind(msg = '') {
  const m = String(msg);
  if (/usage limit|rate.?limit|limit reached|limit will reset|too many requests|\b429\b|한도/i.test(m)) return 'limit';
  if (/not logged in|log ?in|logged out|authenticat|unauthori[sz]ed|\b401\b|credential|oauth|invalid api key/i.test(m)) return 'login';
  return 'other';
}

/** `claude auth status` → {loggedIn, loginExpiresAt, subscriptionType} | {error} */
export function claudeAuthStatus(bin) {
  return new Promise((resolve) => {
    const env = { ...process.env };
    for (const k of Object.keys(env)) if (/^ANTHROPIC_(API_KEY|AUTH_TOKEN)$|^CLAUDECODE$|^CLAUDE_CODE_ENTRYPOINT$/.test(k)) delete env[k];
    execFile(bin, ['auth', 'status'], { env, windowsHide: true, timeout: 60000 }, (err, stdout) => {
      try {
        const j = JSON.parse(stdout);
        resolve({ loggedIn: !!j.loggedIn, loginExpiresAt: j.loginExpiresAt || null, subscriptionType: j.subscriptionType || null });
      } catch { resolve({ error: err?.message || String(stdout).slice(0, 200) || 'auth status 출력 없음' }); }
    });
  });
}
