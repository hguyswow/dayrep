(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.DayrepGuideUI = factory();
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  var CONTACT_TEXT = "문의 : hguyswow@gmail.com";

  var GUIDE_HEADER = {
    title: "안전서류 도우미 사용 가이드",
    intro: [
      "건설현장 안전관리자가 매일 쓰는 서류 5종을 입력하고, A4로 인쇄하고, PDF로 보관하는 프로그램입니다.",
      "① 안전교육일지 · ② T.B.M 사진대지 · ③ 안전 순회 점검표 · ④ 무인 타워크레인 점검일지 · ⑤ T.B.M 일지(위험성평가)",
      "왼쪽 상단 모드 전환에서 **주기별 서류 → 산업안전보건관리비**를 열면 월별 안전관리비 사용내역서(표지·갑지·을지·사진대지·증빙)도 함께 작성할 수 있습니다."
    ]
  };

  var GUIDE_SECTIONS = [
    {
      id: "sec-1",
      title: "1. 시작하기",
      subsections: [
        {
          title: "화면 구성",
          blocks: [
            {
              type: "ul",
              items: [
                "**왼쪽 메뉴**: 상단 모드 전환(일일서류 / 주기별 서류), 서류 ①~④, 보관함, 설정, **외부앱 바로가기**(상위 탭·사용자 탭). ② 메뉴는 T.B.M 일지(⑤)와 사진대지를 함께 묶은 메뉴로, 가운데 화면 맨 위의 \"T.B.M 일지 / 사진대지\" 스위치로 바꿉니다. 맨 위 \"오늘 날짜로 이동\" 버튼, 맨 아래 현재 데이터 폴더 경로와 문의처.",
                "**상단 바**: 날짜 이동(◀ ▶, 달력, 오늘), 확대/축소, \"오늘 서류 PDF 만들기\", \"N종 일괄 인쇄\".",
                "**가운데**: A4 서류 화면. 칸을 눌러 바로 입력합니다. 인쇄하면 화면 모양 그대로 나옵니다.",
                "**오른쪽 아래 도우미**: 둥근 **AI 도우미** 버튼으로 대화창을 열어 질문하거나 서류 수정·화면 이동·산업안전관리비 등록·내보내기를 말로 요청할 수 있습니다."
              ]
            }
          ]
        },
        {
          title: "처음 한 번 해 둘 일 (설정)",
          blocks: [
            {
              type: "ol",
              items: [
                "**공사현황**: 현장명, 업체/공종명, 공사 개요 등을 입력합니다. 모든 서류와 AI 생성에 쓰입니다.",
                "**결재란 도장 이미지 등록**: 도장 이미지(PNG/JPG/WEBP)를 칸별로 등록해 두면 서류마다 켜고 끌 수 있습니다.",
                "**근로자 명단 등록**: 직종과 성명을 등록해 두면 ⑤ T.B.M 일지의 서명표를 \"명단 불러오기\"로 채웁니다.",
                "**출력 서류 선택**: 현장에 타워크레인이 없으면 ④를 체크 해제하세요. 일괄 인쇄·PDF·백업에서 빠집니다.",
                "**설정 저장**을 반드시 누릅니다. 저장하지 않으면 바뀐 설정이 적용되지 않습니다."
              ]
            }
          ]
        },
        {
          title: "저장과 이월",
          blocks: [
            {
              type: "ul",
              items: [
                "입력하면 **약 1초 뒤 자동 저장**됩니다. 별도의 저장 버튼은 없습니다.",
                "처음 여는 날짜는 **전날 내용이 이월**되어 시작합니다(현장 정보, 인원, 교육 대상 등). 매일 처음부터 다시 쓸 필요가 없습니다.",
                "데이터는 \"데이터 폴더\"에 날짜별로 저장됩니다(`연/월/날짜/data.json`, 사진 포함). 이 폴더만 복사해 두면 백업이 됩니다."
              ]
            }
          ]
        }
      ]
    },
    {
      id: "sec-2",
      title: "2. 서류별 사용법",
      subsections: [
        {
          title: "① 안전교육일지",
          blocks: [
            {
              type: "ul",
              items: [
                "교육 인원은 **자동 합산**됩니다(설정의 구분 목록 기준). 직접 고치면 \"수동\"이 되고, \"자동\" 버튼으로 되돌릴 수 있습니다.",
                "교육내용은 6줄입니다. **교육내용 머리글의 AI 버튼**으로 생성·개선·추가를 할 수 있습니다(4장 참고).",
                "AI가 만든 교육내용은 번호 대신 가로 바(-)로 표시됩니다. 줄을 지우거나 추가해도 번호가 어긋나지 않습니다. \"교육내용 줄 정리(-)\" 버튼으로 줄 머리를 바(-)로 맞춥니다.",
                "투입공종은 글자 수에 맞춰 크기가 자동 조절되고, \"투입공종 정렬: 좌측/가운데\"로 정렬을 바꿉니다. 줄이 길면 인쇄 때 둘째 줄부터 들여써집니다.",
                "아래 **\"작업사항 입력\"** 창의 **\"작업현황 서버에서 불러오기\"** 버튼으로 사내 작업현황 서버(설정의 서버 주소, 기본 `http://localhost:3000`)의 그날 작업·투입인원을 미리보기로 불러와 \"덮어쓰기\" 또는 \"뒤에 추가\"로 넣을 수 있습니다(서버에는 아무것도 쓰지 않고 읽기만 합니다).",
                "설정의 **\"연결되어 있으면 작업일보 자동 불러오기\"**를 켜 두면(기본은 꺼짐), 오늘 날짜를 열 때 작업일보 칸이 비어 있으면 서버의 오늘 작업이 자동으로 채워집니다. 이미 입력한 내용은 덮어쓰지 않고, 과거 날짜에는 적용되지 않습니다. 서버에 연결되지 않으면 조용히 건너뜁니다.",
                "아래 **\"작업사항 입력\"** 버튼으로 그날 작업일보 내용(작업사항)을 적어 두면, AI가 교육내용·위험성평가를 만들 때 참고합니다."
              ]
            }
          ]
        },
        {
          title: "② T.B.M 사진대지",
          blocks: [
            {
              type: "ul",
              items: [
                "사진 6칸. **여러 장 선택, 클릭해서 교체, Ctrl+V 붙여넣기, 끌어다 놓기**, 칸끼리 위치 교환, 삭제가 됩니다.",
                "사진은 20MB 이하의 jpg/png/webp 입니다."
              ]
            }
          ]
        },
        {
          title: "③ 안전 순회 점검표",
          blocks: [
            {
              type: "ul",
              items: [
                "날짜 옆 날씨 칸의 **\"불러오기\"** 버튼으로 그날 날씨(맑음/흐림/비/눈)와 기온·풍속을 인터넷에서 받아 옵니다. 위치는 설정의 **날씨 기준 위치**(기본 인천시 서해구 검암동)이며, 지역명 검색으로 바꿀 수 있습니다. 불러온 기온·최대풍속·강수는 날씨 옆에 저장되며, **\"상세 인쇄\"**를 체크하면 인쇄물에도 나옵니다(기본은 인쇄 안 함). 직접 고를 수도 있고, 인터넷이 안 되면 수동으로 선택하세요.",
                "**금주의 중점사항**은 주 단위(월요일 시작)입니다. 같은 주에는 전날 내용이 이어지고, 새 주가 되면 비워지며 전주 내용이 회색 샘플로 보입니다. **\"전주 내용 사용\"** 버튼으로 가져옵니다.",
                "점검결과(양호/미흡/해당없음)는 칸을 누르면 ○가 표시되고, **한 번 더 누르면 해제**됩니다.",
                "\"18개 항목 모두 양호\", \"점검결과 전체 해제\" 버튼이 있습니다. 감리단이 수기로 표시하는 현장은 전체 해제 후 인쇄하세요.",
                "새 날짜의 점검결과 기본값(양호/비움)은 **설정 → 순회 점검표 점검결과 기본값**에서 정합니다."
              ]
            }
          ]
        },
        {
          title: "④ 무인 타워크레인 점검일지",
          blocks: [
            {
              type: "ul",
              items: [
                "20개 항목 양호/불량과 비고를 입력합니다. \"20항목 모두 양호\" 버튼이 있습니다."
              ]
            }
          ]
        },
        {
          title: "⑤ T.B.M 일지(위험성평가)",
          blocks: [
            {
              type: "ul",
              items: [
                "화면 위 **\"T.B.M 도구\"**에 버튼이 위험성평가 / 명단·기간 / 인쇄 옵션 / 하단 영역 묶음으로 모여 있고, ▾ 를 눌러 접고 펼 수 있습니다(접어도 \"이 서류 인쇄\"와 AI 진행 표시는 보입니다).",
                "금일 작업구간과 위험성평가 표(최소 2행, 최대 12행)를 입력합니다. **추가제거 [−][+]** 버튼으로 행 수를 조절합니다. 상·중·하는 ○로 표시됩니다.",
                "아래 서명표는 \"명단 불러오기\"로 채웁니다. **서명란 행 수**(좌우 각 10~15행)를 줄일 수 있고, 줄여서 가려진 행에 입력된 근로자가 있으면 경고가 표시됩니다.",
                "**하단 영역**은 \"근로자 의견청취\"와 \"일일 안전교육 사항(예상 재해 유형 표 포함)\" 중에서 고릅니다. 안전교육 사항을 고르면 서명란이 12행으로 자동 조정됩니다. **\"머리글 편집\"**으로 제목·법령 문구·라벨을 고쳐 저장할 수 있고(다음 날로 이어짐) \"기본값으로 되돌리기\"도 있습니다.",
                "위험성평가는 반복되는 내용이 많아 **전일 내용이 회색 샘플**로 빈 행에 나타납니다(인쇄되지 않음). 표 위 **\"전일 내용 가져오기\"** 또는 행별 **\"전일\"** 버튼으로 실제 값으로 넣어 수정합니다.",
                "표의 **AI 버튼**으로 **금일 작업구간** 기준 전체 위험성평가 표 또는 장비/도구·위험요인·감소대책을 생성할 수 있습니다(4장 참고).",
                "**생성 행 수**: \"AI로 위험성평가 생성\" 옆에서 행 수를 정합니다. 기본은 \"자동(3~6행)\"이고 2~8행을 고를 수 있습니다(AI가 새로 만들 행 수이며, 현재 표 행 수는 추가제거 버튼으로 따로 조절합니다). 8행까지는 A4 1쪽에 들어갑니다. 기간 일괄 생성 옵션에도 같은 선택이 있습니다.",
                "**행 삭제**: 각 행 감소대책 칸의 **\"삭제\"** 버튼으로 원하는 행을 지웁니다. 표는 최소 2행이라 2행일 때는 **\"비우기\"**로 내용만 지웁니다. 잘못 지웠다면 \"이전 위험성평가 되돌리기\"로 한 단계 복구합니다."
              ]
            }
          ]
        }
      ]
    },
    {
      id: "sec-3",
      title: "3. 인쇄·PDF·백업",
      subsections: [
        {
          title: "인쇄",
          blocks: [
            {
              type: "ul",
              items: [
                "각 서류의 **\"이 서류 인쇄\"**: 그 서류 1장을 인쇄합니다.",
                "상단 **\"N종 일괄 인쇄\"**: 설정에서 선택한 서류를 한 번에 인쇄합니다.",
                "인쇄 화면에는 버튼·테두리 같은 화면용 표시가 나오지 않습니다."
              ]
            }
          ]
        },
        {
          title: "T.B.M 일지 일자 조정 (전날 출력용)",
          blocks: [
            {
              type: "p",
              text: "작업 전날 미리 출력해 두고, 아침에 작업자가 읽은 뒤 서명하는 방식으로 쓰는 현장을 위한 기능입니다."
            },
            {
              type: "ul",
              items: [
                "**일자 비우고 인쇄**: 연도와 년·월·일 글자만 인쇄하고 월·일은 빈칸으로 둡니다. 체크하면 화면의 일자도 같은 모양으로 바뀌어 인쇄될 모양을 미리 볼 수 있습니다.",
                "**일자 이동(일)**: 출력 일자를 문서 일자에서 며칠 이동합니다. 전날 출력할 때 **+1(다음날)**.",
                "인쇄물에만 적용되고 저장된 데이터는 바뀌지 않습니다. 비움을 켜면 이동값은 무시됩니다."
              ]
            }
          ]
        },
        {
          title: "PDF와 백업",
          blocks: [
            {
              type: "ul",
              items: [
                "**\"오늘 서류 PDF 만들기\"**: 선택한 서류를 한 파일 PDF로 만들어 날짜 폴더에 저장합니다.",
                "날짜별 데이터는 저장할 때마다 **자동 백업**(`data.json.bak1~3`)이 생깁니다. 파일이 깨지거나 잘못 지웠다면 해당 날짜 폴더에서 `data.json.bak1`을 `data.json`으로 이름을 바꿔 복원합니다.",
                "설정에서 **추가 백업 폴더**(예: NAS, 외장 하드)를 지정하면 자동/수동 백업이 됩니다.",
                "**보관함**에서 지난 날짜를 연·월로 찾고, 날짜·키워드로 검색하고, PDF를 열 수 있습니다."
              ]
            }
          ]
        },
        {
          title: "화면 확대/축소",
          blocks: [
            {
              type: "ul",
              items: [
                "상단 `－` `＋` 또는 **Ctrl + 마우스 휠**로 50~200% 조절, \"너비 맞춤\"으로 창 폭에 맞춥니다. 화면만 바뀌며 인쇄 크기에는 영향이 없습니다."
              ]
            }
          ]
        }
      ]
    },
    {
      id: "sec-4",
      title: "4. AI로 내용 만들기",
      subsections: [
        {
          title: "기본 원칙",
          blocks: [
            {
              type: "ul",
              items: [
                "**버튼을 눌렀을 때만** 동작합니다. 자동으로 호출되지 않습니다.",
                "결과는 항상 **미리보기를 확인한 뒤 적용**합니다. 마음에 안 들면 \"되돌리기\", \"다시 생성\"을 쓰세요.",
                "생성 중에는 누른 AI 버튼이 돌아가고 처리 중인 칸이 강조되며, 화면 위쪽에 따라다니는 **진행 바**에서 취소할 수 있습니다. 다른 AI 버튼은 흐려져 눌리지 않습니다. 끝나면 미리보기 위치로 화면이 자동 이동합니다.",
                "근로자 이름·도장 같은 개인정보는 AI에 보내지 않습니다. 공사현황·작업구간·날씨 같은 현장 정보는 전송됩니다. 외부 서비스 엔진을 쓸 때는 이 점을 알고 쓰세요."
              ]
            }
          ]
        },
        {
          title: "엔진 연결 (설정 → AI 연결 설정)",
          blocks: [
            {
              type: "table",
              headers: ["엔진", "설명"],
              rows: [
                ["Hermes", "로컬 Hermes 서버"],
                ["LM Studio / Ollama", "내 PC에서 돌리는 로컬 모델"],
                ["OpenCode / OpenRouter / DeepSeek / Gemini", "외부 서비스(API 키 필요, 키는 별도 파일에 저장)"],
                ["Claude Code CLI", "PC에 `claude`가 설치되고 로그인되어 있으면 사용 가능"],
                ["Claude MCP", "앱이 호출하지 않고, Claude 앱에서 이 프로그램의 데이터를 읽고 쓰는 방식(아래 참고)"]
              ]
            },
            {
              type: "ul",
              items: [
                "엔진을 고른 뒤 **\"연결 테스트\"로 확인하고, 반드시 \"설정 저장\"**을 누르세요. 저장하지 않으면 테스트는 성공해도 실제 생성은 이전 엔진으로 갑니다.",
                "엔진을 선택하거나 키를 입력하면 사용 가능한 모델 목록을 자동으로 조회해 주며, Gemini 등 모델이 단종되어 오류가 나면 **\"목록 불러오기\"**로 현재 제공되는 모델을 다시 조회해 선택할 수 있습니다. API 키는 이 컴퓨터의 별도 파일(`secrets.json`)에만 저장됩니다.",
                "**기능별 AI 엔진 및 모델 프리셋**: **\"모델 프리셋\"**에서 이름·엔진·모델을 묶어 여러 개 저장해 두고(API 키는 엔진별 1개를 공유), 아래 \"기능별 AI 엔진 / 프리셋 지정\"에서 ① 교육내용, ⑤ 위험성평가, 기간 일괄 생성, AI 도우미, 주기별 AI 인식, **이미지 인식(사진 분석)**마다 원하는 프리셋이나 엔진을 따로 지정할 수 있습니다. 비워 두면 기본 엔진이 적용됩니다."
              ]
            }
          ]
        },
        {
          title: "API 키 발급 방법 (OpenCode · OpenRouter · Gemini)",
          blocks: [
            {
              type: "p",
              text: "① API 키는 비밀번호와 같으니 다른 사람에게 보이거나 공유하지 마세요."
            },
            {
              type: "p",
              text: "② 발급 후 앱 **설정 → AI 연결 설정**에서 엔진 선택 → 키 붙여넣기 → **\"연결 테스트\"** → **\"설정 저장\"** 순서로 진행하세요."
            },
            {
              type: "callout",
              blocks: [
                {
                  type: "p",
                  text: "③ **어떤 모델을 고를까 (추천)** — 모델 이름은 자주 바뀌므로 **\"목록 불러오기\"**에서 이름에 아래 글자가 들어간 최신 모델을 고르세요."
                },
                {
                  type: "ul",
                  items: [
                    "**내용 생성(교육내용·위험성평가·T.B.M 등 글 만들기)**: **DeepSeek 계열의 flash(빠르고 가벼운) 모델**을 추천합니다. OpenCode나 OpenRouter의 모델 목록에서 이름에 `deepseek`와 `flash`가 들어간 모델이 있으면 그것을 고르고, 없으면 가장 최신 `deepseek` 모델을 고르세요.",
                    "**이미지 인식(영수증·현장사진·PDF 증빙)과 무료로 시작**: **Gemini Flash 계열**을 추천합니다. 글과 이미지를 함께 읽을 수 있고 무료 등급이 있어 시작하기 좋습니다. OpenCode·OpenRouter 목록에서도 이름에 `gemini`와 `flash`가 들어간 모델을 고를 수 있습니다.",
                    "글만 읽는 모델은 이미지를 읽지 못할 수 있습니다. **\"모델 프리셋\"**으로 글 생성은 DeepSeek flash, 이미지 인식은 Gemini Flash로 나누어 **기능별 AI 엔진 / 프리셋 지정**에 지정하면 가장 편합니다. 하나만 쓰고 싶다면 Gemini Flash 하나로 모두 처리할 수 있습니다."
                  ]
                }
              ]
            },
            {
              type: "fold",
              title: "OpenCode (Zen) API 키 발급 방법",
              blocks: [
                { type: "link", url: "https://opencode.ai/auth", label: "🔗 발급 페이지 열기" },
                { type: "p", text: "화면과 메뉴 이름은 서비스 사정에 따라 조금 다를 수 있습니다." },
                {
                  type: "ol",
                  items: [
                    "위 발급 페이지 링크에 접속합니다.",
                    "계정을 만들거나 로그인합니다.",
                    "결제 수단을 등록·충전합니다(사용한 만큼 내는 방식이며, 무료 모델도 일부 제공됩니다).",
                    "대시보드에서 API 키를 생성하고 복사합니다.",
                    "앱 **설정 → AI 연결 설정**에서 엔진 **OpenCode**를 선택하고 키를 붙여넣은 뒤 **\"연결 테스트\"** → **\"설정 저장\"**을 누릅니다."
                  ]
                },
                {
                  type: "ul",
                  items: [
                    "**자주 막히는 점**: 일부 무료 모델에서 `403`(무료 이용 제한) 오류가 나면 키 문제가 아니라 해당 모델의 이용 제한이므로 **\"목록 불러오기\"**로 다른 모델을 선택하세요."
                  ]
                }
              ]
            },
            {
              type: "fold",
              title: "OpenRouter API 키 발급 방법",
              blocks: [
                { type: "link", url: "https://openrouter.ai/keys", label: "🔗 발급 페이지 열기" },
                { type: "p", text: "화면과 메뉴 이름은 서비스 사정에 따라 조금 다를 수 있습니다." },
                {
                  type: "ol",
                  items: [
                    "위 발급 페이지 링크에 접속합니다.",
                    "Google 계정 등으로 로그인합니다.",
                    "**Keys** 메뉴로 이동해 **Create Key**를 누릅니다(이름은 아무거나 입력).",
                    "생성된 키를 **그 자리에서 바로 복사**합니다(창을 닫으면 다시 볼 수 없을 수 있습니다).",
                    "앱 **설정 → AI 연결 설정**에서 엔진 **OpenRouter**를 선택하고 키를 붙여넣은 뒤 **\"연결 테스트\"** → **\"설정 저장\"**을 누릅니다."
                  ]
                },
                {
                  type: "ul",
                  items: [
                    "이름 끝이 `:free`인 무료 모델은 크레딧 없이 하루 사용량 제한 안에서 사용할 수 있으며, 크레딧을 일정액 충전하면 한도가 늘어납니다.",
                    "**자주 막히는 점**: 한도 초과(`429`) 오류가 나오면 다른 모델을 선택하거나 다음 날 다시 시도하세요."
                  ]
                }
              ]
            },
            {
              type: "fold",
              title: "Google Gemini (AI Studio) API 키 발급 방법",
              blocks: [
                { type: "link", url: "https://aistudio.google.com/apikey", label: "🔗 발급 페이지 열기" },
                { type: "p", text: "화면과 메뉴 이름은 서비스 사정에 따라 조금 다를 수 있습니다." },
                {
                  type: "ol",
                  items: [
                    "위 발급 페이지 링크에 접속합니다.",
                    "Google 계정으로 로그인합니다.",
                    "**\"API 키 만들기(Create API key)\"**를 누르고 프로젝트를 선택하거나 새로 만듭니다.",
                    "생성된 키를 복사합니다.",
                    "앱 **설정 → AI 연결 설정**에서 엔진 **Gemini**를 선택하고 키를 붙여넣은 뒤 **\"연결 테스트\"** → **\"설정 저장\"**을 누릅니다."
                  ]
                },
                {
                  type: "ul",
                  items: [
                    "무료 등급이 있어 카드 등록 없이 시작할 수 있습니다(분당·일일 한도가 있습니다).",
                    "**자주 막히는 점**: 모델 단종 오류가 나면 설정에서 **\"목록 불러오기\"**를 눌러 현재 제공되는 모델을 다시 선택하세요.",
                    "**주의**: 무료 등급은 입력 내용이 Google의 서비스 개선에 쓰일 수 있으므로, 근로자 실명 등 민감정보 전송에 유의하세요(앱 AI 도우미는 하루 데이터를 전송합니다)."
                  ]
                }
              ]
            }
          ]
        },
        {
          title: "어디서 쓰나",
          blocks: [
            {
              type: "ul",
              items: [
                "**① 교육내용**: 머리글 AI 버튼 → 생성/개선/추가 선택.",
                "**⑤ 위험성평가**: \"금일 작업구간\" 옆/표 위 \"AI로 위험성평가 생성\"(행 수 선택 가능), 장비/도구·유해위험요인·감소대책 열 머리글 AI(누르면 **\"빈 칸만 채우기\"**와 **\"열 전체 다시 생성(덮어쓰기)\"** 중 고릅니다. 덮어쓴 내용은 \"이전 위험성평가 되돌리기\"로 한 단계 복구됩니다), 각 칸 AI(그 행만).",
                "**우하단 AI 도우미**: 모든 일일서류 내용 수정, 화면·날짜 이동(즉시 이동), 산업안전관리비 항목 등록·수정·삭제, PDF·엑셀 내보내기·인쇄를 말로 요청할 수 있습니다. 서류·항목을 바꾸는 작업은 항상 미리보기 카드에서 **\"모두 적용\"**을 눌러야 반영되며, 적용 후 **\"서류 수정 되돌리기\"**로 원복할 수 있습니다."
              ]
            }
          ]
        },
        {
          title: "Claude MCP 연동(선택)",
          blocks: [
            {
              type: "p",
              text: "Claude 앱에서 \"오늘 공사현황을 바탕으로 교육내용과 위험성평가를 작성해줘\"처럼 시켜서 데이터를 채우는 방식입니다. 설정의 \"Claude MCP 연동 안내\" 카드에 등록용 설정 내용이 있으니 복사해서 Claude 설정에 직접 추가하세요(앱이 설정 파일을 자동으로 바꾸지 않습니다)."
            }
          ]
        },
        {
          title: "위험성평가 라이브러리 (자동 누적·재사용)",
          blocks: [
            {
              type: "ul",
              items: [
                "**쌓이는 방법**: AI로 만든 위험성평가를 **적용**하면 장비/도구·유해위험요인·재해형태·등급·감소대책이 이 PC에 자동으로 쌓입니다. 직접 고친 행은 입력을 멈추고 약 10초 뒤(또는 날짜·서류를 옮기거나 인쇄할 때) 자동으로 쌓이고, 바로 담고 싶으면 그 행의 **\"보관\"** 버튼을 누릅니다. 장비/도구·유해위험요인·감소대책이 모두 있는 행만 저장되고, 같은 내용은 중복 없이 사용 횟수만 늘어납니다.",
                "**AI가 참고**: AI로 생성할 때 비슷한 과거 항목이 참고 자료로 함께 전달되어 문구가 일관되게 나옵니다. 설정의 **\"AI 생성 시 위험성평가 라이브러리 참고\"**로 끌 수 있습니다. 외부 서비스 엔진을 쓰면 이 참고 항목도 함께 전송됩니다.",
                "**직접 골라 넣기**: ⑤ 화면과 일괄 검토 창의 **\"라이브러리에서 추가\"** 버튼으로 종류별·검색으로 골라 표에 넣습니다. 빈 행부터 채워지고, 이미 같은 항목이 있으면 건너뜁니다.",
                "**관리**: 설정의 **\"위험성평가 라이브러리\"** 카드에서 검색, 종류별 보기, 수정, 삭제, 종류 일괄 변경, 전체 비우기를 합니다. 바로 저장되므로 \"설정 저장\"은 필요 없습니다. 종류는 교육일지의 공종을 따르고 없으면 \"미분류\"입니다. 데이터 폴더의 `risk_library.json`에 저장되며, 이 파일을 복사하면 다른 PC로 옮길 수 있습니다."
              ]
            }
          ]
        }
      ]
    },
    {
      id: "sec-5",
      title: "5. T.B.M 일지 한꺼번에 만들기 (주간/월간)",
      subsections: [
        {
          title: "공정표 입력",
          blocks: [
            {
              type: "p",
              text: "설정 → **공정표**에 기간별 작업(시작일, 종료일, 작업내용, 주요장비)을 입력합니다. AI가 날짜별 작업구간을 정할 때 참고합니다."
            }
          ]
        },
        {
          title: "기간 일괄 생성 (⑤ 화면)",
          blocks: [
            {
              type: "ol",
              items: [
                "**\"기간 일괄 생성\"** → 주간(7일) 또는 월간(30일), 시작일을 고릅니다. 빼고 싶은 날짜는 칩을 눌러 해제합니다.",
                "**생성 시작**: 날짜별로 하나씩 AI가 만듭니다(이때는 아무것도 저장되지 않습니다).",
                "**검토 창**에서 날짜를 눌러 내용을 고칩니다. 표의 AI 버튼으로 칸·열 단위로 다시 만들 수 있고, \"A4 미리보기\" 탭에서 인쇄될 모양을 봅니다.",
                "**선택 날짜 적용**: 체크한 날짜만 저장됩니다. 이미 내용이 있는 날짜는 기본으로 체크가 꺼져 있고, 덮어써도 이전 위험성평가는 백업됩니다.",
                "**선택 날짜 TBM일지 인쇄**: 최대 31장을 한 번에 인쇄합니다(일자 비움/이동 옵션 적용)."
              ]
            }
          ]
        },
        {
          title: "기간 확인·인쇄 (이미 저장된 날짜)",
          blocks: [
            {
              type: "p",
              text: "⑤ 화면의 **\"기간 확인·인쇄\"**로 저장된 T.B.M 일지를 다시 불러와 확인·수정·인쇄합니다. \"저장\" 체크와 \"인쇄\" 체크가 따로 있어서, 인쇄만 하고 저장은 하지 않을 수도 있습니다."
            }
          ]
        }
      ]
    },
    {
      id: "sec-6",
      title: "6. 자주 묻는 질문",
      subsections: [],
      blocks: [
        { type: "qa", q: "Q. AI 연결 테스트는 성공했는데 다른 엔진으로 생성돼요.", a: "설정을 저장하지 않았기 때문입니다. \"설정 저장\"을 누르세요." },
        { type: "qa", q: "Q. 새 날짜가 점검결과 ○ 없이 열려요.", a: "설정의 \"순회 점검표 점검결과 기본값\"이 \"비움\"으로 되어 있습니다." },
        { type: "qa", q: "Q. 인쇄 미리보기에서 서류가 잘리거나 2장으로 나뉘어요.", a: "인쇄 창에서 용지 A4, 배율 100%(또는 \"실제 크기\"), 여백 \"없음/기본\"으로 설정하세요. 머리글/바닥글 출력은 끄세요." },
        { type: "qa", q: "Q. 타워크레인이 없는 현장입니다.", a: "설정 → 출력 서류 선택에서 ④를 해제하세요." },
        { type: "qa", q: "Q. 데이터를 다른 PC로 옮기고 싶어요.", a: "설정에서 데이터 폴더를 확인하고, 그 폴더 전체를 복사해 새 PC의 같은 위치에 두거나 새 PC의 설정에서 데이터 폴더를 지정하세요." },
        { type: "qa", q: "Q. Claude Code CLI 연결이 실패해요.", a: "PC에 Claude Code가 설치되어 있는지(`claude` 명령), 로그인이 되어 있는지 확인하세요. 실행 경로를 직접 지정할 수도 있습니다." }
      ]
    },
    {
      id: "sec-7",
      title: "7. 주기별 서류(산업안전보건관리비)",
      subsections: [
        {
          title: "시작하기 (현장·월 만들기, 개시누계, 직전 달 진행률)",
          blocks: [
            {
              type: "ul",
              items: [
                "**현장 등록 및 개시누계**: **\"+ 새 현장\"** 버튼으로 현장명·도급액·계상 안전관리비·안전관리자·현장소장을 등록합니다. 이미 사용하던 현장을 중간 월부터 시작할 때는 **개시누계**(9개 항목별 이전 누적 사용액)를 입력해 두면 갑지 전월누계에 자동 합산됩니다.",
                "**새 달 생성 및 진행률**: **\"+ 새 달\"** 버튼으로 연월(`YYYY-MM`)을 만들고 공정률을 입력합니다. 직전 달과 같은 진행률이나 내역이 필요할 때는 **\"직전 달 진행률 가져오기\"** 버튼을 사용합니다.",
                "**기존 SafetyCash 가져오기**: 주기별 서류 저장소가 비어 있을 때 상단 배너의 **\"기존 SafetyCash 데이터 가져오기\"** 버튼으로 원본 `safety.db`·사진·서명을 그대로 옮겨올 수 있습니다."
              ]
            }
          ]
        },
        {
          title: "갑지·을지 입력",
          blocks: [
            {
              type: "ul",
              items: [
                "**을지 항목 입력**: 오른쪽 **\"을지 항목 (카테고리별 사용내역)\"**에서 1~9번 항목 아코디언을 열어 사용일자·내역·수량·단가·공급가액(부가세 제외)을 입력합니다. 안전관리자 인건비 등 계상 비율은 수량 칸에 `1/2`, `2/3`, `1 1/2`처럼 **분수**로 입력할 수 있으며, A4 미리보기·PDF·엑셀에도 분수로 표시됩니다. 입력 즉시 자동 저장됩니다.",
                "**갑지 요약표 자동 집계**: 을지 항목과 개시누계, 이전 달 사용액을 합산해 갑지 요약표(전월까지 누계·금회 사용액·누계·사용비율)와 공사 진척 대비 사용기준금액을 자동으로 계산합니다."
              ]
            }
          ]
        },
        {
          title: "현장사진·사진대지",
          blocks: [
            {
              type: "ul",
              items: [
                "**사진 업로드·삭제·정리**: **\"현장사진\"** 탭에서 이미지(JPG/PNG/WEBP/BMP/GIF)를 올리고 위치·촬영일자·내용·회전(↺/↻)·순서(▲/▼)·삭제를 수행합니다. 업로드한 사진은 A4 인쇄 기준(긴 변 2400px, JPEG)으로 자동 최적화·썸네일 캐시되며, 기존 대용량 사진은 설정 화면의 **\"사진 용량 줄이기\"** 버튼으로 일괄 정리할 수 있습니다. **\"고아 파일 찾기\"**로 참조가 끊긴 고아 사진 파일도 정리할 수 있습니다.",
                "**사진대지 옵션**: **사진대지 날짜** 기준(사용자 입력일/EXIF 촬영일/연결된 영수증일)과 우하단 스탬프 표시 여부를 현장·월 설정에서 고를 수 있습니다."
              ]
            }
          ]
        },
        {
          title: "증빙 (증빙보드, Ctrl+V, 항목 연결)",
          blocks: [
            {
              type: "ul",
              items: [
                "**증빙사진 업로드 및 붙여넣기**: **\"증빙사진\"** 탭에서 이미지 파일이나 PDF(50MB 이하·최대 20쪽, 쪽마다 증빙 1장 자동 변환)를 올리거나 `Ctrl+V`로 바로 붙여넣을 수 있습니다(입력 칸에 커서가 없을 때 동작).",
                "**증빙 카드와 현장사진 연결**: 기본 증빙 외에 추가 보드(쪽당 1장/2장, 채우기/맞춤, 날짜 기준)를 만들 수 있고, 각 증빙 카드에 거래일자·금액·내용 및 을지 항목·현장사진 연결을 지정할 수 있습니다. 여러 증빙 카드를 체크해 상단 **\"선택 이동\"** 툴바로 다른 대지로 한 번에 옮길 수 있습니다. 현장사진 카드의 **\"연결 증빙\"** 드롭다운이나 증빙 카드의 **\"현장사진 연결\"**로 연결하면 현장사진의 날짜·내용이 증빙 기준으로 덮어써져 읽기 전용(`증빙 연동`)으로 표시되며, 이후 증빙을 수정하면 연결된 현장사진도 자동으로 갱신됩니다(연결 해제 시 편집 복귀). 연결 모달·현장사진 카드에서 썸네일이나 **\"크게 보기\"**를 누르면 선택 상태를 유지한 채 확대 미리보기를 확인할 수 있습니다."
              ]
            }
          ]
        },
        {
          title: "서명 관리",
          blocks: [
            {
              type: "ul",
              items: [
                "**서명 이미지 등록**: 현장 정보 패널의 안전관리자·현장소장 서명 칸에서 서명 이미지를 올리면 흰 배경을 자동으로 투명 처리해 갑지 `(서 명 또는 인)` 위치에 겹쳐 표시합니다.",
                "**위치·배율 미세조정**: X/Y 이동(pt), 배율, 회전 각도를 조절하고 **\"기본값\"** 버튼으로 초기화할 수 있으며, 월별 **서명 표시** 체크로 출력 여부를 켜고 끌 수 있습니다."
              ]
            }
          ]
        },
        {
          title: "인쇄·PDF 저장",
          blocks: [
            {
              type: "ul",
              items: [
                "**파트 선택 및 2열 미리보기**: 오른쪽 아래 **\"A4 미리보기 · PDF 저장\"**에서 `표지`·`갑지`·`을지`·`사진대지`·`증빙` 체크박스로 원하는 파트만 골라 2열로 A4 모양을 미리 확인합니다. 편집 영역과 미리보기 영역 모두 `Ctrl+마우스 휠`로 확대/축소(배율 배지 더블클릭 시 100% 초기화)할 수 있습니다.",
                "**PDF로 저장**: **\"인쇄 / PDF 저장\"** 버튼을 누르면 시스템 인쇄 창이 열립니다. 프린터 대상에서 **\"PDF로 저장\"**을 고르면 한 파일로 저장됩니다."
              ]
            }
          ]
        },
        {
          title: "엑셀(.xlsx) 저장",
          blocks: [
            {
              type: "ul",
              items: [
                "**시트 구성**: **\"엑셀(.xlsx) 저장\"** 버튼을 누르면 체크된 파트에 따라 `표지`, `갑지`(서명 포함), `을지`, `공사사진첩`, `증빙`(보드별 시트) 순서로 `.xlsx` 파일을 저장합니다.",
                "**인쇄와 차이점**: 엑셀 파일의 공사사진첩 이미지에는 위치·일자 스탬프가 이미지 위에 굽히지 않으며, 같은 위치·촬영일자 정보가 사진 아래 표 칸에 기록됩니다."
              ]
            }
          ]
        },
        {
          title: "인쇄 전 점검",
          blocks: [
            {
              type: "ul",
              items: [
                "**5종 자동 점검**: **\"인쇄 전 점검\"** 버튼을 누르면 미연결 증빙, 증빙 없는 을지 항목, 내용 누락, 해당 월 외 날짜, 을지·증빙 합계 차이를 한눈에 보여줍니다.",
                "**비차단 안내**: 점검에서 경고나 안내가 나와도 참고용으로만 표시되며 인쇄나 저장은 막지 않습니다."
              ]
            }
          ]
        },
        {
          title: "백업 / 복원 (폴더 방식)",
          blocks: [
            {
              type: "ul",
              items: [
                "**백업 폴더에 저장**: 왼쪽 현장 패널 아래 접이식 **\"백업 / 복원 (폴더)\"**에서 **\"백업 폴더에 저장\"**을 누르면 `safety.db`·`photos/`·`signatures/`·`manifest.json`을 새 폴더(`periodic_backup_YYYYMMDD_HHMM`)에 안전하게 저장합니다.",
                "**백업에서 복원…**: **\"백업에서 복원…\"**으로 백업 폴더를 고르면 작성 시각과 현장/월/항목/사진 건수를 미리 보여주고, **\"복원 실행\"** 직전 현재 자료를 `periodic/backups/pre_restore_YYYYMMDD_HHMMSS/`에 자동 백업한 뒤 교체합니다."
              ]
            }
          ]
        },
        {
          title: "AI 인식 (영수증·현장사진 후보 추출)",
          blocks: [
            {
              type: "ul",
              items: [
                "**공용 AI 설정 및 기능별 지정**: 별도 주기별 키를 만들지 않고 **일일서류 설정의 API 키**를 그대로 사용합니다. 기본 엔진 또는 설정의 **\"기능별 AI 엔진 지정\"**에서 주기별 AI 인식용 엔진을 별도로 지정해 사용할 수 있습니다(비전 지원: `gemini`, `openrouter`, `opencode`, `lmstudio`, `openai_compat`).",
                "**지원 형식(이미지·PDF) 및 개인정보 보호**: 영수증·현장사진은 **이미지(JPG/PNG/WEBP/BMP, 20MB 이하)**와 **PDF(50MB 이하, 최대 20쪽)**를 지원합니다(엑셀 표 입력 미지원). PDF는 **쪽마다 증빙 1건**으로 자동 분리되며, 텍스트 PDF는 추출 텍스트만, 스캔 PDF는 쪽별 렌더링 이미지를 AI에 전송합니다(현장명·인명·주소·파일명은 비전송).",
                "**검토 후 버튼 반영**: **\"AI 분석 시작\"**으로 추출된 후보는 자동 저장되지 않습니다. 이미 반영된 파일 경고를 확인하고 수량·단가·공급가·분류를 수정한 뒤 **\"선택 항목 일괄 반영\"** 버튼을 눌러야 반영됩니다. 실패한 카드는 카드 우상단 `×` 또는 **\"실패 항목 모두 지우기\"** 버튼으로 정리할 수 있습니다."
              ]
            }
          ]
        },
        {
          title: "주기별 서류 자주 묻는 질문",
          blocks: [
            { type: "qa", q: "Q. 주기별 서류 PDF는 어디서 저장하나요?", a: "미리보기 상단의 **\"인쇄 / PDF 저장\"**을 누른 뒤 시스템 인쇄 대화상자에서 프린터를 **\"PDF로 저장\"**으로 선택하세요." },
            { type: "qa", q: "Q. 사진대지나 증빙 이미지가 인쇄에서 안 보여요.", a: "체크박스(`사진대지`, `증빙`)가 켜져 있는지 확인하고, **\"인쇄 / PDF 저장\"**을 누르면 이미지 디코딩 완료 후 인쇄 창이 열리므로 잠시 기다려 주세요." },
            { type: "qa", q: "Q. 엑셀(.xlsx)과 PDF 인쇄의 사진대지가 조금 달라요.", a: "PDF 인쇄는 공사사진 우하단에 위치·일자 스탬프를 함께 표시하고, 엑셀(.xlsx)은 이미지 위 스탬프 굽기 없이 하단 표 칸에만 위치·촬영일자를 넣습니다." }
          ]
        }
      ]
    },
    {
      id: "sec-8",
      title: "8. 외부앱 바로가기 & 데이터 관리",
      subsections: [
        {
          title: "외부앱 바로가기",
          blocks: [
            {
              type: "ul",
              items: [
                "**지원 종류 5가지**: 왼쪽 사이드바의 **외부앱 바로가기**에서 자주 쓰는 **앱**(`.exe`, `.lnk`, `.bat` 등), **파일**, **폴더**, **URL**, **이미지**를 등록해 한 번의 클릭으로 바로 열 수 있습니다.",
                "**상위 탭과 사용자 탭**: 기본 상위 탭(`일일서류`, `주기별 서류`) 외에도 사용자 탭(최대 8개, 이름 12자 이내)을 추가·정리해 현장별·업무별 바로가기 묶음을 관리할 수 있습니다."
              ]
            }
          ]
        },
        {
          title: "데이터 폴더·백업·이월",
          blocks: [
            {
              type: "ul",
              items: [
                "**저장 위치와 자동 백업**: 모든 서류는 설정에서 지정한 데이터 폴더(`연/월/날짜/data.json`)에 저장되며, 저장 시 `data.json.bak1~3` 자동 백업과 설정된 추가 백업 폴더(NAS·외장 하드 등) 백업을 지원합니다. 이전 버전(일일서류)을 제거해도 데이터는 유지됩니다.",
                "**전날 이월**: 아직 작성하지 않은 새 날짜를 열면 직전 작성일의 현장 정보·인원·교육 대상·서명 등이 자동으로 이월됩니다."
              ]
            }
          ]
        }
      ]
    },
    {
      id: "sec-9",
      title: "9. 개인정보 및 AI 전송 안내",
      subsections: [],
      blocks: [
        {
          type: "ul",
          items: [
            "**AI 전송 범위**: AI 기능을 사용할 때만 입력한 서류 내용(공사현황·작업구간 등)이 선택한 AI 서비스로 전송됩니다. 특히 **AI 도우미**는 문맥 파악을 위해 현재 날짜의 **서류 전체 데이터(근로자 성명 등 근로자 정보 포함)**를 전송하며, 사진·도장·서명 이미지 데이터는 전송에서 제외됩니다.",
            "**주기별 AI 인식**: 영수증·현장사진 인식은 해당 연월(`YYYY-MM`)과 이미지 파일만 전송하며, 현장명·인명·주소·파일명은 보내지 않습니다.",
            "**로컬 AI(Hermes · LM Studio · Ollama)**: 내 PC에서 동작하는 로컬 AI 엔진을 사용하면 데이터가 외부 서버로 나가지 않고 PC 안에서만 처리됩니다.",
            "**API 키 관리 주의**: API 키는 이 컴퓨터의 별도 파일(`secrets.json`)에만 저장됩니다. 데이터 폴더나 설정 백업 시 키가 타인에게 유출되지 않도록 주의하세요."
          ]
        }
      ]
    },
    {
      id: "sec-10",
      title: "10. 개발 취지 · 후원",
      subsections: [],
      blocks: [
        {
          type: "p",
          text: "건설현장 안전관리자의 매일 반복되는 서류 작성과 출력 부담을 덜기 위해 현장 실무자(`hguyswow`)가 직접 만들어 **무료로 배포**합니다. AI 기능은 초안 작성을 돕는 보조 수단일 뿐이며, 출력·제출 전 최종 검토와 책임은 작성자에게 있습니다."
        },
        {
          type: "ul",
          items: [
            "☕ **PayPal**: paypal.me/hguyswow",
            "🏦 **계좌 후원**: 국민은행 027210862460 (예금주 강*호)",
            "✉ **문의**: hguyswow@gmail.com (GitHub 저장소 Issues에서도 제보·건의 가능)"
          ]
        }
      ]
    }
  ];

  function appendInlineSafe(parent, text) {
    var s = String(text || "");
    var re = /(\*\*[^*]+\*\*|`[^`]+`)/g;
    var lastIdx = 0;
    var match;
    while ((match = re.exec(s)) !== null) {
      if (match.index > lastIdx) {
        parent.appendChild(document.createTextNode(s.slice(lastIdx, match.index)));
      }
      var token = match[0];
      if (token.slice(0, 2) === "**" && token.slice(-2) === "**") {
        var strong = document.createElement("strong");
        strong.textContent = token.slice(2, -2);
        parent.appendChild(strong);
      } else if (token.charAt(0) === "`" && token.charAt(token.length - 1) === "`") {
        var code = document.createElement("code");
        code.textContent = token.slice(1, -1);
        parent.appendChild(code);
      } else {
        parent.appendChild(document.createTextNode(token));
      }
      lastIdx = re.lastIndex;
    }
    if (lastIdx < s.length) {
      parent.appendChild(document.createTextNode(s.slice(lastIdx)));
    }
  }

  function renderBlock(parent, blk, opts) {
    if (!blk) return;
    if (blk.type === "p") {
      var p = document.createElement("p");
      p.className = "guide-p";
      appendInlineSafe(p, blk.text);
      parent.appendChild(p);
    } else if (blk.type === "ul" || blk.type === "ol") {
      var list = document.createElement(blk.type);
      list.className = "guide-list";
      (blk.items || []).forEach(function (it) {
        var li = document.createElement("li");
        appendInlineSafe(li, it);
        list.appendChild(li);
      });
      parent.appendChild(list);
    } else if (blk.type === "table") {
      var table = document.createElement("table");
      table.className = "guide-table";
      var thead = document.createElement("thead");
      var htr = document.createElement("tr");
      (blk.headers || []).forEach(function (h) {
        var th = document.createElement("th");
        appendInlineSafe(th, h);
        htr.appendChild(th);
      });
      thead.appendChild(htr);
      table.appendChild(thead);

      var tbody = document.createElement("tbody");
      (blk.rows || []).forEach(function (row) {
        var tr = document.createElement("tr");
        (row || []).forEach(function (cell) {
          var td = document.createElement("td");
          appendInlineSafe(td, cell);
          tr.appendChild(td);
        });
        tbody.appendChild(tr);
      });
      table.appendChild(tbody);
      parent.appendChild(table);
    } else if (blk.type === "qa") {
      var qaBox = document.createElement("div");
      qaBox.className = "guide-qa";
      var qP = document.createElement("div");
      qP.className = "guide-qa-q";
      appendInlineSafe(qP, blk.q);
      var aP = document.createElement("div");
      aP.className = "guide-qa-a";
      appendInlineSafe(aP, blk.a);
      qaBox.appendChild(qP);
      qaBox.appendChild(aP);
      parent.appendChild(qaBox);
    } else if (blk.type === "callout") {
      var callout = document.createElement("div");
      callout.className = "guide-callout";
      (blk.blocks || []).forEach(function (childBlk) {
        renderBlock(callout, childBlk, opts);
      });
      parent.appendChild(callout);
    } else if (blk.type === "fold") {
      var details = document.createElement("details");
      details.className = "guide-fold";
      var summary = document.createElement("summary");
      summary.className = "guide-fold-summary";
      appendInlineSafe(summary, blk.title || "");
      details.appendChild(summary);
      var body = document.createElement("div");
      body.className = "guide-fold-body";
      (blk.blocks || []).forEach(function (childBlk) {
        renderBlock(body, childBlk, opts);
      });
      details.appendChild(body);
      parent.appendChild(details);
    } else if (blk.type === "link") {
      var row = document.createElement("div");
      row.className = "guide-link-row";
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "guide-link-btn";
      btn.textContent = blk.label || "🔗 발급 페이지 열기";
      var urlSpan = document.createElement("span");
      urlSpan.className = "guide-link-url";
      urlSpan.textContent = blk.url || "";
      btn.addEventListener("click", function () {
        var invokeFn = opts && typeof opts.invoke === "function" ? opts.invoke : null;
        var toastFn = opts && typeof opts.showToast === "function" ? opts.showToast : null;
        if (!invokeFn) {
          if (toastFn) toastFn("주소를 복사해 브라우저에 붙여넣으세요", true);
          return;
        }
        Promise.resolve(invokeFn("open_guide_url", { url: blk.url || "" })).catch(function () {
          if (toastFn) toastFn("주소를 복사해 브라우저에 붙여넣으세요", true);
        });
      });
      row.appendChild(btn);
      row.appendChild(urlSpan);
      parent.appendChild(row);
    }
  }

  function render(container, opts) {
    if (!container) return;
    var renderOpts = opts || {};
    container.textContent = "";

    var layout = document.createElement("div");
    layout.className = "guide-layout";

    var toc = document.createElement("nav");
    toc.className = "guide-toc";
    toc.setAttribute("aria-label", "사용 가이드 목차");
    var tocTitle = document.createElement("div");
    tocTitle.className = "guide-toc-title";
    tocTitle.textContent = "목차";
    toc.appendChild(tocTitle);

    var main = document.createElement("div");
    main.className = "guide-main";

    var hero = document.createElement("div");
    hero.className = "guide-hero";
    var h1 = document.createElement("h2");
    h1.textContent = GUIDE_HEADER.title;
    hero.appendChild(h1);
    GUIDE_HEADER.intro.forEach(function (line) {
      var p = document.createElement("p");
      p.className = "guide-p";
      appendInlineSafe(p, line);
      hero.appendChild(p);
    });
    main.appendChild(hero);

    GUIDE_SECTIONS.forEach(function (sec) {
      var tocBtn = document.createElement("button");
      tocBtn.type = "button";
      tocBtn.className = "guide-toc-item";
      tocBtn.textContent = sec.title;
      tocBtn.setAttribute("data-target-id", sec.id);
      tocBtn.addEventListener("click", function () {
        var targetEl = document.getElementById(sec.id);
        if (targetEl && typeof targetEl.scrollIntoView === "function") {
          targetEl.scrollIntoView({ behavior: "smooth", block: "start" });
        }
      });
      toc.appendChild(tocBtn);

      var secEl = document.createElement("section");
      secEl.className = "guide-section";
      secEl.id = sec.id;

      var h2 = document.createElement("h3");
      h2.className = "guide-h2";
      h2.textContent = sec.title;
      secEl.appendChild(h2);

      (sec.subsections || []).forEach(function (sub) {
        var h3 = document.createElement("h4");
        h3.className = "guide-h3";
        h3.textContent = sub.title;
        secEl.appendChild(h3);
        (sub.blocks || []).forEach(function (blk) {
          renderBlock(secEl, blk, renderOpts);
        });
      });

      (sec.blocks || []).forEach(function (blk) {
        renderBlock(secEl, blk, renderOpts);
      });

      main.appendChild(secEl);
    });

    var contactBox = document.createElement("div");
    contactBox.className = "guide-contact";
    contactBox.textContent = CONTACT_TEXT;
    main.appendChild(contactBox);

    layout.appendChild(toc);
    layout.appendChild(main);
    container.appendChild(layout);
  }

  return {
    CONTACT_TEXT: CONTACT_TEXT,
    GUIDE_HEADER: GUIDE_HEADER,
    GUIDE_SECTIONS: GUIDE_SECTIONS,
    appendInlineSafe: appendInlineSafe,
    render: render
  };
});
