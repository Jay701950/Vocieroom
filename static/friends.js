// 보이스룸 친구 기능
//  - 로비의 "친구" 버튼 → 표시이름으로 요청 보내기 / 받은 요청 수락·거절 / 친구 목록(지금 어느 방에 있는지) / 친구 방으로 바로 입장
//  - 친구 관계는 Firestore 'friendships' 컬렉션에 저장돼요. 한 명이 요청을 보내고 상대가 수락하면 친구예요.
//    (문서 id = 보낸사람uid_받는사람uid, 수락하면 반대 방향 문서가 하나 더 생겨서 서로 친구가 돼요)
//  - 지금 어느 방에 있는지는 서버(/api/presence)가 알려 줘요. (방에 들어가 있는 사람만 보여요)
// index.html 은 그대로 두고, 서버(src/main.rs 의 index_page)가 이 파일을 붙여서 내려줘요.
import { getApp } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js';
import { getAuth, onAuthStateChanged } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js';
import { getFirestore, doc, getDoc, setDoc, collection, query, where, onSnapshot, writeBatch } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js';

// index.html 의 모듈이 Firebase 앱을 만들 때까지 기다려요
const app = await new Promise((res) => {
  const t = () => {
    try {
      res(getApp());
    } catch (e) {
      setTimeout(t, 100);
    }
  };
  t();
});
const auth = getAuth(app);
const db = getFirestore(app);

// 이름 → 예약 문서 id (index.html 의 hx() 와 같은 규칙)
const hx = async (n) => {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(n.normalize('NFC').toLowerCase()));
  return [...new Uint8Array(h)].slice(0, 16).map((b) => b.toString(16).padStart(2, '0')).join('');
};
// 표시이름(nicknames)으로 찾고, 없으면 옛 계정(아이디가 곧 이름)인 usernames 에서 찾아요
async function lookup(name) {
  const h = await hx(name);
  const [a, b] = await Promise.all([getDoc(doc(db, 'nicknames', h)), getDoc(doc(db, 'usernames', h))]);
  const s = a.exists() ? a : b.exists() ? b : null;
  return s ? { uid: s.data().uid, name: s.data().name || name } : null;
}
// 내 표시이름 (profile.js 가 알려 줘요. 없으면 로그인 아이디)
const myName = () => (window.vrNick && window.vrNick()) || (auth.currentUser && auth.currentUser.displayName) || '';

