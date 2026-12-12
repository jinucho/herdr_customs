# Herdr Customs

Herdr에서 Claude Code, Codex, agy를 함께 쓰기 위한 개인 커스텀 설정입니다. macOS와 Windows + WSL을 지원합니다.

## 다른 장치에서 설치

Herdr 데스크톱 앱과 코어(`hc`), Python 3.11 이상, `node:sqlite`를 지원하는 Node.js, Claude Code와 Codex CLI를 설치하고 Herdr를 한 번 엽니다. agy 역할이나 agy Resume를 쓸 환경에는 agy CLI도 설치합니다.

```sh
git clone https://github.com/jinucho/herdr_customs.git
cd herdr_customs
git switch --detach v1.4.0
```

| 장치 | 미리보기 | 적용 |
| --- | --- | --- |
| macOS 터미널 | `python3 install.py --dry-run` | `python3 install.py` |
| Windows PowerShell | `py -3 install.py --dry-run` | `py -3 install.py` |

Windows에서는 기본 WSL 배포판으로 Ubuntu를 사용합니다. 다른 이름이면 두 명령에 `--wsl-distro 배포판이름`을 추가하세요. Herdr에 WSL 머신이 `wsl`이라는 이름으로 연결되어 있어야 합니다. WSL 안에는 Python, Node.js, hc, Claude Code와 Codex가 필요합니다. Windows 역할 실행을 위해 Windows 쪽에도 Node.js, hc, Claude Code와 Codex 실행 파일이 필요합니다. 설치 후 Herdr에서 `role-workspace` 레이아웃을 선택합니다.

## 업데이트

새 버전 태그를 받은 장치에서는 같은 저장소에서 아래 명령을 실행한 뒤 위의 **미리보기 → 적용**을 반복합니다. 아래의 태그 이름은 적용할 버전으로 바꿉니다.

```sh
git fetch origin --tags
git switch --detach v1.4.0
```

다른 장치의 에이전트에게는 이렇게 요청하면 됩니다.

> https://github.com/jinucho/herdr_customs 의 v1.4.0를 이 장치의 Herdr에 설치하거나 업데이트해줘. 기존 체크아웃이 있으면 재사용하고, README에 따라 미리보기·적용·검증까지 해줘. 현재 역할별 모델과 추론 레벨은 유지해줘.

이 저장소에서 패치하고 현재 PC에 적용한 뒤 새 태그를 게시하는 절차는 [AGENTS.md](AGENTS.md)를 따릅니다.

## 포함된 기능

- 메인·구현·플래닝·아키텍처·리뷰 역할과 현재 터미널 경로에서 열리는 실행 버튼
- 역할별 모델·추론 레벨 기본값, 최신 모델 조회, 메인 세션 한 번만 적용할 모델 선택
- Claude Code·Codex·agy 메인 대화 이어가기와 위임 작업의 기존 세션 재사용·재개
- 위임 문서 파일 전달과 Codex 위임 대화의 전용 저장소
- CLI 사용 한도와 최근 7일 TPS 보고서, Claude 내부 서브에이전트 집계
- Windows 앱에서 Claude 잔여량은 선택한 공간의 Windows 또는 WSL 계정 기준으로 표시
- Windows에서 WSL 홈으로 새 공간 또는 탭 열기
- macOS: 수식이 섞인 Markdown을 터미널 옆 패널에 렌더링하는 `herdr-math 파일.md` (`$…$`, `$$…$$`; TeX Live의 `latex`·`dvisvgm` 필요, 없으면 원문 표시)

이관 대상은 설정과 코드입니다. 다른 장치의 로그인, 기존 대화와 위임 작업, TPS DB는 해당 장치에 보관됩니다. Windows에서 새 Codex 위임을 처음 열 때 파일 링크 권한 오류가 발생하면 Windows 개발자 모드 또는 아래의 일회성 관리자 설정이 필요합니다. 기존 설정이 있는 PC는 만들어진 링크를 재사용합니다.

