use axum::{
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        Query, State,
    },
    http::{header, HeaderMap, StatusCode},
    response::{Html, IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex, OnceLock},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};
use tokio::sync::mpsc::{unbounded_channel, UnboundedSender};
use unicode_normalization::UnicodeNormalization;
use uuid::Uuid;

struct Peer {
    name: String,
    avatar: Option<String>,
    tx: UnboundedSender<Message>,
    muted: bool,
    forced: bool,
    sharing: bool,
    share_off: bool,
    cid: String,
    // 로그인한 사람의 Firebase uid (서버가 토큰으로 직접 확인한 값). 게스트는 None
    uid: Option<String>,
}
struct Room {
    name: String,
    max: usize,
    peers: HashMap<String, Peer>,
    chat: Vec<Value>,
    // 친구 전용 방: 방 주인(uid)과 서로 친구인 사람만 입장 가능
    fo: bool,
    owner: Option<String>,
    // 아무도 없게 된 시각 (10분 넘게 비어 있으면 방을 지워요)
    empty_since: Option<Instant>,
}
type Rooms = Arc<Mutex<HashMap<String, Room>>>;

fn short() -> String {
    Uuid::new_v4().simple().to_string()[..8].to_string()
}

// ---- 로그인 확인 / 이름 확인 (Firebase) ----
// static/index.html 안의 Firebase 웹 설정과 같은 값이에요. (웹 API 키는 공개돼도 되는 값)
const FB_KEY: &str = "AIzaSyBNJjiLMgiBw8O8ewz8A-r0EWXFTHaf1zw";
const FB_PROJECT: &str = "voiceroom-3f840";

fn http() -> &'static reqwest::Client {
    static C: OnceLock<reqwest::Client> = OnceLock::new();
    C.get_or_init(|| {
        reqwest::Client::builder()
            .timeout(Duration::from_secs(5))
            .build()
            .expect("http client")
    })
}

// Firebase 웹 키에 '허용 사이트(리퍼러)' 제한이 걸려 있어도 통과하도록 우리 사이트 주소를 같이 보내요.
// (Render 는 RENDER_EXTERNAL_URL 을 자동으로 넣어 줘요. 직접 지정하려면 PUBLIC_URL)
fn google(rb: reqwest::RequestBuilder) -> reqwest::RequestBuilder {
    let site = std::env::var("PUBLIC_URL").or_else(|_| std::env::var("RENDER_EXTERNAL_URL"));
    match site {
        Ok(u) if !u.is_empty() => rb.header("Referer", format!("{}/", u.trim_end_matches('/'))),
        _ => rb,
    }
}

fn fs_url(path: &str) -> String {
    format!(
        "https://firestore.googleapis.com/v1/projects/{}/databases/(default)/documents/{}?key={}",
        FB_PROJECT, path, FB_KEY
    )
}

// index.html 의 hx() 와 같은 규칙: 이름(대소문자 무시, NFC) → SHA-256 앞 16바이트 hex
fn name_hash(name: &str) -> String {
    let norm: String = name.nfc().collect::<String>().to_lowercase();
    let d = Sha256::digest(norm.as_bytes());
    d.iter().take(16).map(|b| format!("{:02x}", b)).collect()
}

// 이름 예약 문서(usernames: 로그인 아이디, nicknames: 표시이름)의 주인 uid. 확인이 안 되면 Err
async fn reservation_owner(coll: &str, name: &str) -> Result<Option<String>, ()> {
    let url = fs_url(&format!("{}/{}", coll, name_hash(name)));
    match google(http().get(url)).send().await {
        Ok(r) => match r.status().as_u16() {
            200 => {
                let v: Value = r.json().await.map_err(|_| ())?;
                Ok(Some(v["fields"]["uid"]["stringValue"].as_str().unwrap_or("").to_string()))
            }
            404 => Ok(None),
            s => {
                eprintln!("[name] {coll} 확인 실패: HTTP {s} (Firestore 규칙/웹 API 키 제한을 확인해 보세요)");
                Err(())
            }
        },
        Err(e) => {
            eprintln!("[name] {coll} 확인 실패: {e}");
            Err(())
        }
    }
}

