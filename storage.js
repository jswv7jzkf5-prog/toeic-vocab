(function (global) {
  'use strict';

  const Config = global.AppConfig;

  function getLocalDateKey(dateInput) {
    const d = dateInput ? new Date(dateInput) : new Date();
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return y + '-' + m + '-' + day;
  }

  function addDaysMs(baseTimestamp, days) {
    return baseTimestamp + days * 24 * 60 * 60 * 1000;
  }

  function createEmptyState() {
    return {
      version: 1,
      settings: Object.assign({}, Config.DEFAULT_SETTINGS),
      stats: {
        totalAttempts: 0,
        totalCorrect: 0,
        totalTimeMs: 0,
        bestStreak: 0,
        categories: {}
      },
      dailyLog: {}, // { 'YYYY-MM-DD': { attempts: n, correct: n, goal: n } }
      reviewList: [], // Array of review items
      history: [] // Recent 100 answered logs
    };
  }

  let state = null;

  function load() {
    const base = createEmptyState();
    try {
      const raw = global.localStorage.getItem(Config.STORAGE_KEY);
      if (!raw) {
        state = base;
        return state;
      }
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== 'object') {
        state = base;
        return state;
      }
      state = {
        version: 1,
        settings: Object.assign({}, Config.DEFAULT_SETTINGS, parsed.settings || {}),
        stats: Object.assign({}, base.stats, parsed.stats || {}, {
          categories: Object.assign({}, (parsed.stats && parsed.stats.categories) || {})
        }),
        dailyLog: Object.assign({}, parsed.dailyLog || {}),
        reviewList: Array.isArray(parsed.reviewList) ? parsed.reviewList : [],
        history: Array.isArray(parsed.history) ? parsed.history : []
      };
    } catch (e) {
      console.error('Failed to load state from localStorage:', e);
      state = base;
    }
    return state;
  }

  function save() {
    if (!state) return;
    try {
      global.localStorage.setItem(Config.STORAGE_KEY, JSON.stringify(state));
    } catch (e) {
      console.error('Failed to save state to localStorage:', e);
    }
  }

  function getState() {
    if (!state) load();
    return state;
  }

  function getSettings() {
    return getState().settings;
  }

  function updateSettings(partial) {
    const s = getState();
    s.settings = Object.assign({}, s.settings, partial);
    save();
    return s.settings;
  }

  function generateQuestionId(q) {
    const str = (q.question || '') + '|' + (Array.isArray(q.choices) ? q.choices.join('|') : '');
    let hash = 0;
    for (let i = 0; i < str.length; i++) {
      hash = ((hash << 5) - hash) + str.charCodeAt(i);
      hash |= 0;
    }
    return 'q_' + Math.abs(hash).toString(36) + '_' + str.length;
  }

  function recordAnswer(questionObj, userAnswerIndex, isCorrect, elapsedMs, options) {
    const s = getState();
    const now = Date.now();
    const todayKey = getLocalDateKey(now);
    const cat = questionObj.category || '語彙';
    const safeElapsed = Math.max(0, Math.min(elapsedMs || 0, 300000));

    // 1. Overall stats
    s.stats.totalAttempts += 1;
    if (isCorrect) s.stats.totalCorrect += 1;
    s.stats.totalTimeMs += safeElapsed;

    // 2. Category stats
    if (!s.stats.categories[cat]) {
      s.stats.categories[cat] = { attempts: 0, correct: 0, totalTimeMs: 0 };
    }
    s.stats.categories[cat].attempts += 1;
    if (isCorrect) s.stats.categories[cat].correct += 1;
    s.stats.categories[cat].totalTimeMs += safeElapsed;

    // 3. Daily log
    if (!s.dailyLog[todayKey]) {
      s.dailyLog[todayKey] = {
        attempts: 0,
        correct: 0,
        goal: s.settings.dailyGoal || 5
      };
    }
    s.dailyLog[todayKey].attempts += 1;
    if (isCorrect) s.dailyLog[todayKey].correct += 1;
    s.dailyLog[todayKey].goal = s.settings.dailyGoal || 5;

    // Update best streak
    const currentStreak = getStreakDays();
    if (currentStreak > (s.stats.bestStreak || 0)) {
      s.stats.bestStreak = currentStreak;
    }

    // 4. History (keep latest 100)
    const qId = questionObj.id || generateQuestionId(questionObj);
    questionObj.id = qId;
    s.history.unshift({
      id: qId,
      timestamp: now,
      category: cat,
      difficulty: String(questionObj.difficulty || '600'),
      isCorrect: !!isCorrect,
      elapsedMs: safeElapsed,
      questionSnippet: (questionObj.question || '').slice(0, 70)
    });
    if (s.history.length > 100) {
      s.history = s.history.slice(0, 100);
    }

    // 5. Review list & forgetting curve handling
    const isReviewSession = !!(options && options.isReviewMode);
    let reviewUpdateInfo = null;

    if (!isCorrect) {
      reviewUpdateInfo = addOrResetReviewItem(questionObj, 'wrong', now);
    } else if (isReviewSession) {
      reviewUpdateInfo = advanceReviewItem(qId, now);
    }

    save();
    return {
      questionId: qId,
      reviewUpdateInfo: reviewUpdateInfo
    };
  }

  function addOrResetReviewItem(questionObj, reason, timestamp) {
    const s = getState();
    const now = timestamp || Date.now();
    const qId = questionObj.id || generateQuestionId(questionObj);
    questionObj.id = qId;

    const intervalDays = Config.REVIEW_INTERVAL_DAYS[0]; // 1 day
    const existing = s.reviewList.find(function (item) { return item.id === qId; });

    if (existing) {
      existing.stage = 0;
      existing.reason = reason || existing.reason;
      existing.lastReviewedAt = now;
      existing.nextReviewAt = addDaysMs(now, intervalDays);
      existing.missCount = (existing.missCount || 0) + (reason === 'wrong' ? 1 : 0);
      existing.questionData = Object.assign({}, questionObj);
      save();
      return { action: 'reset', item: existing, nextDays: intervalDays };
    }

    const newItem = {
      id: qId,
      addedAt: now,
      lastReviewedAt: now,
      nextReviewAt: addDaysMs(now, intervalDays),
      stage: 0,
      reason: reason || 'wrong', // 'wrong' | 'unsure'
      missCount: reason === 'wrong' ? 1 : 0,
      questionData: Object.assign({}, questionObj)
    };
    s.reviewList.unshift(newItem);
    save();
    return { action: 'added', item: newItem, nextDays: intervalDays };
  }

  function advanceReviewItem(qId, timestamp) {
    const s = getState();
    const now = timestamp || Date.now();
    const existing = s.reviewList.find(function (item) { return item.id === qId; });
    if (!existing) return null;

    const nextStage = (existing.stage || 0) + 1;
    const maxStage = Config.REVIEW_INTERVAL_DAYS.length;

    if (nextStage >= maxStage) {
      // Mastered! Keep at max stage with 30 days or graduate
      existing.stage = maxStage;
      existing.lastReviewedAt = now;
      existing.nextReviewAt = addDaysMs(now, Config.REVIEW_INTERVAL_DAYS[maxStage - 1]);
      existing.mastered = true;
      save();
      return { action: 'mastered', item: existing, nextDays: Config.REVIEW_INTERVAL_DAYS[maxStage - 1] };
    }

    const nextDays = Config.REVIEW_INTERVAL_DAYS[nextStage];
    existing.stage = nextStage;
    existing.lastReviewedAt = now;
    existing.nextReviewAt = addDaysMs(now, nextDays);
    existing.mastered = false;
    save();
    return { action: 'advanced', item: existing, nextDays: nextDays };
  }

  function removeReviewItem(qId) {
    const s = getState();
    const before = s.reviewList.length;
    s.reviewList = s.reviewList.filter(function (item) { return item.id !== qId; });
    if (s.reviewList.length !== before) {
      save();
      return true;
    }
    return false;
  }

  function isInReviewList(qId) {
    const s = getState();
    return s.reviewList.some(function (item) { return item.id === qId; });
  }

  function getDueReviewItems() {
    const s = getState();
    const now = Date.now();
    return s.reviewList
      .filter(function (item) { return item.nextReviewAt <= now; })
      .sort(function (a, b) { return a.nextReviewAt - b.nextReviewAt; });
  }

  function getAllReviewItems() {
    const s = getState();
    return s.reviewList.slice().sort(function (a, b) {
      return a.nextReviewAt - b.nextReviewAt;
    });
  }

  function getTodayProgress() {
    const s = getState();
    const todayKey = getLocalDateKey();
    const entry = s.dailyLog[todayKey] || { attempts: 0, correct: 0, goal: s.settings.dailyGoal || 5 };
    const goal = s.settings.dailyGoal || 5;
    return {
      dateKey: todayKey,
      attempts: entry.attempts || 0,
      correct: entry.correct || 0,
      goal: goal,
      achieved: (entry.attempts || 0) >= goal,
      percent: Math.min(100, Math.round(((entry.attempts || 0) / Math.max(1, goal)) * 100))
    };
  }

  function getStreakDays() {
    const s = getState();
    const today = new Date();
    today.setHours(0, 0, 0, 0);

    let streak = 0;
    const todayKey = getLocalDateKey(today);
    const todayEntry = s.dailyLog[todayKey];
    const startOffset = (todayEntry && todayEntry.attempts > 0) ? 0 : 1;

    for (let i = startOffset; i < 3650; i++) {
      const d = new Date(today.getTime() - i * 24 * 60 * 60 * 1000);
      const key = getLocalDateKey(d);
      const entry = s.dailyLog[key];
      if (entry && entry.attempts > 0) {
        streak += 1;
      } else {
        break;
      }
    }
    return streak;
  }

  function getCalendarDays(numDays) {
    const s = getState();
    const days = numDays || 28;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const result = [];

    for (let i = days - 1; i >= 0; i--) {
      const d = new Date(today.getTime() - i * 24 * 60 * 60 * 1000);
      const key = getLocalDateKey(d);
      const entry = s.dailyLog[key] || null;
      const goal = (entry && entry.goal) || s.settings.dailyGoal || 5;
      const attempts = entry ? (entry.attempts || 0) : 0;
      let status = 'none';
      if (attempts >= goal) {
        status = 'goal';
      } else if (attempts > 0) {
        status = 'partial';
      }
      result.push({
        dateKey: key,
        dayNum: d.getDate(),
        weekday: d.getDay(),
        isToday: i === 0,
        attempts: attempts,
        correct: entry ? (entry.correct || 0) : 0,
        goal: goal,
        status: status
      });
    }
    return result;
  }

  function getCategoryAnalysis() {
    const s = getState();
    const rows = Config.CATEGORIES.map(function (cat) {
      const data = s.stats.categories[cat.id] || { attempts: 0, correct: 0, totalTimeMs: 0 };
      const accuracy = data.attempts > 0 ? Math.round((data.correct / data.attempts) * 100) : null;
      const avgSec = data.attempts > 0 ? +(data.totalTimeMs / data.attempts / 1000).toFixed(1) : null;
      return {
        id: cat.id,
        label: cat.label,
        desc: cat.desc,
        attempts: data.attempts,
        correct: data.correct,
        accuracy: accuracy,
        avgSec: avgSec
      };
    });

    // Include any custom categories generated by AI that aren't in predefined list
    Object.keys(s.stats.categories).forEach(function (catKey) {
      const exists = rows.some(function (r) { return r.id === catKey; });
      if (!exists) {
        const data = s.stats.categories[catKey];
        rows.push({
          id: catKey,
          label: catKey,
          desc: 'その他の文法・語彙',
          attempts: data.attempts,
          correct: data.correct,
          accuracy: data.attempts > 0 ? Math.round((data.correct / data.attempts) * 100) : null,
          avgSec: data.attempts > 0 ? +(data.totalTimeMs / data.attempts / 1000).toFixed(1) : null
        });
      }
    });

    return rows.sort(function (a, b) {
      // Answered weakest first, then unanswered
      if (a.attempts > 0 && b.attempts === 0) return -1;
      if (a.attempts === 0 && b.attempts > 0) return 1;
      if (a.attempts > 0 && b.attempts > 0) {
        if (a.accuracy !== b.accuracy) return a.accuracy - b.accuracy;
        return b.attempts - a.attempts;
      }
      return 0;
    });
  }

  function getWeakCategories(limit) {
    const maxCount = limit || 3;
    const analysis = getCategoryAnalysis();
    const attempted = analysis.filter(function (r) { return r.attempts > 0; });
    if (attempted.length === 0) {
      return [];
    }
    // Prefer categories with accuracy < 80%; otherwise lowest accuracy ones
    const below80 = attempted.filter(function (r) { return r.accuracy < 80; });
    const source = below80.length > 0 ? below80 : attempted;
    return source.slice(0, maxCount).map(function (r) { return r.id; });
  }

  function getRecentQuestionSnippets(limit) {
    const s = getState();
    return s.history.slice(0, limit || 8).map(function (h) { return h.questionSnippet; });
  }

  function exportBackupJson(includeApiKey) {
    const s = getState();
    const clone = JSON.parse(JSON.stringify(s));
    if (!includeApiKey && clone.settings) {
      clone.settings.apiKey = '';
    }
    clone.exportedAt = new Date().toISOString();
    return JSON.stringify(clone, null, 2);
  }

  function importBackupJson(jsonText) {
    const parsed = JSON.parse(jsonText);
    if (!parsed || typeof parsed !== 'object' || !parsed.stats || !parsed.settings) {
      throw new Error('バックアップJSONの形式が正しくありません。');
    }
    const currentApiKey = getSettings().apiKey || '';
    const base = createEmptyState();
    state = {
      version: 1,
      settings: Object.assign({}, Config.DEFAULT_SETTINGS, parsed.settings || {}),
      stats: Object.assign({}, base.stats, parsed.stats || {}, {
        categories: Object.assign({}, (parsed.stats && parsed.stats.categories) || {})
      }),
      dailyLog: Object.assign({}, parsed.dailyLog || {}),
      reviewList: Array.isArray(parsed.reviewList) ? parsed.reviewList : [],
      history: Array.isArray(parsed.history) ? parsed.history : []
    };
    // Preserve existing API key if backup omitted it
    if (!state.settings.apiKey && currentApiKey) {
      state.settings.apiKey = currentApiKey;
    }
    save();
    return state;
  }

  function resetLearningData() {
    const currentSettings = Object.assign({}, getSettings());
    state = createEmptyState();
    state.settings = currentSettings;
    save();
    return state;
  }

  global.AppStorage = {
    load: load,
    save: save,
    getState: getState,
    getSettings: getSettings,
    updateSettings: updateSettings,
    generateQuestionId: generateQuestionId,
    recordAnswer: recordAnswer,
    addOrResetReviewItem: addOrResetReviewItem,
    advanceReviewItem: advanceReviewItem,
    removeReviewItem: removeReviewItem,
    isInReviewList: isInReviewList,
    getDueReviewItems: getDueReviewItems,
    getAllReviewItems: getAllReviewItems,
    getTodayProgress: getTodayProgress,
    getStreakDays: getStreakDays,
    getCalendarDays: getCalendarDays,
    getCategoryAnalysis: getCategoryAnalysis,
    getWeakCategories: getWeakCategories,
    getRecentQuestionSnippets: getRecentQuestionSnippets,
    exportBackupJson: exportBackupJson,
    importBackupJson: importBackupJson,
    resetLearningData: resetLearningData,
    getLocalDateKey: getLocalDateKey
  };
})(window);
