# Herdr Customs

Herdr에서 Claude Code, Codex, agy를 함께 쓰는 작업 환경입니다. 메인이 구현·플래닝·아키텍처·리뷰를 별도 세션에 맡기고, 다른 CLI로 전환해도 작업 요약과 위임 결과를 이어받을 수 있습니다.

## 다른 장치에서 설치

[설치 전 확인과 첫 설치](docs/install.md) · [기존 설치 업데이트](docs/install.md#버전-선택) · [배포 태그](https://github.com/jinucho/herdr_customs/tags)

macOS는 터미널에서, Windows는 PowerShell에서 설치합니다. Windows 설치 한 번으로 네이티브 환경과 WSL Ubuntu를 함께 구성합니다. 설치가 끝나면 Herdr에서 `role-workspace` 레이아웃을 선택하세요.

## 어떤 작업을 하시나요?

| 목적 | Herdr에서 할 일 |
| --- | --- |
| 새 작업 시작 | 대상 폴더의 터미널을 선택하고 **메인**을 누릅니다. [역할과 도구 모음](docs/usage.md) |
| 여러 역할에 작업 분담 | 메인에게 역할과 범위를 지정해 [위임](docs/usage.md#메인에서-위임하기)을 요청합니다. |
| 이전 메인 작업 계속하기 | **메인 ▾ → 메인 작업 이어가기…**에서 작업을 고릅니다. 원래 CLI는 **재개**, 다른 CLI는 [**인수**](docs/handoff.md)로 이어갑니다. |
| 모델별 속도 확인 | **TPS 리포트 열기**에서 CLI를 고른 뒤 **전체 모델**을 눌러 원하는 모델을 선택합니다. |
| 서브세션의 회신 찾기 | [위임 결과 확인](docs/handoff.md#회신이-보이지-않을-때)에서 전송·확인·반영 상태를 구분합니다. |
| 승인 요청이나 쓰기 범위 확인 | [역할별 권한](docs/usage.md#역할별-권한)에서 CLI별 실행 방식을 확인합니다. |

작업 기록은 실행 환경별로 보관됩니다. Windows와 WSL, 다른 장치 사이에서 자동으로 동기화되지는 않습니다.

## 저장소 안내

- [개발 안내](docs/development.md)에서 수정할 소스와 테스트를 찾을 수 있습니다.
- [AGENTS.md](AGENTS.md)에 작업 원칙과 배포 순서를 정리했습니다.
- [외부 소스와 라이선스](THIRD_PARTY.md)에 Herdr에서 가져온 파일과 변경 사항을 기록했습니다.
