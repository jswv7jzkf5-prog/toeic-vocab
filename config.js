(function (global) {
  'use strict';

  const STORAGE_KEY = 'toeic_part5_ai_app_v1';

  const CATEGORIES = [
    { id: '品詞', label: '品詞', desc: '名詞・動詞・形容詞・副詞の識別' },
    { id: '動詞・時制・態', label: '動詞・時制・態', desc: '時制の一致・受動態・仮定法・数の一致' },
    { id: '前置詞', label: '前置詞', desc: '時・場所・理由・慣用表現の前置詞' },
    { id: '接続詞', label: '接続詞', desc: '等位・従位接続詞、相関接続詞' },
    { id: '接続詞と前置詞', label: '接続詞と前置詞', desc: 'because/because of、although/despite などの識別' },
    { id: '関係詞', label: '関係詞', desc: '関係代名詞・関係副詞・複合関係詞' },
    { id: '準動詞', label: '準動詞', desc: '不定詞・動名詞・分詞・分詞構文' },
    { id: '代名詞', label: '代名詞', desc: '人称・所有・再帰・不定代名詞（another/other等）' },
    { id: '比較・数量', label: '比較・数量', desc: '比較級・最上級・原級・数量表現' },
    { id: '語彙', label: '語彙', desc: 'ビジネス頻出の動詞・名詞・形容詞・副詞・コロケーション' }
  ];

  const DIFFICULTIES = [
    { id: 'auto', label: 'おまかせ (400〜860)', promptDesc: '400〜860点レベルからバランスよく出題' },
    { id: '400', label: '400点 基礎', promptDesc: 'TOEIC 400点レベル（基礎文法・超頻出語彙・短めの文）' },
    { id: '600', label: '600点 標準', promptDesc: 'TOEIC 600点レベル（本番の標準的なビジネス英文・定番の品詞/文法）' },
    { id: '730', label: '730点 応用', promptDesc: 'TOEIC 730点レベル（ひっかけ選択肢・やや長めの複文・語彙コロケーション）' },
    { id: '860', label: '860点 ハイレベル', promptDesc: 'TOEIC 860点以上レベル（紛らわしい類義語・高度な構文・本番の難問）' }
  ];

  const MODEL_PRESETS = [
    'gemini-2.5-flash',
    'gemini-2.5-flash-lite',
    'gemini-2.5-pro',
    'gemini-2.0-flash'
  ];

  // Forgetting curve intervals in days: stage 0 -> 1 day, stage 1 -> 3 days, stage 2 -> 7 days, stage 3 -> 14 days, stage 4 -> 30 days
  const REVIEW_INTERVAL_DAYS = [1, 3, 7, 14, 30];

  const DEFAULT_SETTINGS = {
    apiKey: '',
    model: 'gemini-2.5-flash',
    timerEnabled: true,
    timerSeconds: 20,
    dailyGoal: 5,
    soundEnabled: true,
    darkMode: 'auto', // 'light' | 'dark' | 'auto'
    difficulty: '600',
    category: 'all',
    prefetchEnabled: true
  };

  const QUESTION_RESPONSE_SCHEMA = {
    type: 'OBJECT',
    properties: {
      question: { type: 'STRING' },
      choices: {
        type: 'ARRAY',
        items: { type: 'STRING' }
      },
      answer: { type: 'INTEGER' },
      category: { type: 'STRING' },
      difficulty: { type: 'STRING' },
      corePoint: { type: 'STRING' },
      structure: { type: 'STRING' },
      choiceExplanations: {
        type: 'ARRAY',
        items: { type: 'STRING' }
      },
      translation: { type: 'STRING' },
      vocabulary: {
        type: 'ARRAY',
        items: {
          type: 'OBJECT',
          properties: {
            word: { type: 'STRING' },
            pos: { type: 'STRING' },
            meaning: { type: 'STRING' }
          },
          required: ['word', 'pos', 'meaning']
        }
      }
    },
    required: [
      'question',
      'choices',
      'answer',
      'category',
      'difficulty',
      'corePoint',
      'structure',
      'choiceExplanations',
      'translation',
      'vocabulary'
    ]
  };

  function buildQuestionPrompt(options) {
    const categoryNames = CATEGORIES.map(function (c) { return c.id; }).join('、');
    const diffObj = DIFFICULTIES.find(function (d) { return d.id === options.difficulty; }) || DIFFICULTIES[2];

    let categoryDirective = '次のカテゴリ一覧からバランスよく1つ選んで出題してください: ' + categoryNames;
    if (options.targetCategory && options.targetCategory !== 'all') {
      categoryDirective = '出題カテゴリは必ず「' + options.targetCategory + '」にしてください。';
    } else if (options.weakCategories && options.weakCategories.length > 0) {
      categoryDirective = '学習者の苦手克服のため、次の苦手カテゴリの中から1つ選んで重点的に出題してください: ' + options.weakCategories.join('、');
    }

    let avoidBlock = '';
    if (options.recentQuestions && options.recentQuestions.length > 0) {
      avoidBlock = '\n【重複回避】以下の直近出題文と似た題材・正解単語・文構造は避け、まったく新しいビジネスシーン（会議、人事、物流、マーケティング、IT、出張、契約、施設管理、顧客対応など）で作成してください:\n'
        + options.recentQuestions.map(function (q, idx) { return (idx + 1) + '. ' + q; }).join('\n');
    }

    return [
      'あなたはTOEIC L&Rテスト対策のトップ講師です。本番のPart 5（短文穴埋め問題）と完全に同品質のオリジナル問題を1問作成し、学習者が「腑に落ちる」丁寧な解説をJSONのみで返してください。',
      '',
      '【出題条件】',
      '- 難易度: ' + diffObj.promptDesc,
      '- カテゴリ指示: ' + categoryDirective,
      '- 英文中の空欄は必ず半角アンダースコア7個「_______」を1か所だけ入れること。',
      '- 選択肢は必ず4つ（choices配列の長さ4）。先頭に"(A) "などのラベルは付けず、語句そのものだけを入れること。',
      '- 正解は厳密に1つだけ成立するように厳密に文法・意味チェックを行うこと（複数正解や不自然な英文は厳禁）。',
      '- 正解インデックス answer は 0, 1, 2, 3 のいずれか（0=A, 1=B, 2=C, 3=D）とし、毎回偏らないようランダムに配置すること。',
      '- category は必ず次のいずれかの文字列と完全一致させること: ' + categoryNames,
      '- difficulty は必ず "400", "600", "730", "860" のいずれかの文字列にすること。',
      '',
      '【解説の品質基準（日本語でわかりやすく）】',
      '- corePoint: 「3秒でわかる核心」。空欄の前後など、本番で一撃で見抜く決め手を1〜2文で端的に書く。',
      '- structure: 「文構造（SVOC）」。英文をスラッシュや [S] [V] [O] [C] (M) などで分解し、どこがどこを修飾しているか一目でわかるように示す。',
      '- choiceExplanations: 必ず長さ4の配列（インデックス0〜3がA〜Dに対応）。正解の選択肢は「正解の理由」、不正解の3つは「なぜダメか（品詞違い・意味不成立・後ろの形が合わない等）」を各1〜2行で具体的に明記する。先頭に(A)等のラベルは不要。',
      '- translation: 自然で正確な日本語全訳。',
      '- vocabulary: 問題文・選択肢に出てきたTOEIC頻出語句を3〜5個ピックアップし、word（見出し語）, pos（品詞例: 動詞/名詞/形容詞/副詞/前置詞/熟語）, meaning（簡潔な日本語訳）を配列で返す。',
      avoidBlock,
      '',
      '必ず有効なJSONオブジェクトのみを出力してください。Markdownのコードブロックや前置きは不要です。'
    ].join('\n');
  }

  function buildFollowUpSystemContext(questionObj, userAnswerIndex) {
    const labels = ['A', 'B', 'C', 'D'];
    const choiceLines = questionObj.choices.map(function (c, i) {
      const exp = (questionObj.choiceExplanations && questionObj.choiceExplanations[i]) || '';
      return '(' + labels[i] + ') ' + c + (i === questionObj.answer ? ' [正解]' : '') + ' — ' + exp;
    }).join('\n');

    const userPickText = (typeof userAnswerIndex === 'number' && userAnswerIndex >= 0 && userAnswerIndex < 4)
      ? '(' + labels[userAnswerIndex] + ') ' + questionObj.choices[userAnswerIndex]
      : '時間切れ / 未解答';

    return [
      'あなたは親切で論理的なTOEIC Part 5専門の英語講師です。',
      '以下の問題と解説について、学習者からの「ここがモヤる」という追加質問に、簡潔・明快・丁寧に日本語で答えてください。',
      '回答はスマホで読みやすいよう長くなりすぎず（200〜400字程度目安）、結論を先に書いてください。',
      '',
      '--- 問題情報 ---',
      '問題文: ' + questionObj.question,
      'カテゴリ: ' + questionObj.category + ' / 難易度目安: ' + questionObj.difficulty + '点',
      '選択肢と解説:\n' + choiceLines,
      '学習者の解答: ' + userPickText,
      '3秒でわかる核心: ' + questionObj.corePoint,
      '文構造: ' + questionObj.structure,
      '全訳: ' + questionObj.translation
    ].join('\n');
  }

  global.AppConfig = {
    STORAGE_KEY: STORAGE_KEY,
    CATEGORIES: CATEGORIES,
    DIFFICULTIES: DIFFICULTIES,
    MODEL_PRESETS: MODEL_PRESETS,
    REVIEW_INTERVAL_DAYS: REVIEW_INTERVAL_DAYS,
    DEFAULT_SETTINGS: DEFAULT_SETTINGS,
    QUESTION_RESPONSE_SCHEMA: QUESTION_RESPONSE_SCHEMA,
    buildQuestionPrompt: buildQuestionPrompt,
    buildFollowUpSystemContext: buildFollowUpSystemContext
  };
})(window);