// 이미 가입된 아이디/표시이름인지. 확인이 안 되면(네트워크 문제 등) 막지 않고 통과시켜요.
async fn registered_taken(name: &str) -> bool {
    let (a, b) = tokio::join!(reservation_owner("usernames", name), reservation_owner("nicknames", name));
    matches!(a, Ok(Some(_))) || matches!(b, Ok(Some(_)))
}

// 이 uid 가 이 이름을 쓸 자격이 있는지: 예약 문서가 내 것이고, 다른 사람 것은 없어야 해요.
async fn owns_name(uid: &str, name: &str) -> bool {
    let (a, b) = tokio::join!(reservation_owner("usernames", name), reservation_owner("nicknames", name));
    let (Ok(a), Ok(b)) = (a, b) else { return false };
    let mine = a.as_deref() == Some(uid) || b.as_deref() == Some(uid);
    let other = a.as_deref().map_or(false, |v| v != uid) || b.as_deref().map_or(false, |v| v != uid);
    mine && !other
}

enum Login {
    Ok(String, String), // (uid, 로그인 아이디)
    Bad,                // 가짜이거나 만료된 토큰
    Down,               // 구글 쪽 문제로 확인하지 못함
}

// 클라이언트가 보낸 Firebase 로그인 토큰을 구글에 물어봐서 진짜인지, 누구인지 확인해요.
async fn verify_token(tok: &str) -> Login {
    let url = format!("https://identitytoolkit.googleapis.com/v1/accounts:lookup?key={}", FB_KEY);
    let res = google(http().post(url)).json(&json!({ "idToken": tok })).send().await;
    let r = match res {
        Ok(r) => r,
        Err(e) => {
            eprintln!("[auth] 토큰 확인 실패: {e}");
            return Login::Down;
        }
    };
    let st = r.status().as_u16();
    if st == 400 {
        return Login::Bad;
    }
    if !(200..300).contains(&st) {
        eprintln!("[auth] 토큰 확인 실패: HTTP {st} (Firebase 웹 API 키 제한을 확인해 보세요)");
        return Login::Down;
    }
    let v: Value = match r.json().await {
        Ok(v) => v,
        Err(_) => return Login::Down,
    };
    let u = &v["users"][0];
    match (u["localId"].as_str(), u["displayName"].as_str()) {
        (Some(id), Some(n)) if !n.trim().is_empty() => Login::Ok(id.to_string(), n.trim().to_string()),
        _ => Login::Bad,
    }
}

// 내 표시이름(profiles 문서). 본인 토큰으로 읽어요.
async fn profile_nick(uid: &str, tok: &str) -> Option<String> {
    let r = google(http().get(fs_url(&format!("profiles/{}", uid)))).bearer_auth(tok).send().await.ok()?;
    match r.status().as_u16() {
        200 => {}
        404 => return None,
        s => {
            eprintln!("[profile] 표시이름 확인 실패: HTTP {s} (Firestore 규칙에 profiles 를 추가했는지 확인해 보세요)");
            return None;
        }
    }
    let v: Value = r.json().await.ok()?;
    let n = v["fields"]["nick"]["stringValue"].as_str()?.trim().to_string();
    if n.is_empty() {
        None
    } else {
        Some(n)
    }
}

// 로그인한 사람이 방에서 쓸 이름: 표시이름 → (없거나 자격이 없으면) 로그인 아이디. 둘 다 안 되면 None
async fn resolve_name(uid: &str, disp: &str, tok: &str) -> Option<String> {
    if let Some(n) = profile_nick(uid, tok).await {
        if owns_name(uid, &n).await {
            return Some(n);
        }
    }
    if owns_name(uid, disp).await {
        return Some(disp.to_string());
    }
    None
}

// 친구 문서가 있는지 (본인 토큰으로 읽어요. 없거나 읽을 수 없으면 false)
async fn friendship_doc(id: &str, tok: &str) -> bool {
    match google(http().get(fs_url(&format!("friendships/{}", id)))).bearer_auth(tok).send().await {
        Ok(r) => r.status().as_u16() == 200,
        Err(e) => {
            eprintln!("[friends] 친구 확인 실패: {e}");
            false
        }
    }
}

