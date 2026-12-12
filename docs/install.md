# 설치와 업데이트

[처음으로](../README.md) · [버전 선택](#버전-선택) · [macOS](#macos) · [Windows와 WSL](#windows와-wsl) · [문제 해결](#문제-해결)

기존 설치를 업데이트하려면 저장소 폴더에서 [버전 선택](#버전-선택)부터 진행하세요. 현재 기기의 역할별 모델과 추론 레벨은 유지됩니다.

## 설치 전 확인

| 환경 | 필요한 프로그램 |
| --- | --- |
| macOS | Git, Python 3.11 이상, Node.js, Herdr 데스크톱과 코어(`hc`), Claude Code, Codex |
| Windows 네이티브 | Git, Python 3.11 이상과 `py`, Node.js, Herdr 데스크톱과 코어, Claude Code, Codex |
| WSL Ubuntu | Git, Python 3.11 이상, Node.js, `hc`, Claude Code, Codex의 Linux 실행 파일 |

- 설치할 기기에서 Herdr 데스크톱을 한 번 열어 기본 설정을 생성하세요. agy를 사용할 환경에는 agy CLI도 설치하세요.
- Node.js는 `node:sqlite`를 지원해야 합니다. 아래 명령이 오류 없이 끝나는지 확인하세요. Windows에서는 PowerShell과 Ubuntu에서 각각 확인합니다.

  ```sh
  node -e "new (require('node:sqlite').DatabaseSync)(':memory:').close()"
  ```

- Windows에서는 Herdr의 WSL 머신 이름이 `wsl`이어야 합니다. 설치기가 사용하는 기본 배포판 이름은 `Ubuntu`입니다. 두 이름은 서로 다른 설정입니다.
- 읽기 전용 역할과 수식 패널에 필요한 추가 도구는 [역할별 권한](usage.md#역할별-권한)과 [수식 보기](usage.md#수식-보기)에서 확인하세요.

## 버전 선택

처음 설치할 때만 원하는 상위 폴더에서 저장소를 복제합니다. Windows에서는 Windows 쪽 폴더에서 시작하세요.

```sh
git clone https://github.com/jinucho/herdr_customs.git
cd herdr_customs
```

처음 설치할 때와 업데이트할 때 모두 아래 명령으로 배포 버전을 선택합니다. 저장소에 직접 수정한 내용이 있다면 먼저 보존하세요. 다른 버전을 전달받았다면 해당 태그를 사용합니다.

```sh
git status --short
git fetch origin --tags
git switch --detach v1.7.1
```

<details>
<summary>다른 기기의 에이전트에게 업데이트를 맡길 때</summary>

아래 문장의 `<태그>`를 적용할 버전으로 바꿔 전달하세요.

> https://github.com/jinucho/herdr_customs 에서 `<태그>`를 이 기기에 적용해 줘. 기존 체크아웃이 있으면 재사용하고, 역할별 모델과 추론 설정을 유지하면서 설치 안내에 따라 미리보기·적용·검증까지 진행해 줘.

</details>

아래에서 기기에 맞는 절차 하나를 선택하세요. 각 명령이 성공하면 다음 줄로 넘어갑니다. 첫 미리보기에서 대상 파일을 확인하고 적용한 뒤, 마지막 미리보기에서 **변경 예정 0개**를 확인하세요.

### macOS

```sh
python3 install.py --dry-run
python3 install.py
python3 install.py --dry-run
```

설치기는 사용한 Python의 절대 경로를 실행기에 기록합니다. 업데이트할 때 이전과 같은 Python을 쓰면 불필요한 경로 변경을 줄일 수 있습니다. 예를 들어 uv의 Python 3.13으로 설치했다면 위 세 줄의 `python3`을 `uv run --python 3.13 python`으로 바꿉니다.

### Windows와 WSL

Windows PowerShell에서 실행하세요. 설치기가 WSL 백엔드를 먼저 처리한 다음 Windows 데스크톱과 네이티브 실행기를 처리합니다. 두 환경의 미리보기 결과를 각각 확인하세요.

```powershell
py -3 install.py --dry-run
py -3 install.py
py -3 install.py --dry-run
```

배포판 이름은 `wsl.exe --list --quiet`로 확인합니다. 이름이 `Ubuntu-24.04`라면 위 세 명령 끝에 모두 `--wsl-distro Ubuntu-24.04`를 붙이세요.

## 설치 확인

1. Herdr에서 `role-workspace` 레이아웃을 선택합니다. 상단에 **메인**과 역할 메뉴가 보이는지 확인하세요.
2. 프로젝트 폴더에서 **메인**을 열고, 선택한 폴더와 모델이 맞는지 확인합니다. Windows에서는 네이티브 공간과 WSL 공간을 구분하세요.
3. [사용 안내](usage.md)에서 새 세션, 위임, 메인 작업 이어가기 중 필요한 동작을 선택합니다. 이미 열린 세션은 시작 당시 실행기와 권한을 유지합니다.

## 업데이트가 보존하는 내용

- 기존 역할 템플릿의 실행 명령에 저장된 모델과 추론 레벨을 유지합니다. 처음 관리하는 로컬 프롬프트와 레이아웃은 기존 내용을 우선합니다. 이후에는 이전 배포본을 기준으로 로컬 수정과 새 배포본을 병합합니다.
- 변경 전 파일과 대상 목록(`manifest.json`)은 각 환경의 `~/.local/state/herdr-role-backups/` 아래에 보관합니다. 설치 검증이 실패하면 해당 단계에서 변경한 파일을 되돌립니다.
- 로그인, 대화 기록, 위임 DB, 사용량 기록은 원래 기기에 남습니다. 다른 기기에는 각 CLI의 로그인과 환경 설정이 필요합니다.

## 문제 해결

| 증상 | 확인할 내용 |
| --- | --- |
| Herdr 기본 파일을 찾지 못함 | 앱을 한 번 열고 [설치 위치](development.md#설치-후-경로)와 `HERDR_APP_HOME`을 확인합니다. |
| WSL에서 CLI를 찾지 못함 | Ubuntu 안에 명령이 설치되어 있는지 확인합니다. 백엔드 설치기는 `/mnt/c/` 아래 Windows 실행 파일을 건너뜁니다. |
| Windows 적용 단계만 실패 | WSL과 Windows는 별도로 검증합니다. Windows 쪽 원인을 해결한 뒤 같은 PowerShell 명령을 다시 실행합니다. |
| 프롬프트 또는 레이아웃 병합 충돌 | 설치기가 표시한 파일을 [소스](development.md#수정할-파일-찾기)와 비교합니다. 겹친 부분을 로컬 파일에 병합한 뒤 다시 미리보기합니다. |
| 새 Codex 위임에서 파일 링크 권한 오류 | 아래의 Windows 전용 절차를 확인합니다. |

### Windows의 Codex 위임 링크

일반 사용자 권한으로 파일 심볼릭 링크를 만들 수 없는 경우 Windows 개발자 모드를 사용하거나, **같은 Windows 계정의 관리자 PowerShell**에서 저장소 루트의 [링크 생성 스크립트](../windows/link-codex-profile.ps1)를 한 번 실행합니다.

```powershell
.\windows\link-codex-profile.ps1
```

이 스크립트는 해당 계정의 Codex 설정과 로그인 파일을 가리키는 링크를 `herdr-delegated` 폴더에 만듭니다. 기존 링크는 재사용하며 이후 위임은 일반 사용자 권한으로 실행합니다.
