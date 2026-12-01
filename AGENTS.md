# Herdr 커스텀 작업 지침

## 작업 위치

Herdr를 수정할 때는 [jinucho/herdr_customs](https://github.com/jinucho/herdr_customs)의 전용 체크아웃에서 작업한다. 현재 Windows PC의 기본 작업 폴더는 `~/Documents/Codex/herdr_customs`다. 날짜별 채팅 폴더, 배포 ZIP, 설치된 앱의 파일은 개발 원본으로 쓰지 않는다.

## 현재 PC에서 패치하고 배포하기

1. 작업 전에 `git status`와 `git fetch origin --tags`로 로컬 변경, 원격 `main`, 기존 태그를 확인한다. 사용자 작업을 보존하면서 최신 배포 내용을 기준으로 패치한다. 소스와 플랫폼별 파일 위치는 [README](README.md)를 따른다.
2. 변경에 맞는 검사를 실행한다. 설치기 회귀 테스트는 WSL 또는 macOS에서 저장소 루트의 `python3 -B tests/test_install.py`로 실행한다. 공개할 파일을 확인하고 배포할 변경을 커밋한다. 개인 인증 정보, 대화 기록, 사용량 데이터, 장치별 백업은 커밋하지 않는다.
3. 그 커밋의 루트에서 Windows PowerShell로 `py -3 install.py --dry-run`을 실행해 대상 파일을 확인한 뒤 `py -3 install.py`로 현재 PC에 적용한다. 이 명령은 Ubuntu WSL 백엔드와 Windows 데스크톱을 함께 설치하고 검사한다. 기존 역할별 모델·추론 설정과 진행 중인 세션을 보존한다.
4. 바꾼 기능은 실제 사용 경로로 확인하고, 미리보기를 다시 실행해 남은 변경이 없는지 확인한다. 적용이나 검증이 실패하면 원인을 해결하고 다시 검사한 뒤 배포한다.
5. 검증한 커밋에 새 버전 태그를 붙인다. `vMAJOR.MINOR.PATCH` 형식으로 호환성 변경은 major, 호환되는 기능 추가는 minor, 버그 수정이나 문서 변경은 patch를 올린다. 기존 태그는 옮기지 않는다. `main`에서 `git tag vX.Y.Z`, `git push --atomic origin main refs/tags/vX.Y.Z`를 실행한다. `git ls-remote origin refs/heads/main refs/tags/vX.Y.Z`로 두 참조가 검증한 커밋을 가리키는지 확인한다.
6. 완료 보고에 현재 PC에서 검증한 범위와 새 태그 링크를 적는다. Mac에서 그대로 실행할 업데이트 명령에는 실제 태그 이름을 넣는다.

## Mac에서 업데이트하기

Mac은 전달받은 태그로 업데이트한다. 처음 설치할 때는 [README의 설치 전제 조건](README.md#다른-장치에서-설치)을 먼저 확인한다. 기존 체크아웃에서는 아래의 `vX.Y.Z`를 전달받은 태그로 바꾸고, 각 명령이 성공하면 다음 명령을 실행한다.

```sh
git fetch origin --tags
git switch --detach vX.Y.Z
python3 install.py --dry-run
python3 install.py
```
