(function (global) {
  'use strict';

  const Storage = global.AppStorage;
  const API = global.AppAPI;

  // --- Lightweight Web Audio API Sound Effects ---
  let audioCtx = null;

  function getAudioContext() {
    if (!audioCtx) {
      const Ctx = global.AudioContext || global.webkitAudioContext;
      if (Ctx) audioCtx = new Ctx();
    }
    if (audioCtx && audioCtx.state === 'suspended') {
      audioCtx.resume().catch(function () {});
    }
    return audioCtx;
  }

  function playTone(freq, startOffset, duration, type, gainValue) {
    const ctx = getAudioContext();
    if (!ctx) return;
    const now = ctx.currentTime + startOffset;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type || 'sine';
    osc.frequency.setValueAtTime(freq, now);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(gainValue || 0.12, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  function playSound(kind) {
    const settings = Storage.getSettings();
    if (!settings.soundEnabled) return;
    try {
      if (kind === 'correct') {
        playTone(587.33, 0, 0.14, 'triangle', 0.12);   // D5
        playTone(880.0, 0.09, 0.22, 'triangle', 0.13); // A5
      } else if (kind === 'streak') {
        playTone(523.25, 0, 0.12, 'triangle', 0.12);   // C5
        playTone(659.25, 0.08, 0.12, 'triangle', 0.12); // E5
        playTone(783.99, 0.16, 0.14, 'triangle', 0.13); // G5
        playTone(1046.5, 0.24, 0.28, 'triangle', 0.14); // C6
      } else if (kind === 'wrong') {
        playTone(240, 0, 0.16, 'sine', 0.11);
        playTone(185, 0.12, 0.24, 'sine', 0.11);
      }
    } catch (e) {
      // Ignore audio errors on restricted devices
    }
  }

  // --- Quiz Session State ---
  const session = {
    mode: 'normal', // 'normal' | 'weak' | 'review-due' | 'review-all' | 'review-single'
    difficulty: '600',
    targetCategory: 'all',
    weakCategories: [],
    reviewQueue: [],
    currentQuestion: null,
    currentReviewItem: null,
    answered: false,
    userAnswerIndex: null,
    isCorrect: false,
    timedOut: false,
    questionStartedAt: 0,
    elapsedMs: 0,
    sessionAnsweredCount: 0,
    correctStreak: 0,
    chatHistory: [],
    isLoading: false,
    timerIntervalId: null,
    timerLimitMs: 20000
  };

  let callbacks = {
    onLoading: null,
    onError: null,
    onQuestionReady: null,
    onTimerTick: null,
    onAnswered: null,
    onReviewFinished: null
  };

  function setCallbacks(cbs) {
    callbacks = Object.assign({}, callbacks, cbs || {});
  }

  function stopTimer() {
    if (session.timerIntervalId) {
      clearInterval(session.timerIntervalId);
      session.timerIntervalId = null;
    }
  }

  function startTimer() {
    stopTimer();
    const settings = Storage.getSettings();
    session.questionStartedAt = Date.now();
    session.timerLimitMs = (Number(settings.timerSeconds) || 20) * 1000;

    if (!settings.timerEnabled) {
      if (callbacks.onTimerTick) {
        callbacks.onTimerTick({ enabled: false, remainingMs: 0, limitMs: session.timerLimitMs, ratio: 1 });
      }
      return;
    }

    const tick = function () {
      if (session.answered) {
        stopTimer();
        return;
      }
      const elapsed = Date.now() - session.questionStartedAt;
      const remaining = Math.max(0, session.timerLimitMs - elapsed);
      const ratio = Math.max(0, Math.min(1, remaining / session.timerLimitMs));
      if (callbacks.onTimerTick) {
        callbacks.onTimerTick({
          enabled: true,
          remainingMs: remaining,
          limitMs: session.timerLimitMs,
          ratio: ratio
        });
      }
      if (remaining <= 0) {
        stopTimer();
        submitAnswer(-1, true);
      }
    };

    tick();
    session.timerIntervalId = setInterval(tick, 100);
  }

  function getApiParams() {
    return {
      mode: session.mode,
      difficulty: session.difficulty,
      targetCategory: session.targetCategory,
      weakCategories: session.weakCategories
    };
  }

  function startSession(options) {
    stopTimer();
    const settings = Storage.getSettings();
    session.mode = options.mode || 'normal';
    session.difficulty = options.difficulty || settings.difficulty || '600';
    session.targetCategory = options.targetCategory || settings.category || 'all';
    session.weakCategories = [];
    session.reviewQueue = [];
    session.sessionAnsweredCount = 0;
    session.correctStreak = 0;
    session.currentQuestion = null;
    session.currentReviewItem = null;
    session.answered = false;
    session.chatHistory = [];

    if (session.mode === 'weak') {
      session.targetCategory = 'all';
      session.weakCategories = Storage.getWeakCategories(3);
    } else if (session.mode === 'review-due') {
      session.reviewQueue = Storage.getDueReviewItems().slice();
    } else if (session.mode === 'review-all') {
      session.reviewQueue = Storage.getAllReviewItems().slice();
    } else if (session.mode === 'review-single' && options.reviewItem) {
      session.reviewQueue = [options.reviewItem];
    }

    return loadNextQuestion();
  }

  async function loadNextQuestion() {
    stopTimer();
    session.answered = false;
    session.userAnswerIndex = null;
    session.isCorrect = false;
    session.timedOut = false;
    session.elapsedMs = 0;
    session.chatHistory = [];
    session.currentReviewItem = null;

    // Review modes: pull locally from stored questions (instant, offline-ready!)
    if (session.mode.indexOf('review') === 0) {
      if (session.reviewQueue.length === 0) {
        if (callbacks.onReviewFinished) {
          callbacks.onReviewFinished({
            mode: session.mode,
            answeredCount: session.sessionAnsweredCount
          });
        }
        return;
      }
      const nextReview = session.reviewQueue.shift();
      session.currentReviewItem = nextReview;
      session.currentQuestion = Object.assign({}, nextReview.questionData, { id: nextReview.id });
      if (callbacks.onQuestionReady) {
        callbacks.onQuestionReady({
          question: session.currentQuestion,
          reviewItem: nextReview,
          fromPrefetch: true,
          session: getSessionSnapshot()
        });
      }
      startTimer();
      return;
    }

    // API auto-generation modes ('normal' or 'weak')
    if (session.mode === 'weak') {
      // Refresh weak categories dynamically as user answers
      session.weakCategories = Storage.getWeakCategories(3);
    }

    session.isLoading = true;
    if (callbacks.onLoading) {
      callbacks.onLoading(session.mode === 'weak'
        ? '苦手カテゴリに特化した問題をAIが生成中...'
        : 'AIがTOEIC Part 5の問題を作成中...');
    }

    try {
      const result = await API.getNextGeneratedQuestion(getApiParams());
      session.isLoading = false;
      session.currentQuestion = result.question;
      if (callbacks.onQuestionReady) {
        callbacks.onQuestionReady({
          question: session.currentQuestion,
          reviewItem: null,
          fromPrefetch: result.fromPrefetch,
          session: getSessionSnapshot()
        });
      }
      startTimer();
    } catch (err) {
      session.isLoading = false;
      if (callbacks.onError) {
        callbacks.onError(err);
      }
    }
  }

  function submitAnswer(choiceIndex, isTimeout) {
    if (session.answered || !session.currentQuestion) return null;
    stopTimer();

    const now = Date.now();
    session.answered = true;
    session.timedOut = !!isTimeout;
    session.userAnswerIndex = isTimeout ? -1 : Number(choiceIndex);
    session.elapsedMs = Math.max(100, now - session.questionStartedAt);
    session.isCorrect = !isTimeout && (session.userAnswerIndex === session.currentQuestion.answer);
    session.sessionAnsweredCount += 1;

    if (session.isCorrect) {
      session.correctStreak += 1;
      if (session.correctStreak > 0 && session.correctStreak % 5 === 0) {
        playSound('streak');
      } else {
        playSound('correct');
      }
    } else {
      session.correctStreak = 0;
      playSound('wrong');
    }

    const isReviewMode = session.mode.indexOf('review') === 0;
    const recordRes = Storage.recordAnswer(
      session.currentQuestion,
      session.userAnswerIndex,
      session.isCorrect,
      session.elapsedMs,
      { isReviewMode: isReviewMode }
    );

    const payload = {
      question: session.currentQuestion,
      userAnswerIndex: session.userAnswerIndex,
      isCorrect: session.isCorrect,
      timedOut: session.timedOut,
      elapsedMs: session.elapsedMs,
      reviewUpdateInfo: recordRes.reviewUpdateInfo,
      inReviewList: Storage.isInReviewList(session.currentQuestion.id),
      session: getSessionSnapshot()
    };

    if (callbacks.onAnswered) {
      callbacks.onAnswered(payload);
    }

    // Ensure background prefetch stays topped up after answering
    if (!isReviewMode) {
      API.triggerPrefetch(getApiParams());
    }

    return payload;
  }

  function toggleUnsureReview() {
    if (!session.currentQuestion) return { inReviewList: false };
    const q = session.currentQuestion;
    const currentlyIn = Storage.isInReviewList(q.id);
    if (currentlyIn) {
      Storage.removeReviewItem(q.id);
      return { inReviewList: false, message: '復習リストから外しました' };
    }
    Storage.addOrResetReviewItem(q, 'unsure');
    return { inReviewList: true, message: '「自信なし」として復習リストに追加しました（1日後に復習）' };
  }

  async function sendFollowUpChat(userText) {
    if (!session.currentQuestion) {
      throw new Error('対象の問題がありません。');
    }
    const trimmed = String(userText || '').trim();
    if (!trimmed) {
      throw new Error('質問を入力してください。');
    }

    const reply = await API.askFollowUpQuestion(
      session.currentQuestion,
      session.userAnswerIndex,
      session.chatHistory,
      trimmed
    );

    session.chatHistory.push({ role: 'user', text: trimmed });
    session.chatHistory.push({ role: 'model', text: reply });
    return reply;
  }

  function getSessionSnapshot() {
    return {
      mode: session.mode,
      difficulty: session.difficulty,
      targetCategory: session.targetCategory,
      weakCategories: session.weakCategories.slice(),
      answered: session.answered,
      sessionAnsweredCount: session.sessionAnsweredCount,
      correctStreak: session.correctStreak,
      remainingReviewCount: session.reviewQueue.length
    };
  }

  global.AppQuiz = {
    setCallbacks: setCallbacks,
    startSession: startSession,
    loadNextQuestion: loadNextQuestion,
    submitAnswer: submitAnswer,
    stopTimer: stopTimer,
    toggleUnsureReview: toggleUnsureReview,
    sendFollowUpChat: sendFollowUpChat,
    getSessionSnapshot: getSessionSnapshot
  };
})(window);
