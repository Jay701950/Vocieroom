보이스룸 업데이트 파일

이번에 바뀐 것
- 방 안 하단 바가 더 커졌어요. 화면 공유 버튼은 위쪽 화살표 아이콘이에요.
- 채팅창 입력칸 위에 "메시지 읽어주기" 버튼: 켜면 새 메시지를 소리 내어 읽어 줘요. 메시지를 누르면 그 메시지만 읽어 줘요.
- 채팅 알림음: 내가 말하는 중에는 울리지 않고, 다른 사람이 말하는 중에는 작게 울려요. (스피커 소리가 마이크로 들어가 목소리가 끊기는 걸 막아요)
- 화면 공유: 처음부터 높은 화질로 시작, 보는 사람 수에 맞춰 보내는 양 자동 조절, CPU/네트워크가 힘들면 프레임·해상도 자동 조절, 끊기면 자동 재연결.
  (설정 > 화면 공유 > 자동 화질 조절, 화질 옵션은 최대 20 Mbps까지)
- 10분 동안 아무도 없는 방은 자동으로 사라져요.
- 연결 도우미 서버(STUN/TURN): 기본으로 구글 + Cloudflare STUN 2곳을 써요. TURN 을 붙이면 연결이 안 되던 사람도 연결돼요. (아래 참고)

올리는 순서 (GitHub 저장소 Jay701950/Vocieroom)
1) static 폴더: audio.js, theme.js, theme.css, share.js(새 파일) 올리기. (guard.js, profile.js, friends.js 는 지난번과 같아요)
2) 저장소 맨 위의 Cargo.toml (지난번과 같아요)
3) src 폴더의 main.rs 덮어쓰기  <- 반드시 마지막에
4) Firebase 규칙은 바뀐 게 없어요.

(선택) TURN 서버 붙이기: Render > 서비스 > Environment 에 환경변수 추가
 A) Cloudflare TURN (무료 한도 있음): CF_TURN_KEY_ID, CF_TURN_API_TOKEN
    Cloudflare 대시보드의 Realtime(TURN) 메뉴에서 TURN 키를 만들면 Key ID 와 API 토큰이 나와요.
 B) 다른 TURN 서버를 여러 개: ICE_SERVERS_JSON
    예) [{"urls":["turn:주소:3478?transport=udp","turns:주소:443?transport=tcp"],"username":"아이디","credential":"비번"}]
 둘 다 넣으면 같이 써요. 넣고 나서 Render 가 다시 시작돼야 적용돼요.

index.html, admin.html, Dockerfile 은 그대로 두세요. (이 압축파일에는 들어 있지 않아요)
