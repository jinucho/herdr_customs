# Herdr Customs 작업 지침

## 작업 시작

[jinucho/herdr_customs](https://github.com/jinucho/herdr_customs)의 전용 체크아웃에서 작업한다. 기본 위치는 macOS의 `~/my_ws/herdr_customs`, Windows의 `~/Documents/Codex/herdr_customs`다. 채팅 폴더, 배포 ZIP, 설치된 앱 파일을 개발 원본으로 쓰지 않는다.

1. `git status`와 `git fetch origin --tags`로 로컬 변경, 원격 `main`, 기존 태그를 확인한다.
2. 사용자 변경을 보존하고 최신 배포본을 기준으로 수정한다. 다른 기기에 기존 버전만 적용할 때는 [전달받은 태그로 설치](docs/install.md#버전-선택)한다.

## 수정과 검증

- [소스 위치](docs/development.md#수정할-파일-찾기)를 확인한다. 공통 변경은 macOS, Windows 네이티브, WSL Ubuntu 경로를 함께 점검한다.
- 동작이 바뀌면 [사용법](docs/usage.md)이나 [작업 인수](docs/handoff.md)를 갱신한다. 설치 명령과 버전 예시는 [설치 안내](docs/install.md)에서 관리한다.
- 배포 전에 [src/release.json](src/release.json)의 `version`과 `history` 첫 항목을 새 태그와 일치시키고 변경 사항을 요약한다. 필요한 경우에만 `minimum`에 `Herdr` 및 `hc`의 최소 버전을 숫자 세 자리 형식으로 지정한다.
- [변경 영역별 테스트](docs/development.md#테스트)를 실행한다. 설치기와 업데이트 회귀 테스트는 macOS 또는 WSL에서 `python3 -B tests/test_install.py`와 `python3 -B tests/test_update.py`로 실행한다.
- 공개할 파일을 검토하고 배포할 변경을 커밋한다. 인증 정보, 대화 기록, 사용량 데이터, 기기별 설정과 백업은 제외한다.

## 배포

1. 커밋한 저장소 루트에서 [macOS](docs/install.md#macos), [Windows 단독](docs/install.md#windows-단독) 또는 [Windows와 WSL](docs/install.md#windows와-wsl) 절차로 미리보기 후 적용한다. 기존 설치 방식을 유지하고 WSL 연동 기기에서는 Ubuntu 백엔드도 함께 설치한다. 기존 모델·추론 설정과 진행 중인 세션을 보존한다.
2. 실제 사용 경로에서 변경을 확인하고 미리보기를 반복해 변경 예정 0개를 확인한다. 실패하면 원인을 해결하고 다시 검증한다.
3. 새 태그는 `vMAJOR.MINOR.PATCH` 형식을 쓴다. 호환성이 깨지면 major, 호환되는 기능 추가는 minor, 버그 수정과 문서 변경은 patch를 올린다. 기존 태그는 옮기지 않는다.
4. 검증한 `main`에서 아래 `vX.Y.Z`를 실제 버전으로 바꿔 실행한다. 원격 브랜치와 태그가 모두 검증한 커밋을 가리키는지 확인한다.

```sh
git tag vX.Y.Z
git push --atomic origin main refs/tags/vX.Y.Z
git ls-remote origin refs/heads/main refs/tags/vX.Y.Z
```

완료 보고에는 실기기 검증과 모의 테스트 범위를 구분하고 새 태그 링크를 포함한다. Mac 업데이트 명령에는 실제 태그와 해당 기기의 Python 실행 방식을 사용한다.
