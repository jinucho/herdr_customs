# 외부 소스와 라이선스

[Herdr App v0.1.15](https://github.com/herdrdev/herdr-app/tree/v0.1.15)는 Apache License 2.0으로 배포됩니다. 원본 [라이선스](licenses/Herdr-Apache-2.0.txt)와 [제삼자 고지](licenses/Herdr-THIRD-PARTY-NOTICES.txt)를 함께 제공합니다.

| 파생 파일 | 변경 내용 |
| --- | --- |
| Windows의 [메뉴](src/mods/windows/wsl-home-menu/), [공간](src/mods/windows/wsl-home-spaces/), [탭](src/mods/windows/wsl-home-tabs/) | 원본 메뉴·공간·탭 모드에 WSL 홈 이동과 사용자 정의 메뉴 선택을 추가했습니다. |
| [macOS 레이아웃](src/layouts/macos.json), [Windows 레이아웃](src/layouts/windows.json) | 터미널 위에 역할 도구 모음을 배치하고 Windows에서 WSL 탐색 모드를 선택합니다. 원본의 `cloned_from` 정보를 유지합니다. |

아이콘, 글꼴, 데스크톱 앱과 [Herdr Core](https://github.com/herdrdev/herdr-core) 실행 파일은 사용자의 Herdr 설치본에서 가져옵니다.