// 서로 친구인지 (양쪽 문서가 다 있어야 해요)
async fn are_friends(a: &str, b: &str, tok: &str) -> bool {
    let ab = format!("{}_{}", a, b);
    let ba = format!("{}_{}", b, a);
    let (x, y) = tokio::join!(friendship_doc(&ab, tok), friendship_doc(&ba, tok));
    x && y
}

// ---- 통화·화면 공유 연결을 도와주는 서버(STUN/TURN) 목록 ----
// 기본: 구글 STUN 은 화면(index.html)에 이미 들어 있고, 여기서 Cloudflare STUN 을 하나 더 알려 줘요.
// 선택(Render 환경변수):
//   · CF_TURN_KEY_ID + CF_TURN_API_TOKEN : Cloudflare TURN (서버가 임시 비밀번호를 만들어서 나눠 줘요)
//   · ICE_SERVERS_JSON : [{"urls":["turn:주소:3478"],"username":"아이디","credential":"비번"}, ...] 처럼 여러 개
static ICE_CACHE: OnceLock<Mutex<Option<(Instant, Vec<Value>)>>> = OnceLock::new();

// Cloudflare 가 알려 주는 주소 중 53번 포트는 연결이 느려질 수 있어서 빼요
fn drop_port_53(mut s: Value) -> Value {
    if let Some(Value::Array(a)) = s.get_mut("urls") {
        a.retain(|u| !u.as_str().map_or(false, |x| x.contains(":53?") || x.ends_with(":53")));
    }
    s
}

async fn cloudflare_ice() -> Option<Vec<Value>> {
    let id = std::env::var("CF_TURN_KEY_ID").ok().filter(|s| !s.is_empty())?;
    let token = std::env::var("CF_TURN_API_TOKEN").ok().filter(|s| !s.is_empty())?;
    let cache = ICE_CACHE.get_or_init(|| Mutex::new(None));
    {
        let c = cache.lock().unwrap();
        if let Some((t, v)) = c.as_ref() {
            if t.elapsed() < Duration::from_secs(6 * 3600) {
                return Some(v.clone());
            }
        }
    }
    for kind in ["generate-ice-servers", "generate"] {
        let url = format!("https://rtc.live.cloudflare.com/v1/turn/keys/{}/credentials/{}", id, kind);
        let r = match http().post(url).bearer_auth(&token).json(&json!({ "ttl": 86400 })).send().await {
            Ok(r) => r,
            Err(e) => {
                eprintln!("[ice] Cloudflare TURN 요청 실패: {e}");
                continue;
            }
        };
        if !r.status().is_success() {
            eprintln!("[ice] Cloudflare TURN 응답 HTTP {} (키 ID/토큰을 확인해 보세요)", r.status().as_u16());
            continue;
        }
        let v: Value = match r.json().await {
            Ok(v) => v,
            Err(_) => continue,
        };
        let ice = &v["iceServers"];
        let list: Vec<Value> = if let Some(a) = ice.as_array() {
            a.clone()
        } else if ice.is_object() {
            vec![ice.clone()]
        } else {
            continue;
        };
        let list: Vec<Value> = list.into_iter().map(drop_port_53).collect();
        *cache.lock().unwrap() = Some((Instant::now(), list.clone()));
        return Some(list);
    }
    None
}

async fn ice() -> Json<Value> {
    let mut list: Vec<Value> = vec![json!({"urls": ["stun:stun.cloudflare.com:3478"]})];
    if let Some(cf) = cloudflare_ice().await {
        list.extend(cf);
    }
    match std::env::var("ICE_SERVERS_JSON").ok().and_then(|s| serde_json::from_str::<Value>(&s).ok()) {
        Some(Value::Array(a)) => list.extend(a),
        Some(o @ Value::Object(_)) => list.push(o),
        _ => {}
    }
    Json(Value::Array(list))
}

async fn list_rooms(State(rooms): State<Rooms>) -> Json<Value> {
    let rooms = rooms.lock().unwrap();
    Json(Value::Array(
        rooms
            .iter()
            .map(|(id, r)| json!({"id": id, "name": r.name, "max": r.max, "n": r.peers.len(), "fo": r.fo, "owner": r.owner}))
            .collect(),
    ))
}

