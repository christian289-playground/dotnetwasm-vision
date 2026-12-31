# 머신비전 합성 데이터 생성기 · 작업 규칙

- 공개 저장소: christian289-playground/dotnetwasm-vision. GitHub CLI와 원격 git 작업 전에 환경 변수 GH_TOKEN/GITHUB_TOKEN을 해제하고 gh api user --jq .login으로 christian289 확인, 다르면 gh auth switch -u christian289. 한국어로 결과를 보고한다.
- 커밋은 관례형 접두사와 한글 요약으로 쓴다. 요청한 배포 범위에서 검증 후 master로 한 번만 푸시한다. 강제 푸시, 검사 우회, 브랜치 보호 완화 금지.

## 사용 기술과 역할

- .NET 11(net11.0) WebAssembly로 C# 계산을 실행한다. Blazor 없이 Microsoft.NET.Sdk.WebAssembly와 JSExport로 연결한다. Three.js(기본)와 Silk.NET(선택)이 관찰 화면·렌즈 미리보기·학습 자료 촬영에 쓰인다. Sculta WASM이 실제 형상 생성, NVIDIA SimReady GLB가 작업대·공구·배경을 담당한다. 검사 대상 부품과 결함, 작업 매트, 카메라 장치는 web/parts.js의 Sculta 코드다.
- GLB 읽기·카메라 조작·지점 조준과 완성된 GLSL은 Three.js가 담당한다. Silk.NET 선택 시에만 ./silk/_framework에서 별도의 .NET 런타임을 받는다. silk/bridge.js가 장면을 전달하고 Frame.cs·Resources.cs·Space.cs가 컬링·정렬·버퍼·텍스처·그림자 맵·유니폼과 그리기 호출을 맡는다. silk/switch.js는 전환과 실패 시 안내·Three.js 복귀를 처리한다.
- 독립 앱이며 목록은 https://christian289-playground.github.io/dotnetwasm-toy/ 이다. 이 저장소만 빌드·배포한다.

## 구현 방식

- src/는 앱, silk/는 별도 렌더러 프로젝트, web/는 esbuild 브라우저 모듈, src/wwwroot/는 정적 화면·모형이다. 네이티브 빌드에 dotnet workload install wasm-tools --skip-manifest-update가 필요하다. npm ci --ignore-scripts → npm run build → npm test 후 필요시 npm start 로 /dotnetwasm-vision/를 확인한다. GitHub Actions는 검사된 artifacts/site/를 Jekyll 없이 Pages에 직접 게시한다. _framework와 silk/_framework를 모두 포함하고 licenses.txt에 Silk.NET 라이선스를 넣는다.
- silk/와 scripts/renderers.mjs는 8개 앱의 공통 파일이다. 앱별로 수정하지 않는다. web/station.js는 WebGLRenderer를 만든 직후 createSwitch(renderer)를 호출한다. 관찰 화면과 렌즈 조정 중 미리보기는 output.render와 output.canvas를 쓰고, web/scene/passes.js는 빛·부품 번호와 깊이·결함·윤곽을 모두 output.capture로 읽는다.
- bridge.js의 VIEW·ITEM·LIGHT·MATERIAL 필드와 Frame.cs 구조체 레이아웃은 일치해야 한다. 좌표는 GPU에 전달할 때 한 번만 반올림한다. 새 GL 함수 포인터 형식은 Signatures.cs 선언이 필요하다. npm test는 초기 .viewport의 두 렌더러 픽셀을 비교하고 Three.js로 복귀한 뒤 촬영·ZIP을 검사한다.
- 자산과 WASM은 상대 경로, 대량 자료는 픽셀별 호출 대신 버퍼로 일괄 전달한다. SimReady 원저작자 NVIDIA, codepawl 변환 출처, CC BY 4.0 링크 및 변경 내역을 유지한다.
- src/Vision.cs와 Contracts.cs가 JSExport와 자료 형식을 담당한다. Planner.cs는 시드 기반 계획, Sensor.cs는 잡음·톤, Annotations.cs는 깊이·마스크·정답·프레임 판정을 맡는다. FrameBuffer.cs에서만 평면 주소를 계산해 web/scene/passes.js에 전달한다. .NET 메모리가 커질 수 있으므로 JS에서 힙 뷰를 호출 사이에 보관하지 않는다.
- web/app.js는 세션 수명과 작업 순서를 조정한다. UI는 web/ui/, 작업대·촬영 장치·렌더 패스는 web/scene/, 한 장과 배치 촬영은 capture.js와 batch.js, 파일 작성과 검증은 dataset.js와 web/data/로 분리한다.
- 난수 스트림이나 호출 순서를 바꾸면 같은 시드의 데이터셋이 달라진다. System.Random은 쓰지 않는다. 학습·검증 분할은 프레임 번호에만 의존한다.
- 라벨은 깊이 검사를 통과한 픽셀에서만 계산한다. 구멍 누락·파손이 12픽셀 미만으로 보이면 다시 배치하고, 12회 실패하면 제외한다. 직접 구도를 적용한 프레임은 기존 배치를 유지한 채 한 번만 판정한다.
- web/camera.js의 관찰자와 web/lens.js의 촬영 카메라를 구분한다. web/pose.js는 위치와 방향을 따로 바꾼다. 촬영 카메라 조작이나 ‘이 구도로 촬영’으로 정한 자세는 미리보기·배치·manifest.json에 동일하게 적용한다. 이전 조준 지점을 추적하지 않으며 연속 조준 모드는 버튼이나 Esc로만 해제한다.
- 페이지의 개발 노트(index.html #notes)는 렌더링 단계, 판정 기준, 라이브러리 버전을 설명한다. 해당 코드를 바꾸면 함께 고친다.

## 기술적 한계

- GitHub Pages는 정적 호스팅이다. 서버, 교차 출처 격리 헤더, 공유 메모리에 의존하지 않는다. .NET은 단일 스레드로 실행하고 별도 Worker는 메시지로 통신한다. 사용자 자료는 브라우저 안에서만 처리한다.
- WebGL 2 지원 브라우저가 필요하다. 변환된 모형과 단순화된 시뮬레이션은 실제 물체의 정밀 측정·판정을 대신하지 않는다.
- Silk.NET은 점·스키닝·모프·와이어프레임·배경 텍스처·점광원 그림자를 지원하지 않는다. Three.js의 renderer.properties와 shadow 내부 구조를 이용하므로 버전 변경 시 렌더러 비교와 실제 촬영을 확인한다.
- 픽셀 재현성은 같은 기기·브라우저·렌더러에서 비교한다. 치수 오차는 정상품과의 비율 차이라 결함 부위 상자가 없다. 배치는 부품이 겹치지 않게 놓는 규칙이며 물리 시뮬레이션이 아니다.