## 역할별 실행 권한

Herdr 실행기는 **세션을 열 때** 역할, 선택한 CLI, 현재 프로젝트의 실제 경로를 확인합니다. 역할 버튼, 새 위임, 저장된 대화 재개 모두 같은 정책을 거칩니다. 모델과 추론 레벨은 기존 템플릿에서 가져옵니다.

| 역할 | Codex | Claude Code | agy |
| --- | --- | --- | --- |
| 메인·구현 | 프로젝트 쓰기와 자동 승인 심사(`--approve-for-me`) | `auto`로 프로젝트 편집·테스트 | `auto`와 네이티브 샌드박스로 프로젝트 편집·테스트 |
| 플래닝 | 원본 읽기와 검증용 폴더 쓰기 | 원본 읽기 전용 샌드박스에서 계획 작성·회신 | `plan`과 원본 쓰기 금지 |
| 아키텍처·리뷰 | 원본 읽기와 검증용 폴더 쓰기 | 원본 읽기 전용 샌드박스에서 조사·검산·회신 | `accept-edits`와 원본 쓰기 금지. 검증용 파일 편집과 샌드박스 안의 명령 실행을 허용 |

세 도구 모두 원래 프로젝트에서 시작해 기존 지침과 대화 기록을 찾습니다. `HERDR_SOURCE_DIR`은 프로젝트 원본, `HERDR_SCRATCH_DIR`은 검산·테스트에 쓸 작업 폴더입니다. 각 위임은 자기 작업 폴더를 재개할 때 다시 사용합니다. uv·pip·npm 캐시는 프로젝트와 역할별로 나눕니다. 예를 들어 리뷰어는 원본을 읽고 필요한 입력만 작업 폴더에 복사한 뒤 여기서 오프라인 Python 검산을 실행할 수 있습니다.

Claude의 `plan` 모드는 완료 보고 도구도 승인 대상으로 취급합니다. Herdr는 Claude 플래너에 `auto`를 적용하고 전체 프로세스를 `codex sandbox` 안에 두어 원본 쓰기를 차단합니다. 검증 역할은 인계 문서, 회신 DB, 대화 저장에 필요한 상태 경로에 쓸 수 있습니다. 검증용 폴더를 Claude 프로젝트로 추가하면 위임마다 폴더 신뢰 확인이 생기므로, 필요한 파일 경로에만 접근 권한을 부여합니다.

agy는 OS의 자체 터미널 샌드박스를 사용합니다. 샌드박스 내부에서도 기존 `herdr-delegate` 명령을 쓸 수 있도록 세션별 요청 폴더를 둡니다. 호스트는 메인에서 현재 프로젝트의 위임·조회 요청을, 자식에서는 해당 위임의 회신을 처리합니다. 회신 대상은 Herdr 터미널과 위임 기록으로 확인합니다. agy 계정이 `auto`를 지원하지 않으면 CLI가 기본 모드로 시작하며 샌드박스 안의 명령 자동 실행 설정은 함께 적용됩니다.