async fn add_room(State(rooms): State<Rooms>, h: HeaderMap, Json(b): Json<Value>) -> Result<Json<Value>, StatusCode> {
    let name: String = b["name"].as_str().unwrap_or("").trim().chars().take(20).collect();
    let max = b["max"].as_u64().unwrap_or(4).clamp(2, 8) as usize;
    if name.is_empty() {
        return Err(StatusCode::BAD_REQUEST);
    }
    // 친구 전용 방은 로그인한 사람만 만들 수 있고, 만든 사람이 방 주인이 돼요
    let fo = b["friends"].as_bool().unwrap_or(false);
    let mut owner: Option<String> = None;
    if fo {
        let tok = h
            .get("authorization")
            .and_then(|v| v.to_str().ok())
            .and_then(|s| s.strip_prefix("Bearer "))
            .unwrap_or("");
        match verify_token(tok).await {
            Login::Ok(uid, _) => owner = Some(uid),
            Login::Bad => return Err(StatusCode::UNAUTHORIZED),
            Login::Down => return Err(StatusCode::SERVICE_UNAVAILABLE),
        }
    }
    let mut rooms = rooms.lock().unwrap();
    if rooms.len() >= 50 {
        return Err(StatusCode::TOO_MANY_REQUESTS);
    }
    let id = short();
    rooms.insert(id.clone(), Room { name, max, peers: HashMap::new(), chat: Vec::new(), fo, owner, empty_since: Some(Instant::now()) });
    Ok(Json(json!({"id": id})))
}

#[derive(Deserialize)]
struct NQ {
    #[serde(default)]
    n: String,
}

// 게스트 닉네임 미리 확인용: 이미 가입된 이름이면 {"taken": true}
async fn nick_check(Query(q): Query<NQ>) -> Json<Value> {
    let n: String = q.n.trim().chars().take(12).collect();
    Json(json!({ "taken": !n.is_empty() && registered_taken(&n).await }))
}

#[derive(Deserialize)]
struct PQ {
    #[serde(default)]
    u: String,
}

// 친구 목록용: 주어진 uid(쉼표로 구분) 중 지금 방에 들어가 있는 사람과 그 방 정보
async fn presence(State(rooms): State<Rooms>, Query(q): Query<PQ>) -> Json<Value> {
    let want: Vec<&str> = q.u.split(',').filter(|s| !s.is_empty()).take(100).collect();
    let rooms = rooms.lock().unwrap();
    let mut out = serde_json::Map::new();
    for (rid, r) in rooms.iter() {
        for p in r.peers.values() {
            if let Some(u) = &p.uid {
                if want.contains(&u.as_str()) {
                    out.insert(u.clone(), json!({"id": rid, "title": r.name, "max": r.max, "n": r.peers.len()}));
                }
            }
        }
    }
    Json(Value::Object(out))
}

#[derive(Deserialize)]
struct Q {
    room: String,
}

async fn ws_handler(State(rooms): State<Rooms>, Query(q): Query<Q>, up: WebSocketUpgrade) -> Response {
    up.on_upgrade(move |sock| run(rooms, sock, q.room))
}

