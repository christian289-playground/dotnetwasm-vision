# 머신비전 합성 데이터 생성기 · 작업 규칙

- 공개 저장소: christian289-playground/dotnetwasm-vision. GitHub CLI와 원격 git 작업 전에 환경 변수 GH_TOKEN/GITHUB_TOKEN을 해제하고 gh api user --jq .login으로 christian289 확인, 다르면 gh auth switch -u christian289. 한국어로 결과를 보고한다.
- 커밋은 관례형 접두사와 한글 요약으로 쓴다. 요청한 배포 범위에서 검증 후 master로 한 번만 푸시한다. 강제 푸시, 검사 우회, 브랜치 보호 완화 금지.

## 사용 기술과 역할

- .NET 11(net11.0) WebAssembly로 C# 계산을 실행한다. Blazor 없이 Microsoft.NET.Sdk.WebAssembly와 JSExport로 연결한다. Three.js가 화면과 입출력, Sculta WASM이 실제 형상 생성, NVIDIA SimReady GLB가 작업대·공구·배경을 담당한다. 검사 대상 부품과 결함, 작업 매트, 카메라 장치는 web/parts.js의 Sculta 코드다.
- 독립 앱이며 목록은 https://christian289-playground.github.io/dotnetwasm-toy/ 이다. 이 저장소만 빌드·배포한다.

## 구현 방식

- src/는 .NET 프로젝트, web/는 esbuild 브라우저 모듈, src/wwwroot/는 정적 화면·모형이다. npm ci --ignore-scripts → npm run build → npm test 후 필요시 npm start 로 /dotnetwasm-vision/를 확인한다. GitHub Actions는 검사된 artifacts/site/를 Jekyll 없이 Pages에 직접 게시한다. _framework 누락 금지.
- 자산과 WASM은 상대 경로, 대량 자료는 픽셀별 호출 대신 버퍼로 일괄 전달한다. SimReady 원저작자 NVIDIA, codepawl 변환 출처, CC BY 4.0 링크 및 변경 내역을 유지한다.
- src/Planner.cs: 시드(SplitMix64)로 배치·카메라·조명 계획. src/Sensor.cs: 센서 잡음·톤, 깊이 변환, 마스크에서 상자·면적·RLE 산출과 부적합 프레임 판정. web/station.js: 같은 카메라로 빛·부품 번호와 깊이·결함·윤곽을 .NET 메모리에 바로 읽는다. web/dataset.js: PNG·ZIP 작성과 완성된 ZIP 재검사.
- 난수 스트림이나 호출 순서를 바꾸면 같은 시드의 데이터셋이 달라진다. System.Random은 쓰지 않는다. 학습·검증 분할은 프레임 번호에만 의존한다.
- 라벨은 깊이 검사를 통과한 픽셀에서만 계산한다. 구멍 누락·파손이 12픽셀 미만으로 보이면 다시 배치하고, 12회 실패하면 제외한다. 직접 구도를 적용한 프레임은 기존 배치를 유지한 채 한 번만 판정한다.
- web/camera.js의 관찰용 카메라는 촬영용과 분리한다. ‘이 구도로 촬영’으로 복사한 위치와 방향만 미리보기·배치 및 manifest.json에 적용하며, 자동 촬영과 난수 소비 순서를 맞춘다.
- 페이지의 개발 노트(index.html #notes)는 렌더링 단계, 판정 기준, 라이브러리 버전을 설명한다. 해당 코드를 바꾸면 함께 고친다.

## 기술적 한계

- GitHub Pages는 정적 호스팅이다. 서버, 교차 출처 격리 헤더, 공유 메모리에 의존하지 않는다. .NET은 단일 스레드로 실행하고 별도 Worker는 메시지로 통신한다. 사용자 자료는 브라우저 안에서만 처리한다.
- WebGL 2 지원 브라우저가 필요하다. 변환된 모형과 단순화된 시뮬레이션은 실제 물체의 정밀 측정·판정을 대신하지 않는다.
- 픽셀까지 같은 재현성은 같은 기기·브라우저에서만 보장한다. 치수 오차는 정상품과의 비율 차이라 결함 부위 상자가 없다. 배치는 부품이 겹치지 않게 놓는 규칙이며 물리 시뮬레이션이 아니다.
