(function (global) {
  'use strict';

  const Config = global.AppConfig;
  const Storage = global.AppStorage;

  const MAX_QUEUE_SIZE = 2;
  let prefetchQueue = []; // [{ signature, question }]
  let activeSignature = '';
  let isPrefetching = false;
  let prefetchStatusListeners = [];

  function onPrefetchStatusChange(cb) {
    if (typeof cb === 'function') {
      prefetchStatusListeners.push(cb);
    }
  }

  function notifyPrefetchStatus() {
    const info = {
      queuedCount: prefetchQueue.filter(function (item) { return item.signature === activeSignature; }).length,
      isPrefetching: isPrefetching
    };
    prefetchStatusListeners.forEach(function (cb) {
      try { cb(info); } catch (e) { console.error(e); }
    });
  }

  function buildSignature(params) {
    const mode = params.mode || 'normal';
    const difficulty = params.difficulty || '600';
    const category = params.targetCategory || 'all';
    const weakKey = Array.isArray(params.weakCategories) ? params.weakCategories.join(',') : '';
    return [mode, difficulty, category, weakKey].join('|');
  }

  function clearPrefetchQueue() {
    prefetchQueue = [];
    notifyPrefetchStatus();
  }

  function extractJsonText(rawText) {
    if (!rawText || typeof rawText !== 'string') {
      throw new Error('AIからの応答が空でした。');
    }
    let cleaned = rawText.trim();
    // Strip markdown code fences if present
    cleaned = cleaned.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '').trim();
    const firstBrace = cleaned.indexOf('{');
    const lastBrace = cleaned.lastIndexOf('}');
    if (firstBrace !== -1 && lastBrace !== -1 && lastBrace > firstBrace) {
      cleaned = cleaned.slice(firstBrace, lastBrace + 1);
    }
    return cleaned;
  }

  function validateAndNormalizeQuestion(obj) {
    if (!obj || typeof obj !== 'object') {
      throw new Error('JSON形式が不正です。');
    }
    if (typeof obj.question !== 'string' || obj.question.trim().length < 10) {
      throw new Error('問題文が正しく生成されませんでした。');
    }
    if (!Array.isArray(obj.choices) || obj.choices.length !== 4) {
      throw new Error('選択肢が4つ揃っていません。');
    }
    const answerIdx = Number(obj.answer);
    if (!Number.isInteger(answerIdx) || answerIdx < 0 || answerIdx > 3) {
      throw new Error('正解インデックスが不正です。');
    }
    if (!Array.isArray(obj.choiceExplanations) || obj.choiceExplanations.length !== 4) {
      throw new Error('4選択肢の解説が揃っていません。');
    }

    const cleanedChoices = obj.choices.map(function (c) {
      return String(c || '').replace(/^\(?[A-D]\)?[\.\s:：]+/i, '').trim();
    });

    const cleanedExps = obj.choiceExplanations.map(function (e) {
      return String(e || '').replace(/^\(?[A-D]\)?[\.\s:：]+/i, '').trim();
    });

    const normalizedVocab = Array.isArray(obj.vocabulary)
      ? obj.vocabulary.filter(function (v) { return v && v.word; }).map(function (v) {
          return {
            word: String(v.word).trim(),
            pos: String(v.pos || '語句').trim(),
            meaning: String(v.meaning || '').trim()
          };
        })
      : [];

    // Ensure blank marker exists
    let qText = obj.question.trim();
    if (!qText.includes('___')) {
      qText = qText.replace(/\[\s*\]|\(\s*\)|_{2,}/, '_______');
    }

    const normalized = {
      question: qText,
      choices: cleanedChoices,
      answer: answerIdx,
      category: String(obj.category || '語彙').trim(),
      difficulty: String(obj.difficulty || '600').replace(/[^0-9]/g, '') || '600',
      corePoint: String(obj.corePoint || '空欄前後の品詞と文脈から判断します。').trim(),
      structure: String(obj.structure || '').trim(),
      choiceExplanations: cleanedExps,
      translation: String(obj.translation || '').trim(),
      vocabulary: normalizedVocab,
      generatedAt: Date.now()
    };
    normalized.id = Storage.generateQuestionId(normalized);
    return normalized;
  }

  async function callGeminiRaw(payload) {
    const settings = Storage.getSettings();
    const apiKey = (settings.apiKey || '').trim();
    const model = (settings.model || 'gemini-2.5-flash').trim();

    if (!apiKey) {
      const err = new Error('Gemini APIキーが未設定です。設定画面からAPIキーを登録してください。');
      err.code = 'NO_API_KEY';
      throw err;
    }

    const url = 'https://generativelanguage.googleapis.com/v1beta/models/'
      + encodeURIComponent(model)
      + ':generateContent?key='
      + encodeURIComponent(apiKey);

    let response;
    try {
      response = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
    } catch (networkErr) {
      throw new Error('通信エラーが発生しました。インターネット接続を確認してください。');
    }

    let data = null;
    try {
      data = await response.json();
    } catch (e) {
      data = null;
    }

    if (!response.ok) {
      const apiMsg = data && data.error && data.error.message ? data.error.message : ('HTTP ' + response.status);
      if (response.status === 400 || response.status === 401 || response.status === 403) {
        throw new Error('APIキーまたはモデル設定に問題があります: ' + apiMsg);
      }
      if (response.status === 429) {
        throw new Error('APIの利用上限（レート制限）に達しました。少し待ってから再試行してください。');
      }
      throw new Error('Gemini APIエラー: ' + apiMsg);
    }

    const candidate = data && data.candidates && data.candidates[0];
    const parts = candidate && candidate.content && candidate.content.parts;
    if (!parts || !parts.length) {
      throw new Error('AIから回答テキストが返却されませんでした。');
    }
    return parts.map(function (p) { return p.text || ''; }).join('');
  }

  async function generateQuestionFromApi(params, extraAvoidSnippets) {
    const recent = Storage.getRecentQuestionSnippets(6).concat(extraAvoidSnippets || []);
    const prompt = Config.buildQuestionPrompt({
      difficulty: params.difficulty,
      targetCategory: params.targetCategory,
      weakCategories: params.weakCategories,
      recentQuestions: recent.slice(0, 10)
    });

    const maxRetries = 2;
    let lastError = null;

    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        const useSchema = attempt < 2; // On final retry, drop strict schema in case custom model rejects it
        const generationConfig = {
          temperature: 0.85,
          responseMimeType: 'application/json'
        };
        if (useSchema) {
          generationConfig.responseSchema = Config.QUESTION_RESPONSE_SCHEMA;
        }

        const rawText = await callGeminiRaw({
          contents: [{ role: 'user', parts: [{ text: prompt }] }],
          generationConfig: generationConfig
        });

        const jsonStr = extractJsonText(rawText);
        const parsed = JSON.parse(jsonStr);
        return validateAndNormalizeQuestion(parsed);
      } catch (err) {
        lastError = err;
        // Do not retry auth or missing key errors
        if (err.code === 'NO_API_KEY' || (err.message && err.message.indexOf('APIキー') !== -1)) {
          throw err;
        }
        if (attempt < maxRetries) {
          await new Promise(function (resolve) { setTimeout(resolve, 600); });
        }
      }
    }

    throw lastError || new Error('問題の生成に失敗しました。もう一度お試しください。');
  }

  function getQueuedSnippets() {
    return prefetchQueue.map(function (item) {
      return (item.question && item.question.question || '').slice(0, 70);
    });
  }

  async function triggerPrefetch(params) {
    const settings = Storage.getSettings();
    if (!settings.prefetchEnabled || !settings.apiKey) return;

    const sig = buildSignature(params);
    activeSignature = sig;

    // Purge stale items from different mode/filters
    prefetchQueue = prefetchQueue.filter(function (item) { return item.signature === sig; });
    notifyPrefetchStatus();

    if (isPrefetching) return;
    if (prefetchQueue.length >= MAX_QUEUE_SIZE) return;

    isPrefetching = true;
    notifyPrefetchStatus();

    try {
      while (prefetchQueue.length < MAX_QUEUE_SIZE && activeSignature === sig) {
        const q = await generateQuestionFromApi(params, getQueuedSnippets());
        if (activeSignature !== sig) break;
        prefetchQueue.push({ signature: sig, question: q });
        notifyPrefetchStatus();
      }
    } catch (err) {
      // Prefetch errors fail silently so active study isn't interrupted
      console.warn('Prefetch skipped:', err.message);
    } finally {
      isPrefetching = false;
      notifyPrefetchStatus();
    }
  }

  async function getNextGeneratedQuestion(params) {
    const sig = buildSignature(params);
    if (activeSignature !== sig) {
      activeSignature = sig;
      prefetchQueue = prefetchQueue.filter(function (item) { return item.signature === sig; });
    }

    // Pop from prefetch queue if ready
    const matchIndex = prefetchQueue.findIndex(function (item) { return item.signature === sig; });
    if (matchIndex !== -1) {
      const hit = prefetchQueue.splice(matchIndex, 1)[0];
      notifyPrefetchStatus();
      // Immediately refill queue in background
      triggerPrefetch(params);
      return { question: hit.question, fromPrefetch: true };
    }

    // Otherwise fetch directly now, then start prefetching subsequent ones
    const question = await generateQuestionFromApi(params, getQueuedSnippets());
    triggerPrefetch(params);
    return { question: question, fromPrefetch: false };
  }

  async function askFollowUpQuestion(questionObj, userAnswerIndex, chatHistory, userMessage) {
    const contextText = Config.buildFollowUpSystemContext(questionObj, userAnswerIndex);
    const contents = [
      { role: 'user', parts: [{ text: contextText + '\n\n準備ができたら学習者の質問に答えてください。' }] },
      { role: 'model', parts: [{ text: '承知しました。この問題について気になる点があれば何でも聞いてください。' }] }
    ];

    (chatHistory || []).forEach(function (msg) {
      contents.push({
        role: msg.role === 'user' ? 'user' : 'model',
        parts: [{ text: msg.text }]
      });
    });

    contents.push({
      role: 'user',
      parts: [{ text: userMessage }]
    });

    const reply = await callGeminiRaw({
      contents: contents,
      generationConfig: {
        temperature: 0.4,
        maxOutputTokens: 700
      }
    });

    return reply.trim();
  }

  async function testConnection() {
    const reply = await callGeminiRaw({
      contents: [{ role: 'user', parts: [{ text: 'Respond with only the word OK.' }] }],
      generationConfig: { temperature: 0, maxOutputTokens: 16 }
    });
    return reply && reply.length > 0;
  }

  global.AppAPI = {
    getNextGeneratedQuestion: getNextGeneratedQuestion,
    triggerPrefetch: triggerPrefetch,
    clearPrefetchQueue: clearPrefetchQueue,
    onPrefetchStatusChange: onPrefetchStatusChange,
    askFollowUpQuestion: askFollowUpQuestion,
    testConnection: testConnection
  };
})(window);
