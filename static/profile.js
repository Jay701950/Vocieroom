// 보이스룸 프로필 확장
//  1) 가입할 때 "표시이름"을 따로 정해요. 방·채팅·친구 목록에는 아이디 대신 표시이름이 보여요. (설정에서 바꿀 수 있어요)
//  2) 방을 만들 때 "친구만 입장" 옵션. 로비에 🔒가 보이고, 서버가 입장할 때 친구인지 확인해요.
// index.html 은 그대로 두고, 서버(src/main.rs 의 index_page)가 이 파일을 붙여서 내려줘요.
import { getApp } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js';
import { getAuth, onAuthStateChanged } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js';
import { getFirestore, doc, getDoc, writeBatch } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js';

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
const $ = (s) => document.querySelector(s);
const hx = async (n) => {
  const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(n.normalize('NFC').toLowerCase()));
  return [...new Uint8Array(h)].slice(0, 16).map((b) => b.toString(16).padStart(2, '0')).join('');
};
const okName = (n) => [...n].length >= 2 && [...n].length <= 12;
let authReady = false;

// ---------- 표시이름 (이 기기에 기억해 둬요) ----------
const KEY = 'vrNick';
const cache = () => {
  try {
    return JSON.parse(localStorage.getItem(KEY) || '{}');
  } catch (e) {
    return {};
  }
};
const nickOf = (uid) => cache()[uid] || null;
const putNick = (uid, n) => {
  const c = cache();
  c[uid] = n;
  localStorage.setItem(KEY, JSON.stringify(c));
};
// 지금 로그인한 사람의 표시이름 (없으면 로그인 아이디)
window.vrNick = () => {
  const u = auth.currentUser;
  return u ? nickOf(u.uid) || u.displayName || '' : '';
};

// me.name 이 항상 표시이름이 되도록 setMe 를 감싸요
const setMe0 = window.setMe;
if (typeof setMe0 === 'function') {
  window.setMe = function (m) {
    const u = auth.currentUser;
    const n = u && nickOf(u.uid);
    if (m && n) m = { ...m, name: n };
    return setMe0.call(this, m);
  };
  try {
    if (me && auth.currentUser) setMe(me);
  } catch (e) {}
}

// 로그인하면 저장돼 있는 표시이름을 가져와요
onAuthStateChanged(auth, async (u) => {
  authReady = true;
  if (!u) return;
  try {
    const s = await getDoc(doc(db, 'profiles', u.uid));
    const n = s.exists() ? s.data().nick : null;
    if (n && n !== nickOf(u.uid)) {
      putNick(u.uid, n);
      if (me) setMe({ ...me });
    }
  } catch (e) {}
});

// 표시이름 바꾸기 (가입 직후 저장도 이걸 써요)
async function changeNick(dn) {
  const u = auth.currentUser;
  if (!u) throw { message: '로그인이 필요해요' };
  if (!okName(dn)) throw { message: '표시이름은 2~12자로 입력해 주세요' };
  const nh = await hx(dn);
  const oh = await hx(window.vrNick());
  const [ns, us] = await Promise.all([getDoc(doc(db, 'nicknames', nh)), getDoc(doc(db, 'usernames', nh))]);
  if ((us.exists() && us.data().uid !== u.uid) || (ns.exists() && ns.data().uid !== u.uid)) throw { message: '이미 사용 중인 표시이름이에요' };
  const b = writeBatch(db);
  if (ns.exists()) b.update(ns.ref, { name: dn });
  else b.set(doc(db, 'nicknames', nh), { uid: u.uid, name: dn });
  if (oh !== nh) {
    const os = await getDoc(doc(db, 'nicknames', oh));
    if (os.exists() && os.data().uid === u.uid) b.delete(os.ref);
  }
  b.set(doc(db, 'profiles', u.uid), { nick: dn });
  try {
    await b.commit();
  } catch (e) {
    throw e && e.code === 'permission-denied' ? { message: '권한 오류예요 (Firestore 규칙에 nicknames·profiles를 추가했는지 확인해 주세요)' } : { message: '이미 사용 중인 표시이름이에요' };
  }
  putNick(u.uid, dn);
  if (me) setMe({ ...me });
}

// ---------- 가입 화면: 표시이름 입력칸 ----------
const dn = document.createElement('input');
dn.id = 'dn';
dn.maxLength = 12;
dn.placeholder = '표시이름 (2~12자 · 다른 사람에게 보여요)';
dn.autocomplete = 'off';
dn.hidden = true;
$('#u')?.after(dn);
dn.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') window.auth();
});
const tab0 = window.tab;
if (typeof tab0 === 'function') {
  window.tab = function (m) {
    tab0.apply(this, arguments);
    dn.hidden = m !== 'signup';
    if (m === 'signup') $('#ah').textContent = '아이디는 로그인용, 표시이름은 다른 사람에게 보이는 이름이에요';
  };
}
const fbo = window.fb;
const signup0 = fbo && fbo.signup;
if (signup0) {
  fbo.signup = async function (n, p) {
    const d = dn.value.trim();
    if (!okName(d)) throw { message: '표시이름은 2~12자로 입력해 주세요' };
    const h = await hx(d);
    const [a, b] = await Promise.all([getDoc(doc(db, 'nicknames', h)), getDoc(doc(db, 'usernames', h))]);
    if (a.exists() || b.exists()) throw { message: '이미 사용 중인 표시이름이에요' };
    // 로그인 아이디가 남의 표시이름과 겹치면 안 돼요
    if ((await getDoc(doc(db, 'nicknames', await hx(n)))).exists()) throw { code: 'auth/email-already-in-use' };
    await signup0.call(this, n, p);
    try {
      await changeNick(d);
    } catch (e) {
      toast('가입은 됐어요. 표시이름 저장에 실패해서 설정에서 다시 정해 주세요');
    }
    dn.value = '';
  };
}

