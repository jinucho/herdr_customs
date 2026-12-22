# 개발 안내

[처음으로](../README.md) · [작업 및 배포 규칙](../AGENTS.md) · [설치와 업데이트](install.md)

## 수정할 파일 찾기

배포할 원본은 [src](../src/)에 있습니다. UI는 데스크톱 운영체제에 맞춰 선택하고, 역할은 터미널이 실행되는 환경에서 시작합니다. Windows 앱으로 WSL 공간을 열면 Windows 화면과 Ubuntu 실행기를 함께 사용합니다.

| 바꾸려는 동작 | 소스 |
| --- | --- |
| 역할별 지침 | [메인](../src/roles/main.md), [구현](../src/roles/code.md), [플래닝](../src/roles/planner.md), [아키텍처](../src/roles/architect.md), [리뷰](../src/roles/reviewer.md) |
| 네 서브 역할에 공통으로 붙는 작업·회신 규칙 | [roles/worker-rules.md](../src/roles/worker-rules.md) |
| 첫 설치용 모델과 실행 명령 | [roles/defaults.json](../src/roles/defaults.json) |
| 세션 시작과 재개 | [macOS·WSL 실행기](../src/bin/herdr-role-session), [Windows 네이티브 실행기](../src/bin/windows-role.cjs) |
| 역할별 권한과 CLI 옵션 | [herdr-policy.cjs](../src/bin/herdr-policy.cjs) |
| 위임·회신·결과 문서 | [위임 처리](../src/bin/herdr-work.cjs), [보관과 정리](../src/bin/herdr-lifecycle.cjs), [세션별 중계](../src/bin/herdr-relay.cjs), [문서와 보고 도구](../src/bin/herdr-document.cjs) |
| 메인 작업 이어가기와 자동 기록 | [기존 메인 대화 연결](../src/bin/herdr-history.cjs), [인수·조회](../src/bin/herdr-context.cjs), [대화 식별과 갱신](../src/bin/herdr-autosave.cjs), [기록 추출](../src/bin/herdr-activity.cjs) |
| 모델 설정, 한도와 TPS 수집 | [역할별 모델](../src/bin/herdr-role-models), [한도](../src/bin/herdr-quota), [TPS](../src/bin/herdr-tps.cjs), [agy TPS](../src/bin/agy-tps.cjs) |
| 공통 화면 | [도구 모음](../src/mods/shared/role-launcher/toolbar.js), [이어가기 창](../src/mods/shared/role-model-settings/takeover.js), [TPS 리포트](../src/mods/shared/tps-report/) |
| Mermaid 패널 | [응답 감지](../src/bin/herdr-charts.cjs), [입력과 탭 연결](../src/bin/herdr-mermaid), [브라우저 렌더러](../src/bin/herdr-mermaid.cjs), [패널 화면](../src/mods/shared/mermaid-view/) |
| 플랫폼별 화면과 레이아웃 | [macOS 모드](../src/mods/macos/), [Windows 모드](../src/mods/windows/), [기본 화면에 커스텀 적용](../src/bin/desktop_ui.py) |
| 설치·백업·복원 | [설치 진입점](../install.py), [Windows와 WSL 연결](../windows/setup.py) |
| 커스텀 업데이트 | [배포 버전과 이력](../src/release.json), [조회와 설치](../src/bin/customs_update.py), [알림](../src/mods/common/update-client.js), [설정 탭](../src/mods/shared/role-model-settings/updates.js) |
| 하네스 업데이트 | [실행 파일과 설치 방식 판별](../src/bin/harness_update.py), [하네스 탭](../src/mods/shared/role-model-settings/updates.js) |