// ---------- 화면 ----------
const svg = (d) => `<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
const ICON = {
  users: svg('<path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75"/>'),
  plus: svg('<path d="M12 5v14M5 12h14"/>'),
  x: svg('<path d="M18 6L6 18M6 6l12 12"/>'),
};

const css = document.createElement('style');
css.textContent = `
.lrow{display:flex;align-items:center;justify-content:space-between;gap:10px;margin:0 0 22px}
.lrow .sub{margin:0}
.fr-btn{display:inline-flex;align-items:center;gap:7px;flex:none}
.fr-nb{display:inline-grid;place-items:center;min-width:19px;height:19px;padding:0 5px;border-radius:99px;background:var(--red,#ef4444);color:#fff;font-size:11px;font-weight:800}
.fr-on{display:inline-block;width:8px;height:8px;border-radius:50%;background:var(--ok,#34d399);box-shadow:0 0 8px var(--ok,#34d399)}
#fbody{overflow-y:auto;margin:6px -8px 0;padding:0 8px 8px;overscroll-behavior:contain}
#fbody .srow small.ok{color:var(--ok,#34d399)}
#fbody .srow .join{padding:9px 16px}
#fbody .srow .rn{font-size:15px}
.fr-empty{color:var(--mut,#9aa0aa);padding:16px 2px;line-height:1.6;font-size:14px}
`;
document.head.append(css);

// 로비 맨 위(방 개수 줄 오른쪽)에 "친구" 버튼
const frb = document.createElement('button');
frb.id = 'frb';
frb.className = 'ghost sm fr-btn';
frb.innerHTML = `${ICON.users}<span>친구</span><span class="fr-nb" hidden></span><i class="fr-on" hidden></i>`;
const cnt = document.querySelector('#cnt');
if (cnt) {
  const row = document.createElement('div');
  row.className = 'lrow';
  cnt.before(row);
  row.append(cnt, frb);
} else {
  document.querySelector('#lobby')?.append(frb);
}

// 친구 창
const sheet = document.createElement('div');
sheet.className = 'sheet';
sheet.id = 'mFr';
sheet.innerHTML = `<div class="panel setp">
  <div class="dh"><h3>친구</h3><button class="xbtn" id="xfr" aria-label="닫기">${ICON.x}</button></div>
  <div class="cin" style="margin-top:14px"><input id="fa" maxlength="12" placeholder="표시이름으로 친구 요청 보내기" autocomplete="off"><button class="send" id="fadd" aria-label="요청 보내기">${ICON.plus}</button></div>
  <div class="fr-tip">요청을 보내면 상대가 <b>수락</b>하는 순간 친구가 돼요. 서로 따로 보낼 필요 없어요.</div>
  <div id="fbody"></div>
</div>`;
document.body.append(sheet);
const $f = (s) => sheet.querySelector(s);
sheet.addEventListener('click', (e) => {
  if (e.target === sheet) sheet.classList.remove('open');
});
$f('#xfr').onclick = () => sheet.classList.remove('open');

// ---------- 상태 ----------
let FO = new Map(); // 내가 보낸 것: 상대 uid → 문서
let FI = new Map(); // 나한테 온 것: 상대 uid → 문서
let FP = {}; // 지금 방에 있는 친구: uid → {id, title, max, n}
let lastFP = '';
let unsubs = [];
let frErr = '';
let gotO = false;
let gotI = false;
const NV = new Map(); // 상대 uid → 확인된 이름 (null=확인 중, false=가짜)
const pair = (a, b) => a + '_' + b;
const fname = (u) => {
  const v = NV.get(u);
  return !v || v.name === null ? '…' : v.name === false ? '알 수 없는 사용자' : v.name;
};
const friends = () => [...FO.keys()].filter((u) => FI.has(u)).map((u) => ({ u, name: fname(u) }));
const inReq = () => [...FI.keys()].filter((u) => !FO.has(u)).map((u) => ({ u, name: fname(u) }));
const outReq = () => [...FO.keys()].filter((u) => !FI.has(u)).map((u) => ({ u, name: FO.get(u).toName || '?' }));
// 로비의 친구 전용 방 확인용 (아직 못 불러왔으면 null)
window.vrFriends = () => (gotO && gotI ? new Set(friends().map((f) => f.u)) : null);

// 상대가 보낸 이름이 진짜 그 사람 이름인지 확인 (이름 예약 문서의 uid 와 같을 때만 인정)
async function checkNames() {
  for (const [u, d] of [...FI]) {
    const claim = d.fromName || '';
    const v = NV.get(u);
    if (v && v.claim === claim) continue;
    NV.set(u, { claim, name: null });
    try {
      const r = await lookup(claim);
      NV.set(u, { claim, name: r && r.uid === u ? r.name : false });
    } catch (e) {
      NV.delete(u);
    }
    paint();
  }
}

// 내 표시이름을 바꿨으면 내가 보낸 문서의 이름도 맞춰 줘요
function heal() {
  const u = auth.currentUser;
  const nm = myName();
  if (!u || !nm) return;
  const stale = [...FO.entries()].filter(([, d]) => d.fromName !== nm);
  if (!stale.length) return;
  const b = writeBatch(db);
  stale.forEach(([to]) => b.update(doc(db, 'friendships', pair(u.uid, to)), { fromName: nm }));
  b.commit().catch(() => {});
}
setInterval(heal, 10000);

function startFr(u) {
  stopFr();
  const fail = (e) => {
    frErr = e && e.code ? e.code : 'error';
    paint();
  };
  const col = collection(db, 'friendships');
  unsubs.push(
    onSnapshot(
      query(col, where('from', '==', u.uid)),
      (s) => {
        FO = new Map(s.docs.map((d) => [d.data().to, d.data()]));
        gotO = true;
        heal();
        refresh();
      },
      fail
    )
  );
  unsubs.push(
    onSnapshot(
      query(col, where('to', '==', u.uid)),
      (s) => {
        const first = !gotI;
        FI = new Map(s.docs.map((d) => [d.data().from, d.data()]));
        gotI = true;
        // 새 친구 요청이 오면 알려 줘요 (처음 불러올 때는 제외)
        if (!first && s.docChanges) {
          const add = s.docChanges().filter((c) => c.type === 'added' && !FO.has(c.doc.data().from));
          if (add.length) {
            toast('새 친구 요청이 왔어요');
            try {
              sfx('chat');
            } catch (e) {}
          }
        }
        checkNames();
        refresh();
      },
      fail
    )
  );
}
function stopFr() {
  unsubs.forEach((f) => f());
  unsubs = [];
  FO = new Map();
  FI = new Map();
  FP = {};
  lastFP = '';
  frErr = '';
  gotO = false;
  gotI = false;
  paint();
}
onAuthStateChanged(auth, (u) => (u ? startFr(u) : stopFr()));

// 서버에 "이 친구들 지금 어느 방에 있어?" 물어봐요 (서로 친구인 사람만)
async function poll() {
  const ids = friends().map((f) => f.u);
  if (!ids.length) {
    if (Object.keys(FP).length) {
      FP = {};
      lastFP = '';
      paint();
    }
    return;
  }
  try {
    const js = await (await fetch('/api/presence?u=' + encodeURIComponent(ids.join(',')))).text();
    if (js === lastFP) return;
    lastFP = js;
    FP = JSON.parse(js);
    paint();
  } catch (e) {}
}
setInterval(() => {
  if (!document.hidden) poll();
}, 5000);

// ---------- 그리기 ----------
function paint() {
  const n = inReq().length;
  const nb = frb.querySelector('.fr-nb');
  const on = frb.querySelector('.fr-on');
  nb.hidden = !n;
  nb.textContent = n > 9 ? '9+' : String(n);
  on.hidden = !Object.keys(FP).length;
  if (sheet.classList.contains('open')) draw();
}
function refresh() {
  paint();
  poll();
}

function mk(t, c, f, dis) {
  const b = document.createElement('button');
  b.textContent = t;
  b.className = c;
  b.onclick = f;
  if (dis) b.disabled = true;
  return b;
}
function row(name, sub, cls, btns) {
  const d = document.createElement('div');
  d.className = 'srow';
  const a = avatarEl(name);
  a.classList.add('sm');
  a.style.cursor = 'default';
  const m = document.createElement('div');
  m.style.cssText = 'flex:1;min-width:0';
  const n = document.createElement('div');
  n.className = 'rn';
  n.textContent = name;
  const s = document.createElement('small');
  s.textContent = sub;
  if (cls) s.className = cls;
  m.append(n, s);
  d.append(a, m, ...btns);
  return d;
}

function draw() {
  const out = [];
  const label = (t) => {
    const s = document.createElement('span');
    s.className = 'hint';
    s.textContent = t;
    return s;
  };
  const note = (t) => {
    const p = document.createElement('div');
    p.className = 'fr-empty';
    p.textContent = t;
    return p;
  };
  if (frErr) {
    out.push(note(frErr === 'permission-denied' ? '친구 정보를 읽을 권한이 없어요. Firebase 콘솔 → Firestore → 규칙에 friendships 규칙을 추가해 주세요.' : '친구 목록을 불러오지 못했어요 (' + frErr + ')'));
  }

  const rq = inReq();
  if (rq.length) {
    out.push(label('받은 요청 ' + rq.length));
    rq.forEach((r) => {
      const ok = typeof (NV.get(r.u) || {}).name === 'string';
      out.push(
        row(r.name, '친구가 되고 싶어 해요', '', [
          mk('수락', 'join', () => act(() => accept(r), '친구가 됐어요!'), !ok),
          mk('거절', 'ghost sm', () => act(() => del(r.u, 'in'), '요청을 거절했어요')),
        ])
      );
    });
  }

  const fl = friends().sort((a, b) => (FP[b.u] ? 1 : 0) - (FP[a.u] ? 1 : 0) || a.name.localeCompare(b.name, 'ko'));
  out.push(label('친구 ' + fl.length + '명'));
  if (!fl.length) out.push(note('아직 친구가 없어요. 위에 친구의 표시이름을 입력해서 요청을 보내 보세요.'));
  fl.forEach((f) => {
    const p = FP[f.u];
    const full = p && p.n >= p.max;
    const btns = [];
    if (p) btns.push(mk(full ? '가득 참' : '입장', 'join', () => goRoom(p), full));
    btns.push(
      mk('삭제', 'ghost sm', () => {
        if (confirm(f.name + '님을 친구에서 삭제할까요?')) act(() => del(f.u, 'both'), '친구를 삭제했어요');
      })
    );
    out.push(row(f.name, p ? '🟢 ' + p.title + ' · ' + p.n + '/' + p.max + '명' : '지금 방에 없어요', p ? 'ok' : '', btns));
  });

  const oq = outReq();
  if (oq.length) {
    out.push(label('보낸 요청 ' + oq.length));
    oq.forEach((r) => out.push(row(r.name, '수락을 기다리는 중', '', [mk('취소', 'ghost sm', () => act(() => del(r.u, 'out'), '요청을 취소했어요'))])));
  }
  $f('#fbody').replaceChildren(...out);
}

// ---------- 동작 ----------
async function act(f, ok) {
  try {
    const r = await f();
    if (ok) toast(typeof ok === 'function' ? ok(r) : ok);
  } catch (e) {
    toast(e && e.code === 'permission-denied' ? '권한 오류예요 (Firestore 규칙에 friendships를 추가했는지 확인해 주세요)' : (e && e.message) || '실패했어요');
  }
}

// 표시이름으로 친구 요청 (상대가 이미 나한테 보냈으면 바로 친구가 돼요)
async function add(name) {
  const u = auth.currentUser;
  if (!u) throw { message: '로그인이 필요해요' };
  if ([...name].length < 2) throw { message: '이름은 2자 이상이에요' };
  const t = await lookup(name);
  if (!t) throw { message: '없는 사용자예요' };
  if (t.uid === u.uid) throw { message: '나 자신은 추가할 수 없어요' };
  if (FO.has(t.uid)) throw { message: FI.has(t.uid) ? '이미 친구예요' : '이미 요청을 보냈어요' };
  await setDoc(doc(db, 'friendships', pair(u.uid, t.uid)), { from: u.uid, to: t.uid, fromName: myName(), toName: t.name });
  return FI.has(t.uid) ? 'friend' : 'sent';
}
async function accept(r) {
  const u = auth.currentUser;
  const v = NV.get(r.u);
  await setDoc(doc(db, 'friendships', pair(u.uid, r.u)), { from: u.uid, to: r.u, fromName: myName(), toName: v && v.name ? v.name : r.name });
}
// in = 받은 요청 거절, out = 보낸 요청 취소, both = 친구 삭제
async function del(uid, which) {
  const u = auth.currentUser;
  const b = writeBatch(db);
  if (which !== 'in' && FO.has(uid)) b.delete(doc(db, 'friendships', pair(u.uid, uid)));
  if (which !== 'out' && FI.has(uid)) b.delete(doc(db, 'friendships', pair(uid, u.uid)));
  await b.commit();
}

function goRoom(p) {
  sheet.classList.remove('open');
  enter(p.id, p.title, p.max);
}

async function addUi() {
  const i = $f('#fa');
  const n = i.value.trim();
  if (!n) return;
  await act(
    async () => {
      const r = await add(n);
      i.value = '';
      return r;
    },
    (r) => (r === 'friend' ? '친구가 됐어요!' : '친구 요청을 보냈어요')
  );
}
$f('#fadd').onclick = addUi;
$f('#fa').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') addUi();
});

frb.onclick = async () => {
  if (auth.authStateReady) await auth.authStateReady();
  if (!auth.currentUser) {
    toast('로그인이 필요해요');
    document.querySelector('#mAuth')?.classList.add('open');
    return;
  }
  draw();
  poll();
  sheet.classList.add('open');
};

paint();
