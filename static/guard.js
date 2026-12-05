// 보이스룸 보안 (친구 기능과는 따로 동작)
//  1) 로그인한 사람: 방에 들어갈 때 Firebase 로그인 토큰을 서버에 같이 보내요. 서버가 직접 확인해서 아이디를 정해요.
//  2) 게스트: 이미 가입된 아이디(닉네임)는 입력하는 중에 미리 알려 줘요. (서버도 입장할 때 한 번 더 막아요)
// index.html 은 그대로 두고, 서버(src/main.rs 의 index_page)가 이 파일을 붙여서 내려줘요.
(() => {
  const FB = '10.14.1'; // index.html 의 Firebase 버전과 같아야 같은 로그인 정보를 써요
  const mod = (n) => import(`https://www.gstatic.com/firebasejs/${FB}/firebase-${n}.js`);
  let tok = null;
  let auth = null;
  let inited = false;

  // 토큰(JWT)의 만료 시각(ms)
  const expOf = (t) => {
    try {
      return JSON.parse(atob(t.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).exp * 1000;
    } catch (e) {
      return 0;
    }
  };
  // 아직 로그인 정보를 못 읽었거나, 토큰이 5분 안에 만료되면 true
  const stale = () => !inited || (!!tok && expOf(tok) - Date.now() < 5 * 60 * 1000);

  const ready = (async () => {
    try {
      const [{ getApp }, { getAuth, onIdTokenChanged }] = await Promise.all([mod('app'), mod('auth')]);
      // index.html 의 모듈이 Firebase 앱을 만들 때까지 잠깐 기다려요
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
      auth = getAuth(app);
      onIdTokenChanged(auth, async (u) => {
        try {
          tok = u ? await u.getIdToken() : null;
        } catch (e) {
          tok = null;
        }
        inited = true;
      });
    } catch (e) {
      console.warn('[guard] Firebase 로그인 정보를 못 읽었어요', e);
      inited = true;
    }
  })();

  // 토큰을 새로 받아 와요 (오래 안 쓰다가 돌아왔을 때 등)
  async function renew() {
    await Promise.race([ready, new Promise((r) => setTimeout(r, 3000))]);
    try {
      if (auth) {
        if (auth.authStateReady) await auth.authStateReady();
        tok = auth.currentUser ? await auth.currentUser.getIdToken(true) : null;
      }
    } catch (e) {
      tok = null;
    }
    inited = true;
  }
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && stale()) renew();
  });

  // join(): 평소엔 그대로 바로 실행해요. (모바일은 '터치한 직후'에만 오디오가 켜져서 기다리면 안 돼요)
  // 토큰이 오래됐을 때만 새로 받은 뒤에 실행해요.
  const join0 = window.join;
  if (typeof join0 === 'function') {
    window.join = function (...a) {
      const go = () => join0.apply(this, a);
      return stale() ? renew().then(go) : go();
    };
  }

  // WebSocket 첫 메시지(hello)에만 토큰을 끼워 넣어요.
  // 서버가 "이미 가입된 아이디"라고 거절하면 저장돼 있던 게스트 닉네임을 지워서 다음에 다시 물어보게 해요.
  const WS0 = window.WebSocket;
  window.WebSocket = class extends WS0 {
    constructor(...a) {
      super(...a);
      this.addEventListener('message', (e) => {
        if (typeof e.data === 'string' && e.data.includes('"code":"taken"')) localStorage.removeItem('nick');
      });
    }
    send(d) {
      if (!this.__hello && typeof d === 'string' && d.includes('"cid"')) {
        this.__hello = true;
        try {
          const o = JSON.parse(d);
          if (o && o.cid && tok) {
            o.token = tok;
            d = JSON.stringify(o);
          }
        } catch (e) {}
      }
      super.send(d);
    }
  };

  // 게스트 닉네임 입력칸: 치는 동안 미리 확인해서 안내해요.
  // (입장 버튼은 그대로 바로 동작해야 해서, 버튼을 누를 때는 기다리지 않아요)
  const nk = document.querySelector('#nk');
  if (nk) {
    const hint = document.createElement('span');
    hint.className = 'hint';
    hint.style.color = 'var(--red, #ef4444)';
    hint.hidden = true;
    hint.textContent = '이미 가입된 아이디예요. 다른 닉네임을 써 주세요';
    nk.after(hint);
    let timer;
    let bad = '';
    nk.addEventListener('input', () => {
      clearTimeout(timer);
      bad = '';
      hint.hidden = true;
      const n = nk.value.trim();
      if (!n) return;
      timer = setTimeout(async () => {
        try {
          const r = await (await fetch('/api/nick?n=' + encodeURIComponent(n))).json();
          if (r.taken && nk.value.trim() === n) {
            bad = n;
            hint.hidden = false;
          }
        } catch (e) {}
      }, 400);
    });
    const go0 = window.nickGo;
    if (typeof go0 === 'function') {
      window.nickGo = function () {
        if (bad && nk.value.trim() === bad) {
          toast('이미 가입된 아이디예요. 다른 닉네임을 써 주세요');
          return;
        }
        return go0.apply(this, arguments);
      };
    }
  }
})();