macOS와 WSL Ubuntu는 POSIX 실행기, Windows는 네이티브 실행기를 사용합니다. Codex·Claude의 검증 역할에는 명명된 권한 프로필을 지원하는 Codex가 필요합니다. Windows의 agy 검증 역할은 Windows 11 24H2 이상과 터미널 샌드박스가 필요합니다. WSL Ubuntu에서도 agy가 사용할 수 있는 Linux 사용자 네임스페이스가 필요합니다. 새 프로젝트의 최초 신뢰 확인, 조직 정책, 샌드박스 외부 명령은 CLI에서 승인을 요구할 수 있습니다. [agy 터미널 샌드박스](https://antigravity.google/docs/sandbox/?tab=cli)

이미 열린 터미널은 시작 당시 권한으로 실행됩니다. 업데이트된 정책은 역할을 새로 열거나 기존 대화를 닫은 뒤 다시 이어갈 때 적용됩니다.

Codex 메인과 agy는 Herdr 코어 연결을 호스트에서 처리합니다. 실행기는 세션 전용 요청 폴더를 열고, 메인에는 현재 프로젝트 범위의 위임과 인계 명령만, agy 자식에는 해당 작업의 보고만 전달합니다. Codex 자식은 전용 보고 도구를 사용합니다.

## 다른 공급사에서 메인 작업 이어가기

1. 기존 메인에서 중요한 합의와 다음 단계가 정리됐는지 확인합니다. 필요하면 “현재 작업을 인계용으로 저장해 줘”라고 요청합니다. 메인 지침은 여러 단계 작업의 주요 변경과 전환 전에 전체 요약을 갱신하도록 합니다. 위임 요청과 보고는 실행기가 자동 기록합니다.
2. 같은 프로젝트 폴더의 터미널을 선택하고 **Resume ▾ → 작업 문맥 · 인수…** 를 엽니다. 시각, 기존 메인, 요약, 위임 수와 미확인 보고 수를 보고 원하는 작업을 찾습니다.
3. 해당 작업의 **Claude Code**, **Codex** 또는 **agy**를 누릅니다. 선택한 CLI의 기본 모델로 새 메인이 열립니다. 새 메인은 인계 자료와 다음 단계를 확인한 후 기다립니다. 역할별 기본 모델과 추론 설정은 그대로 유지됩니다.

이전 메인은 자동 종료되지 않습니다. 중복 작업을 피하도록 이전 메인에서 직접 실행 중인 작업은 먼저 정리하세요. 인수 시 해당 묶음의 자식 회신 대상만 바뀌며 원래 자식에 요청을 다시 보내지 않습니다. 이미 도착한 보고는 새 메인에서 조회합니다. 인수한 티켓은 교체되어 오래된 선택 창에서 재사용할 수 없습니다. 같은 메인에서 같은 명령을 재시도해도 중복 인수되지 않습니다.

자체 대화 전체나 공급사별 메모리는 복사하지 않습니다. 기존 **Resume ▾ → 공급사 이름**은 해당 CLI의 원래 대화를 엽니다. 요약에 저장하지 않은 대화의 결정 사항은 다른 공급사에 자동 전달되지 않습니다. 업데이트 전 위임은 남아 있는 메인 터미널 정보로 묶으며, 당시 저장되지 않은 요청 원문과 확인 상태는 복원할 수 없습니다. 기존 보고는 처음에 미확인으로 표시됩니다.

macOS와 WSL Ubuntu에서는 각각 `~/.local/share/herdr/delegations/work.sqlite3`, Windows 네이티브에서는 `%LOCALAPPDATA%\Herdr\delegations\work.sqlite3`에 저장합니다. 실행 환경, Herdr 세션과 프로젝트 실제 경로별로 분리합니다. Windows 공간과 WSL 공간, 장치 간에는 동기화하지 않습니다. 요약과 요청에 인증 정보나 비밀을 넣지 마세요.

### 명령으로 확인하기

Herdr 메인에서 아래 인자를 위임 명령 뒤에 붙입니다. macOS·WSL은 `"$HOME/.local/bin/herdr-delegate"`, Windows PowerShell은 `& node "$HOME\.config\herdr-app\windows-role.cjs" delegate`가 기본입니다. Windows에서 `HERDR_APP_HOME`을 지정했으면 해당 경로를 사용합니다.

| 인자 | 동작 |
| --- | --- |
| `checkpoint --task "목표, 합의와 제외 범위, 진행, 파일, 검증, 다음 단계"` | 전체 요약을 최대 5천 자로 저장합니다. `--task-file`도 지원합니다. |
| `contexts` | 현재 폴더에서 인수할 수 있는 작업 목록과 티켓을 확인합니다. |
| `context` 또는 `context --from <티켓>` | 현재 또는 선택한 작업의 요약과 최근 미확인 보고 번호 최대 30개를 조회합니다. |
| `takeover --from <티켓>` | 같은 폴더의 새 메인에서 선택한 작업의 회신을 인수합니다. |
| `results --continue <위임 ID>` | 회차별 원 요청과 전체 보고를 확인합니다. |
| `ack --report <보고 번호> --state read` | 해당 보고를 확인했다고 기록합니다. 실제 반영 후에는 `--state applied`로 표시합니다. |

## 위임 결과 확인

Claude·Codex 자식이 최종 문서를 저장하면 메인에 위임 ID와 파일 경로가 전달됩니다. 짧은 완료·차단 보고도 같은 작업에 기록됩니다. 메인이 닫혔거나 승인을 기다리면 결과는 로컬에 보관됩니다. 메인에서 기존 위임 명령의 역할 대신 `results --continue <위임 ID> --cwd <프로젝트>`를 사용하면 보낸 보고와 미전달 보고를 함께 읽습니다. 같은 작업을 다시 맡길 때도 미전달 보고가 응답에 포함됩니다. 전송 성공과 메인의 확인·반영 여부는 별도로 기록합니다.

요청마다 고유한 `request_id`와 회차(`dispatch`)가 부여됩니다. Claude Code와 Codex는 `save_document` 또는 `report_status`에 요청 ID를 포함합니다. agy는 `report --request <request_id> "내용"`을 사용합니다. 같은 자식에게 후속 요청을 보낸 경우 ID 없는 회신은 거부하고, 늦은 회신은 해당 회차에 연결합니다. 이전 버전에서 이미 열려 있던 자식은 현재 보고를 마친 뒤 닫고 같은 위임 ID로 재개하세요.

## 소스와 로컬 설정

| 경로 | 내용 |
| --- | --- |
| `prompts/` | 역할별 지침. 일반적인 프롬프트 패치는 여기를 수정합니다. |
| `defaults/roles.json` | 새로 설치하는 역할의 모델과 CLI 기본 명령 |
| `src/bin/` | 공유 역할 실행기, 위임·재개, 문서 저장, 한도·TPS 수집 |
| `src/mods/`, `src/layouts/` | Mac UI, 수식 패널(`math-view`)과 공용 TPS 화면 |
| `windows/` | Windows UI, WSL 연결 및 네이티브 CLI 실행 |

기존 설치에서는 역할 템플릿의 명령 헤더를 보존하므로 모델과 추론 레벨 설정이 유지됩니다. 처음 관리 대상으로 등록할 때 기존 프롬프트를 유지하고, 이후 업데이트는 이전 배포본을 기준으로 로컬 편집과 새 프롬프트를 병합합니다. 같은 부분을 양쪽에서 바꾼 경우 설치기가 해당 역할을 알려줍니다.

변경 파일은 각 환경의 `~/.local/state/herdr-role-backups/`에 백업합니다. WSL 백엔드와 Windows 데스크톱은 별도로 검증하므로 Windows 단계만 실패하면 원인을 해결한 뒤 같은 설치 명령을 다시 실행할 수 있습니다.

### Windows의 위임용 파일 링크

일반 사용자 권한으로 파일 심볼릭 링크 생성이 제한된 장치에서는 **같은 Windows 계정의 관리자 PowerShell**에서 다음 명령을 한 번 실행합니다.

```powershell
.\windows\link-codex-profile.ps1
```

이 스크립트는 해당 계정의 Codex 설정·로그인 파일을 가리키는 링크를 만듭니다. 이후 위임 세션은 일반 권한에서 실행합니다.

Herdr 원본에서 파생된 파일의 출처와 배포 고지는 [THIRD_PARTY.md](THIRD_PARTY.md)에 있습니다.