async fn run(rooms: Rooms, sock: WebSocket, room: String) {
    let (mut sink, mut stream) = sock.split();
    let (tx, mut rx) = unbounded_channel::<Message>();
    let id = short();

    // 첫 메시지 = 클라이언트가 보내는 {name, avatar, cid, token} (프사는 Firebase에서 가져온 값)
    let hello = loop {
        match stream.next().await {
            Some(Ok(Message::Text(t))) => break serde_json::from_str::<Value>(&t).unwrap_or_default(),
            Some(Ok(_)) => continue,
            _ => return,
        }
    };
    let guest: String = hello["name"].as_str().unwrap_or("").trim().chars().take(12).collect();
    let guest = if guest.is_empty() { "손님".to_string() } else { guest };

    // 로그인한 사람: 토큰을 서버가 직접 확인하고, 표시이름(없으면 아이디)을 쓸 자격이 있는지도 확인해요.
    // 확인이 안 되거나 게스트인 경우: 이미 가입된 이름(아이디/표시이름)이면 입장할 수 없어요.
    let token = hello["token"].as_str().filter(|t| !t.is_empty()).map(String::from);
    let mut name: Option<String> = None;
    let mut uid: Option<String> = None;
    if let Some(tok) = &token {
        match verify_token(tok).await {
            Login::Ok(u, disp) => {
                if let Some(n) = resolve_name(&u, &disp, tok).await {
                    name = Some(n.chars().take(12).collect());
                    uid = Some(u);
                }
            }
            Login::Bad => {
                let m = json!({"t": "err", "m": "로그인 정보를 확인하지 못했어요. 다시 로그인해 주세요"});
                let _ = sink.send(Message::Text(m.to_string())).await;
                return;
            }
            // 구글 쪽 문제로 확인을 못 한 경우엔 예전처럼 보낸 이름으로 입장시켜요 (uid 없음 → 친구 기능에 안 보임)
            Login::Down => name = Some(guest.clone()),
        }
    }
    let name: String = match name {
        Some(n) => n,
        None => {
            if registered_taken(&guest).await {
                let m = if token.is_some() {
                    json!({"t": "err", "m": "이름을 확인하지 못했어요. 설정에서 표시이름을 다시 정해 보세요"})
                } else {
                    json!({"t": "err", "code": "taken", "m": "이미 가입된 아이디예요. 다른 닉네임으로 들어와 주세요"})
                };
                let _ = sink.send(Message::Text(m.to_string())).await;
                return;
            }
            guest.clone()
        }
    };

    // 친구 전용 방: 방 주인이거나, 주인과 서로 친구여야 들어올 수 있어요
    let gate: Option<String> = {
        let rs = rooms.lock().unwrap();
        let g = rs.get(&room).filter(|r| r.fo).map(|r| r.owner.clone().unwrap_or_default());
        g
    };
    if let Some(owner) = gate {
        let ok = match (&uid, &token) {
            (Some(me), Some(t)) => *me == owner || are_friends(&owner, me, t).await,
            _ => false,
        };
        if !ok {
            let m = json!({"t": "err", "m": "친구만 들어올 수 있는 방이에요"});
            let _ = sink.send(Message::Text(m.to_string())).await;
            return;
        }
    }

    let avatar: Option<String> = hello["avatar"]
        .as_str()
        .filter(|a| {
            a.len() <= 100_000
                && a.starts_with("data:image/")
                && a.chars().all(|c| c.is_ascii_alphanumeric() || "+/=:;,".contains(c))
        })
        .map(String::from);

    let cid: String = hello["cid"].as_str().unwrap_or("").chars().take(40).collect();
    let joined: Result<(Vec<Value>, Vec<Value>), &str> = {
        let mut rs = rooms.lock().unwrap();
        // 같은 브라우저(cid)의 이전 접속이 남아 있으면 즉시 정리 → 나갔다 바로 다시 들어와도 OK
        if let Some(r) = rs.get_mut(&room) {
            if !cid.is_empty() {
                let old: Vec<String> = r.peers.iter().filter(|(_, p)| p.cid == cid).map(|(i, _)| i.clone()).collect();
                for oid in old {
                    if let Some(p) = r.peers.remove(&oid) {
                        let _ = p.tx.send(Message::Close(None));
                        broadcast(r, &json!({"t": "leave", "id": oid}).to_string());
                    }
                }
            }
        }
        match rs.get_mut(&room) {
            None => Err("없는 방이야"),
            Some(r) if r.peers.values().any(|p| p.name.to_lowercase() == name.to_lowercase()) => {
                Err("같은 이름이 이미 방에 있어요")
            }
            Some(r) if r.peers.len() >= r.max => Err("방이 꽉 찼어"),
            Some(r) => {
                let peers = r
                    .peers
                    .iter()
                    .map(|(i, p)| json!({"id": i, "name": p.name, "avatar": p.avatar, "muted": p.muted, "sharing": p.sharing, "shareOff": p.share_off}))
                    .collect();
                let m = json!({"t": "join", "id": id, "name": name, "avatar": avatar}).to_string();
                for p in r.peers.values() {
                    let _ = p.tx.send(Message::Text(m.clone()));
                }
                r.peers.insert(
                    id.clone(),
                    Peer {
                        name: name.clone(),
                        avatar: avatar.clone(),
                        tx: tx.clone(),
                        muted: false,
                        forced: false,
                        sharing: false,
                        share_off: false,
                        cid: cid.clone(),
                        uid: uid.clone(),
                    },
                );
                r.empty_since = None;
                Ok((peers, r.chat.clone()))
            }
        }
    };
    let (peers, chat) = match joined {
        Ok(p) => p,
        Err(m) => {
            let _ = sink.send(Message::Text(json!({"t": "err", "m": m}).to_string())).await;
            return;
        }
    };
    let _ = tx.send(Message::Text(
        json!({"t": "welcome", "id": id, "name": name, "avatar": avatar, "peers": peers, "chat": chat}).to_string(),
    ));

    let writer = tokio::spawn(async move {
        while let Some(m) = rx.recv().await {
            if sink.send(m).await.is_err() {
                break;
            }
        }
    });

    let mut last_chat = Instant::now().checked_sub(Duration::from_secs(1)).unwrap_or_else(Instant::now);
    // 시그널(offer/answer/ice)을 대상 사람에게 그대로 전달
    loop {
        // 60초 동안 아무 신호도 없으면(클라이언트는 25초마다 ping) 끊긴 것으로 보고 정리
        let m = match tokio::time::timeout(Duration::from_secs(60), stream.next()).await {
            Ok(Some(Ok(m))) => m,
            _ => break,
        };
        match m {
            Message::Text(t) => {
                let Ok(v) = serde_json::from_str::<Value>(&t) else { continue };
                // 채팅: 서버 메모리에만 최근 100개 보관, 도배 방지(0.35초)
                if let Some(txt) = v["chat"].as_str() {
                    let txt: String = txt.trim().chars().take(600).collect();
                    if txt.is_empty() || last_chat.elapsed() < Duration::from_millis(350) {
                        continue;
                    }
                    last_chat = Instant::now();
                    if let Some(r) = rooms.lock().unwrap().get_mut(&room) {
                        let who = r.peers.get(&id).map(|p| p.name.clone()).unwrap_or_default();
                        let ts = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0);
                        let m = json!({"t": "chat", "id": id, "name": who, "text": txt, "ts": ts});
                        r.chat.push(m.clone());
                        if r.chat.len() > 100 {
                            r.chat.remove(0);
                        }
                        broadcast(r, &m.to_string());
                    }
                    continue;
                }
                // 내가 음소거/해제하면 방 사람들에게 상태 전달
                if let Some(mu) = v["muted"].as_bool() {
                    if let Some(r) = rooms.lock().unwrap().get_mut(&room) {
                        if let Some(p) = r.peers.get_mut(&id) {
                            p.muted = mu;
                        }
                        if let Some(p) = r.peers.get(&id) {
                            let m = state_msg(&id, p);
                            broadcast(r, &m);
                        }
                    }
                    continue;
                }
                // 화면 공유 시작/종료 상태 전달
                if let Some(sh) = v["share"].as_bool() {
                    if let Some(r) = rooms.lock().unwrap().get_mut(&room) {
                        if let Some(p) = r.peers.get_mut(&id) {
                            p.sharing = sh;
                            if !sh {
                                p.share_off = false;
                            }
                        }
                        if let Some(p) = r.peers.get(&id) {
                            let m = state_msg(&id, p);
                            broadcast(r, &m);
                        }
                    }
                    continue;
                }
                let out = json!({"t": "sig", "from": id, "data": v["data"]}).to_string();
                let to = v["to"].as_str().unwrap_or("");
                if let Some(p) = rooms.lock().unwrap().get(&room).and_then(|r| r.peers.get(to)) {
                    let _ = p.tx.send(Message::Text(out));
                }
            }
            Message::Close(_) => break,
            _ => {}
        }
    }

    writer.abort();
    if let Some(r) = rooms.lock().unwrap().get_mut(&room) {
        r.peers.remove(&id);
        if r.peers.is_empty() {
            r.chat.clear(); // 방이 비면 채팅 기록 삭제
            r.empty_since = Some(Instant::now());
        }
        let m = json!({"t": "leave", "id": id}).to_string();
        for p in r.peers.values() {
            let _ = p.tx.send(Message::Text(m.clone()));
        }
    }
}

