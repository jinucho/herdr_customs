# 외부 소스와 라이선스

[Herdr App](https://github.com/herdrdev/herdr-app)의 기본 화면을 사용합니다. 기존 v0.1.15 기반 파생본에 대한 [라이선스](licenses/Herdr-Apache-2.0.txt)와 [제삼자 고지](licenses/Herdr-THIRD-PARTY-NOTICES.txt)를 보존합니다. 현재 버전의 원본과 고지는 각 기기의 Herdr 설치본을 참조하세요.

| 파생 파일 | 변경 내용 |
| --- | --- |
| Windows 메뉴·공간·탭 | [화면 생성기](src/bin/desktop_ui.py)가 설치된 모드를 복제해 [셸 선택](src/mods/windows/shell.js)을 연결하고 원본 이름과 버전을 기록합니다. |
| macOS·Windows 레이아웃 | 기본 레이아웃에 역할 도구 모음을 배치하고 Windows에서는 커스텀 모드를 선택합니다. |

아이콘, 글꼴, 데스크톱 앱과 [Herdr Core](https://github.com/herdrdev/herdr-core) 실행 파일은 사용자의 Herdr 설치본에서 가져옵니다.
