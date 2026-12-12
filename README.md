# Timestamp Anywhere

[Media Extended](https://github.com/aidenlx/media-extended)의 타임스탬프를 캔버스 카드를 포함해 글을 쓰는 모든 곳에서 쓰게 해 주는 옵시디언 보조 플러그인입니다. Media Extended가 설치되어 켜져 있어야 합니다.

## 하는 일

- **클릭:** 캔버스 카드를 편집하는 중에 타임스탬프를 눌러도 새 탭을 열지 않고, 이미 열려 있는 영상을 그 시간으로 옮깁니다. Ultimate Canvas Toolkit의 빠른 편집기에서도 됩니다.
- **입력:** Media Extended의 `Add timestamp to note` 명령이 커서가 있는 자리에 타임스탬프를 넣습니다. 캔버스 카드, 표 칸, 별도 창, 다른 플러그인의 입력칸에서도 됩니다.
- **내부 링크:** Media Extended의 편집기 링크 처리가 켜진 뒤 글 카드에서 `[[노트]]` 링크가 열리지 않는 문제를 막습니다.

파일 이름, 노트 제목, 그룹 이름, 검색창에는 넣지 않습니다.

## 설치 (BRAT)

1. 커뮤니티 플러그인에서 **BRAT**을 설치하고 켭니다.
2. BRAT 설정에서 **Add Beta plugin**을 누르고 아래 주소를 넣습니다.
   ```
   tlatndms2-droid/timestamp-anywhere
   ```
3. 커뮤니티 플러그인 목록에서 **Timestamp Anywhere**를 켭니다.
4. 단축키 설정에서 `Media Extended: Add timestamp to note`에 원하는 키를 정합니다.

## 알려진 한계

- Media Extended 4.2.9, Obsidian 1.15.1(Windows)에서 확인했습니다. Media Extended의 내부 구조가 바뀌면 작동하지 않을 수 있습니다.
- Media Extended를 껐다 켜면 이 플러그인도 껐다 켜야 합니다.
- 제외된 곳(제목, 검색창 등)에서 명령을 실행하면 Media Extended의 원래 동작대로, 화면에 보이는 다른 노트에 들어갈 수 있습니다.
- `Add timestamp to note` 명령만 바꿉니다. 스크린샷 등 다른 명령은 그대로입니다.