// ---------- 설정: 표시이름 바꾸기 ----------
const sh = document.createElement('div');
sh.className = 'sheet';
sh.id = 'mNickname';
sh.innerHTML = '<div class="panel"><h3>표시이름 바꾸기</h3><span class="hint" style="margin:0">방·채팅·친구 목록에서 다른 사람에게 보이는 이름이에요</span><input id="nn" maxlength="12" placeholder="새 표시이름 (2~12자)" autocomplete="off"><button class="primary wide" id="nng">변경하기</button></div>';
document.body.append(sh);
sh.addEventListener('click', (e) => {
  if (e.target === sh) sh.classList.remove('open');
});
function openNick() {
  closeSheet('mSet');
  $('#nn').value = window.vrNick();
  openSheet('mNickname');
}
async function nickGo2() {
  const b = $('#nng');
  b.disabled = true;
  try {
    await changeNick($('#nn').value.trim());
    closeSheet('mNickname');
    toast('표시이름을 바꿨어요');
  } catch (e) {
    toast(e.message || '실패했어요');
  }
  b.disabled = false;
}
$('#nng').onclick = nickGo2;
$('#nn').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') nickGo2();
});
if (typeof SETS !== 'undefined') {
  const acct = SETS[0][1];
  const r = acct.find((x) => x[1] === 'rename');
  if (r) r[2] = '로그인 아이디 바꾸기|로그인할 때 쓰는 아이디예요 (다른 사람에게는 안 보여요)';
  acct.unshift(['act', 'nickname', '표시이름 바꾸기|방·채팅·친구 목록에 보이는 이름']);
  ACT.nickname = () => need() && openNick();
}

// ---------- 방 만들기: 친구만 입장 ----------
const css = document.createElement('style');
css.textContent = '.fr-lock{margin-top:7px;font-size:12px;color:var(--mut,#9496b8)}';
document.head.append(css);
const cbtn = $('#mCreate .primary');
if (cbtn) {
  const row = document.createElement('div');
  row.className = 'srow';
  row.style.cssText = 'margin-top:16px;border-bottom:0';
  row.innerHTML = '<div>친구만 입장<small>나와 서로 친구인 사람만 들어올 수 있어요</small></div><button type="button" class="sw" id="rfo" aria-label="친구만 입장"></button>';
  cbtn.before(row);
  $('#rfo').onclick = () => $('#rfo').classList.toggle('on');
}
window.addRoom = async function () {
  const name = $('#rn').value.trim();
  if (!name) return toast('방 이름을 입력해 주세요');
  const fo = !!$('#rfo')?.classList.contains('on');
  const headers = { 'content-type': 'application/json' };
  if (fo) {
    const u = auth.currentUser;
    if (!u) return toast('친구만 입장하는 방은 로그인해야 만들 수 있어요');
    headers.authorization = 'Bearer ' + (await u.getIdToken());
  }
  const r = await fetch('/api/rooms', { method: 'POST', headers, body: JSON.stringify({ name, max: +$('#rm').value, friends: fo }) });
  if (!r.ok) return toast(r.status === 401 ? '로그인 정보를 확인하지 못했어요. 다시 로그인해 주세요' : r.status === 503 ? '확인이 안 돼요. 잠시 뒤에 다시 해 주세요' : '방을 만들 수 없어요 (방이 너무 많아요)');
  $('#rn').value = '';
  $('#rfo')?.classList.remove('on');
  closeSheet('mCreate');
  toast('방이 만들어졌어요');
  lastRooms = '';
  loadRooms();
};

// 로비 카드에 🔒 표시 + 친구가 아니면 입장 전에 안내 (서버도 한 번 더 확인해요)
const info = {};
const card0 = window.roomCard;
if (typeof card0 === 'function') {
  window.roomCard = function (r) {
    info[r.id] = r;
    const d = card0(r);
    if (r.fo) {
      const t = document.createElement('div');
      t.className = 'fr-lock';
      t.textContent = '🔒 친구만 입장';
      d.querySelector('.mid')?.append(t);
    }
    return d;
  };
}
const enter0 = window.enter;
if (typeof enter0 === 'function') {
  window.enter = function (id, title, max) {
    const r = info[id];
    if (r && r.fo && authReady) {
      const u = auth.currentUser;
      const f = window.vrFriends && window.vrFriends();
      if (!u) return toast('친구만 들어올 수 있는 방이에요. 로그인이 필요해요');
      if (f && u.uid !== r.owner && !f.has(r.owner)) return toast('친구만 들어올 수 있는 방이에요');
    }
    return enter0.apply(this, arguments);
  };
}
// 로비는 이미 한 번 그려졌을 수 있어서, 위에서 바꾼 카드 모양으로 다시 그려요
try {
  lastRooms = '';
  loadRooms();
} catch (e) {}