// ---- 관리자 (환경변수 ADMIN_PASSWORD 가 설정돼 있어야 동작) ----
fn is_admin(h: &HeaderMap) -> bool {
    match std::env::var("ADMIN_PASSWORD") {
        Ok(p) if !p.is_empty() => h.get("x-admin").and_then(|v| v.to_str().ok()) == Some(p.as_str()),
        _ => false,
    }
}

fn kick_msg(p: &Peer, m: &str) {
    let _ = p.tx.send(Message::Text(json!({"t": "err", "m": m}).to_string()));
    let _ = p.tx.send(Message::Close(None));
}

async fn admin_rooms(State(rooms): State<Rooms>, h: HeaderMap) -> Result<Json<Value>, StatusCode> {
    if !is_admin(&h) {
        return Err(StatusCode::UNAUTHORIZED);
    }
    let rooms = rooms.lock().unwrap();
    let list: Vec<Value> = rooms
        .iter()
        .map(|(id, r)| {
            let peers: Vec<Value> = r.peers.iter().map(|(i, p)| json!({"id": i, "name": p.name, "muted": p.muted, "sharing": p.sharing, "shareOff": p.share_off})).collect();
            json!({"id": id, "name": r.name, "max": r.max, "peers": peers})
        })
        .collect();
    Ok(Json(Value::Array(list)))
}