설치기는 메인을 제외한 네 역할의 본문 끝에 `worker-rules.md`를 한 번 붙입니다. [역할 템플릿 이전 처리](../src/roles/templates.py)는 이전 배포본문과 로컬 본문을 비교해 추가 지침과 검토용 차이 파일을 분리합니다. 모델 설정 헤더를 보존하고 배포 본문을 갱신합니다. [사용자 지침](usage.md#사용자-지침-추가)은 실행기가 시작 시 읽습니다.

### 실행 경로

1. 데스크톱의 `role-launcher`가 현재 공간과 터미널 경로를 확인합니다. 모델 선택과 작업 이어가기 창은 `role-model-settings`가 엽니다.
2. 실행기가 역할 템플릿의 명령과 본문을 읽습니다. `herdr-policy.cjs`가 CLI별 권한과 작업 폴더를 정합니다. 실행 권한을 변경할 때는 역할 프롬프트와 이 정책의 책임을 구분하세요.
3. 메인에서 위임하면 `herdr-work.cjs`가 요청과 회신을 연결합니다. Codex 메인과 agy는 `herdr-relay.cjs`를 거쳐 호스트에 요청합니다. Codex 위임 대화는 전용 저장소를 사용합니다.
4. 설치기와 업데이트 도구는 `desktop_ui.py`에서 설치된 본체의 `layouts/main.json`과 Windows 모드 사본을 조합합니다. 기본 화면 구조가 바뀌면 이 모듈의 확인 조건과 변환 코드를 함께 점검하세요. 개인 설정은 이전 생성본과 비교해 블록 ID별로 병합합니다. 자동 갱신은 로컬에서 화면만 처리하며 현재 커스텀 커밋과 WSL 백엔드를 변경하지 않습니다.

### 자동 기록의 대화 식별

| CLI | 현재 메인과 연결하는 기준 |
| --- | --- |
| Claude Code | 새 세션 ID 또는 재개한 CLI 프로세스의 세션 정보, 대화 행의 작업 폴더와 ID |
| Codex | CLI 대화의 실제 프로젝트 경로와 해당 실행의 전용 중계 폴더가 기록된 세션 또는 턴 설정 |
| agy | 실행별 에이전트 이름 또는 재개할 대화 ID, 작업 폴더가 일치하는 최상위 대화 |

`continuations`는 현재 폴더에서 메인 표시, 위임 영수증과 회신 번호를 확인해 예전 대화를 연결합니다. 같은 대화 ID는 목록에서 묶고, 선택한 티켓으로 인수에 성공할 때만 위임과 수동 요약을 합칩니다. 같은 프로젝트의 최근 파일을 임의로 고르지 않습니다. 인수 후에는 작업 소유자와 티켓을 확인해 이전 메인의 기록 갱신을 차단합니다. [사용자에게 보이는 기록과 한계](handoff.md#자동-체크포인트)

## 설치 후 경로

| 대상 | 기본 위치 |
| --- | --- |
| macOS·WSL 실행기 | `~/.local/bin/` |
| 역할 템플릿 | 각 환경의 `~/.config/herdr-core/templates/`. WSL을 연결한 Windows는 Ubuntu의 템플릿을 공유합니다. |
| 데스크톱 화면 | 앱 설정 폴더 아래 `mods/`와 `layouts/role-workspace.json` |
| Windows 실행기 | 앱 설정 폴더의 `windows-role.cjs`와 공용 실행 모듈 |
| 사용자 지침 | 역할 템플릿과 같은 환경의 `~/.config/herdr-customs/instructions/` |
| 이전 배포 본문·검토용 차이 파일·레이아웃 병합 기준 | 각 환경의 `~/.local/state/herdr-customs/` 아래 `prompts/`, `prompt-reviews/`, `layouts/` |
| 설치 버전 및 자동 확인 | 같은 폴더의 `installed.json`에 설치 버전과 파일 목록을 기록합니다. 데스크톱에서만 `customs_update.py`와 `updates.json`으로 알림과 설치 상태를 관리합니다. |
| 설치 원본 비교 | 각 환경의 `~/.local/state/herdr-customs/originals.zlib`에 기기 경로를 치환한 배포 파일을 보관합니다. 역할 설정 헤더와 개인 지침은 제외하고, 비교 전에 원본 해시를 확인합니다. 이 파일은 공개 저장소에 포함하지 않습니다. |
| 백업과 작업 기록 | [설치 백업](install.md#업데이트가-보존하는-내용), [위임과 체크포인트 DB](handoff.md#저장-위치와-개인정보) |

앱 설정 폴더의 기본값은 `~/.config/herdr-app`이며 `HERDR_APP_HOME`이 우선합니다. macOS와 WSL의 기본 설정 루트는 `XDG_CONFIG_HOME`으로 바꿀 수 있습니다. 설치기가 실행 파일과 사용자 경로를 치환하므로 설치된 사본을 저장소에 복사하지 마세요.

## 테스트

저장소 루트에서 실행합니다. Python 설치기 테스트는 macOS 또는 WSL에서 임시 홈을 사용합니다.

```sh
python3 -B tests/test_install.py
python3 -B tests/test_update.py
python3 -B tests/test_harnesses.py
node --test tests/*.cjs
```

실제 Codex 샌드박스까지 확인할 때는 마지막 명령을 `HERDR_TEST_SANDBOX=1 node --test tests/*.cjs`로 실행합니다. 기본 실행은 이 검사 하나를 건너뜁니다.

Windows 단독 설치는 PowerShell에서 `py -3 -B tests/test_windows_only.py`로 검증합니다. 임시 사용자 폴더에 실제 Windows 실행기와 화면을 설치하고 모델 저장, 임시 모델 선택, 대화 재개 명령과 재설치 미리보기를 확인합니다.

| 변경 영역 | 우선 확인할 테스트 |
| --- | --- |
| 설치 경로·병합·검증 실패 시 복원 | [test_install.py](../tests/test_install.py) |
| Windows 네이티브 사용자 지침 | [test_instructions.cjs](../tests/test_instructions.cjs) |
| 태그 확인·알림·업데이트·복귀 | [test_update.py](../tests/test_update.py), [test_update_ui.cjs](../tests/test_update_ui.cjs) |
| 하네스 설치 방식·환경 선택·개별 업데이트 | [test_harnesses.py](../tests/test_harnesses.py), [test_update_ui.cjs](../tests/test_update_ui.cjs) |
| 권한·실행기·중계 | [test_policy.cjs](../tests/test_policy.cjs) |
| 회신·인수·자동 기록 | [test_lifecycle.cjs](../tests/test_lifecycle.cjs), [test_history.cjs](../tests/test_history.cjs), [test_reports.cjs](../tests/test_reports.cjs), [test_autosave.cjs](../tests/test_autosave.cjs) |
| 모델별 TPS 집계와 필터 | [test_tps.cjs](../tests/test_tps.cjs) |
| 도구 모음·작업 이어가기 창 | [test_toolbar.cjs](../tests/test_toolbar.cjs), [test_takeover_ui.cjs](../tests/test_takeover_ui.cjs) |

플랫폼 모의 테스트와 실제 기기에서 확인한 결과는 구분해 기록하세요. 실제 적용과 태그 게시 순서는 [AGENTS.md](../AGENTS.md#배포)를 따릅니다.
