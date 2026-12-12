// 텔레그램 알림 연결: .env.local의 TELEGRAM_BOT_TOKEN으로 봇에 온 메시지를 읽어 chat id를 찾고,
// TELEGRAM_CHAT_ID를 .env.local에 적은 뒤 시험 메시지를 보낸다.
// 사용: 1) @BotFather에서 만든 봇 토큰을 .env.local에 TELEGRAM_BOT_TOKEN=... 로 넣는다
//       2) 텔레그램에서 그 봇에게 아무 메시지(/start)를 보낸다
//       3) node scripts/telegram-setup.mjs
import { readFileSync, appendFileSync } from 'fs';
import { telegram } from './lib/notify.mjs';

async function main() {
const ENV = new URL('../.env.local', import.meta.url);
const raw = readFileSync(ENV, 'utf8');
const env = {};
raw.split(/\r?\n/).forEach((line) => { const m = line.match(/^\s*([\w]+)\s*=\s*(.*)\s*$/); if (m) env[m[1]] = m[2].replace(/^["']|["']$/g, '').trim(); });
const token = env.TELEGRAM_BOT_TOKEN;
if (!token) { console.log('.env.local에 TELEGRAM_BOT_TOKEN이 없습니다.'); process.exitCode = 1; return; }

const me = await (await fetch(`https://api.telegram.org/bot${token}/getMe`)).json();
if (!me.ok) { console.log(`토큰 확인 실패: ${me.description}`); process.exitCode = 1; return; }
console.log(`봇: @${me.result.username}`);

let chat = env.TELEGRAM_CHAT_ID;
if (!chat) {
  const up = await (await fetch(`https://api.telegram.org/bot${token}/getUpdates`)).json();
  const chats = [...new Map((up.result || []).map((u) => u.message?.chat || u.my_chat_member?.chat).filter(Boolean).map((c) => [c.id, c])).values()];
  if (!chats.length) { console.log(`@${me.result.username} 에게 텔레그램에서 아무 메시지(/start)를 보낸 뒤 다시 실행하세요.`); process.exitCode = 1; return; }
  if (chats.length > 1) { console.log('여러 대화가 있습니다. 원하는 id를 .env.local에 TELEGRAM_CHAT_ID=... 로 넣으세요:'); chats.forEach((c) => console.log(`  ${c.id} (${c.type})`)); process.exitCode = 1; return; }
  chat = String(chats[0].id);
  appendFileSync(ENV, `${raw.endsWith('\n') ? '' : '\n'}TELEGRAM_CHAT_ID=${chat}\n`);
  console.log('TELEGRAM_CHAT_ID를 .env.local에 저장했습니다.');
}
const ok = await telegram({ TELEGRAM_BOT_TOKEN: token, TELEGRAM_CHAT_ID: chat }, '✅ 토토 Z 알림 연결 완료\n배팅 · 심층분석 · 결과 · 실패 · 로그인 만료를 여기로 보냅니다.', { silent: false, log: console.log });
console.log(ok ? '시험 메시지를 보냈습니다.' : '시험 메시지 전송 실패');
}
await main();