async fn admin_kick(State(rooms): State<Rooms>, h: HeaderMap, Json(b): Json<Value>) -> StatusCode {
    if !is_admin(&h) {
        return StatusCode::UNAUTHORIZED;
    }
    let room = b["room"].as_str().unwrap_or("");
    let peer = b["peer"].as_str().unwrap_or("");
    if let Some(p) = rooms.lock().unwrap().get(room).and_then(|r| r.peers.get(peer)) {
        kick_msg(p, "관리자에 의해 퇴장됐어요");
    }
    StatusCode::OK
}

async fn admin_delete(State(rooms): State<Rooms>, h: HeaderMap, Json(b): Json<Value>) -> StatusCode {
    if !is_admin(&h) {
        return StatusCode::UNAUTHORIZED;
    }
    if let Some(r) = rooms.lock().unwrap().remove(b["room"].as_str().unwrap_or("")) {
        for p in r.peers.values() {
            kick_msg(p, "방이 삭제됐어요");
        }
    }
    StatusCode::OK
}

fn broadcast(r: &Room, m: &str) {
    for p in r.peers.values() {
        let _ = p.tx.send(Message::Text(m.to_string()));
    }
}

fn state_msg(id: &str, p: &Peer) -> String {
    json!({"t": "state", "id": id, "muted": p.muted, "sharing": p.sharing, "shareOff": p.share_off}).to_string()
}

// 관리자: 음소거 (당사자가 직접 다시 켤 수 있음)
async fn admin_mute(State(rooms): State<Rooms>, h: HeaderMap, Json(b): Json<Value>) -> StatusCode {
    if !is_admin(&h) {
        return StatusCode::UNAUTHORIZED;
    }
    let room = b["room"].as_str().unwrap_or("");
    let peer = b["peer"].as_str().unwrap_or("");
    if let Some(r) = rooms.lock().unwrap().get_mut(room) {
        if let Some(p) = r.peers.get_mut(peer) {
            p.muted = true;
        }
        if let Some(p) = r.peers.get(peer) {
            let mut v: Value = serde_json::from_str(&state_msg(peer, p)).unwrap_or_default();
            v["admin"] = json!(true);
            broadcast(r, &v.to_string());
        }
    }
    StatusCode::OK
}

// 관리자: 화면 공유 끄기(stop) / 공유 소리만 끄기(audio_off) / 다시 켜기(audio_on)
async fn admin_share(State(rooms): State<Rooms>, h: HeaderMap, Json(b): Json<Value>) -> StatusCode {
    if !is_admin(&h) {
        return StatusCode::UNAUTHORIZED;
    }
    let cmd = b["cmd"].as_str().unwrap_or("");
    let room = b["room"].as_str().unwrap_or("");
    let peer = b["peer"].as_str().unwrap_or("");
    if let Some(r) = rooms.lock().unwrap().get_mut(room) {
        if let Some(p) = r.peers.get_mut(peer) {
            match cmd {
                "audio_off" => p.share_off = true,
                "audio_on" => p.share_off = false,
                "stop" => {
                    p.sharing = false;
                    p.share_off = false;
                }
                _ => {}
            }
            let _ = p.tx.send(Message::Text(json!({"t": "adm", "cmd": cmd}).to_string()));
        }
        if let Some(p) = r.peers.get(peer) {
            let m = state_msg(peer, p);
            broadcast(r, &m);
        }
    }
    StatusCode::OK
}

