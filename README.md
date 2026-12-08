# Herdr Customs

Herdr에서 Claude Code, Codex, agy를 함께 쓰기 위한 개인 커스텀 설정입니다. macOS와 Windows + WSL을 지원합니다.

## 다른 장치에서 설치

Herdr 데스크톱 앱과 코어(`hc`), Python 3.11 이상, `node:sqlite`를 지원하는 Node.js, Claude Code와 Codex CLI를 설치하고 Herdr를 한 번 엽니다. agy 역할이나 agy Resume를 쓸 환경에는 agy CLI도 설치합니다.

```sh
git clone https://github.com/jinucho/herdr_customs.git
cd herdr_customs
git switch --detach v1.3.0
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
git switch --detach v1.3.0
```

다른 장치의 에이전트에게는 이렇게 요청하면 됩니다.

> https://github.com/jinucho/herdr_customs 의 v1.3.0를 이 장치의 Herdr에 설치하거나 업데이트해줘. 기존 체크아웃이 있으면 재사용하고, README에 따라 미리보기·적용·검증까지 해줘. 현재 역할별 모델과 추론 레벨은 유지해줘.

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

## 위임 결과 확인

Claude·Codex 자식이 최종 문서를 저장하면 메인에 위임 ID와 파일 경로가 전달됩니다. 짧은 완료·차단 보고도 같은 작업에 기록됩니다. 메인이 닫혔거나 승인을 기다리면 결과는 로컬에 보관됩니다. 메인에서 기존 위임 명령의 역할 대신 `results --continue <위임 ID> --cwd <프로젝트>`를 사용하면 보낸 보고와 미전달 보고를 함께 읽습니다. 같은 작업을 다시 맡길 때도 미전달 보고가 응답에 포함됩니다. agy는 기존 셸 보고 명령을 사용합니다.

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