// index.html 은 그대로 두고, 새 디자인(theme.css)·글꼴과 보안(guard.js)·오디오(audio.js)·테마(theme.js)·프로필(profile.js)·친구(friends.js)를 끼워서 내려줘요
fn index_page() -> String {
    include_str!("../static/index.html")
        .replace(
            "</head>",
            "<link rel=\"preconnect\" href=\"https://cdn.jsdelivr.net\" crossorigin>\n<link rel=\"stylesheet\" href=\"https://cdn.jsdelivr.net/gh/orioncactus/pretendard@v1.3.9/dist/web/variable/pretendardvariable-dynamic-subset.css\">\n<link rel=\"stylesheet\" href=\"/theme.css\">\n</head>",
        )
        .replace(
            "</body>",
            "<script src=\"/guard.js\"></script>\n<script src=\"/audio.js\"></script>\n<script src=\"/theme.js\"></script>\n<script src=\"/share.js\"></script>\n<script type=\"module\" src=\"/profile.js\"></script>\n<script type=\"module\" src=\"/friends.js\"></script>\n</body>",
        )
}

fn js(body: &'static str) -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/javascript; charset=utf-8"), (header::CACHE_CONTROL, "no-cache")],
        body,
    )
}

fn css(body: &'static str) -> impl IntoResponse {
    (
        [(header::CONTENT_TYPE, "text/css; charset=utf-8"), (header::CACHE_CONTROL, "no-cache")],
        body,
    )
}

#[tokio::main]
async fn main() {
    let rooms: Rooms = Arc::new(Mutex::new(HashMap::new()));

    // 10분 넘게 아무도 없는 방은 자동으로 지워요 (30초마다 확인)
    let reaper = rooms.clone();
    tokio::spawn(async move {
        let mut tick = tokio::time::interval(Duration::from_secs(30));
        loop {
            tick.tick().await;
            let now = Instant::now();
            {
                let mut rs = reaper.lock().unwrap();
                for r in rs.values_mut() {
                    if r.peers.is_empty() {
                        if r.empty_since.is_none() {
                            r.empty_since = Some(now);
                        }
                    } else {
                        r.empty_since = None;
                    }
                }
                rs.retain(|_, r| {
                    !(r.peers.is_empty() && r.empty_since.map_or(false, |t| now.duration_since(t) >= Duration::from_secs(600)))
                });
            }
        }
    });
    let app = Router::new()
        .route("/", get(|| async { Html(index_page()) }))
        .route("/guard.js", get(|| async { js(include_str!("../static/guard.js")) }))
        .route("/audio.js", get(|| async { js(include_str!("../static/audio.js")) }))
        .route("/theme.js", get(|| async { js(include_str!("../static/theme.js")) }))
        .route("/share.js", get(|| async { js(include_str!("../static/share.js")) }))
        .route("/theme.css", get(|| async { css(include_str!("../static/theme.css")) }))
        .route("/profile.js", get(|| async { js(include_str!("../static/profile.js")) }))
        .route("/friends.js", get(|| async { js(include_str!("../static/friends.js")) }))
        .route("/api/rooms", get(list_rooms).post(add_room))
        .route("/api/nick", get(nick_check))
        .route("/api/presence", get(presence))
        .route("/api/ice", get(ice))
        .route("/ws", get(ws_handler))
        .route("/admin", get(|| async { Html(include_str!("../static/admin.html")) }))
        .route("/api/admin/rooms", get(admin_rooms))
        .route("/api/admin/kick", post(admin_kick))
        .route("/api/admin/delete", post(admin_delete))
        .route("/api/admin/mute", post(admin_mute))
        .route("/api/admin/share", post(admin_share))
        .with_state(rooms);

    let port = std::env::var("PORT").unwrap_or("3000".into());
    let listener = tokio::net::TcpListener::bind(format!("0.0.0.0:{port}")).await.unwrap();
    axum::serve(listener, app).await.unwrap();
}
