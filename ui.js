(function (global) {
  'use strict';

  const Config = global.AppConfig;
  const Storage = global.AppStorage;

  const CHOICE_LABELS = ['A', 'B', 'C', 'D'];
  let currentScreen = 'home';
  let currentReviewTab = 'due';
  let confirmResolver = null;

  function $(id) {
    return document.getElementById(id);
  }

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatSimpleMarkdown(text) {
    const safe = escapeHtml(text);
    return safe
      .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
      .replace(/`([^`]+)`/g, '<code class="inline-code">$1</code>')
      .replace(/\n/g, '<br>');
  }

  function formatRelativeDue(timestamp) {
    const diffMs = timestamp - Date.now();
    if (diffMs <= 0) {
      const overdueHours = Math.floor(Math.abs(diffMs) / 3600000);
      if (overdueHours < 24) return '復習タイミング到来';
      return Math.floor(overdueHours / 24) + '日超過';
    }
    const hours = Math.ceil(diffMs / 3600000);
    if (hours < 24) return 'あと' + hours + '時間';
    const days = Math.ceil(diffMs / (24 * 3600000));
    return 'あと' + days + '日';
  }

  // --- Theme ---
  function applyTheme(mode) {
    const target = mode || Storage.getSettings().darkMode || 'auto';
    let isDark = false;
    if (target === 'dark') {
      isDark = true;
    } else if (target === 'light') {
      isDark = false;
    } else {
      isDark = global.matchMedia && global.matchMedia('(prefers-color-scheme: dark)').matches;
    }
    document.documentElement.setAttribute('data-theme', isDark ? 'dark' : 'light');
    const btn = $('btnThemeQuick');
    if (btn) {
      btn.setAttribute('aria-label', isDark ? 'ライトモードに切替' : 'ダークモードに切替');
      btn.innerHTML = isDark
        ? '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>'
        : '<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>';
    }
  }

  // --- Toast Notification ---
  function showToast(message, type) {
    const container = $('toastContainer');
    if (!container) return;
    const el = document.createElement('div');
    el.className = 'toast toast-' + (type || 'info');
    el.textContent = message;
    container.appendChild(el);
    requestAnimationFrame(function () {
      el.classList.add('show');
    });
    setTimeout(function () {
      el.classList.remove('show');
      setTimeout(function () {
        if (el.parentNode) el.parentNode.removeChild(el);
      }, 250);
    }, 2800);
  }

  // --- Confirmation Modal ---
  function showConfirmModal(title, message) {
    return new Promise(function (resolve) {
      confirmResolver = resolve;
      $('confirmModalTitle').textContent = title;
      $('confirmModalMessage').textContent = message;
      $('confirmModal').classList.remove('hidden');
    });
  }

  function closeConfirmModal(result) {
    $('confirmModal').classList.add('hidden');
    if (confirmResolver) {
      const fn = confirmResolver;
      confirmResolver = null;
      fn(!!result);
    }
  }

  // --- Navigation ---
  function switchScreen(screenName) {
    currentScreen = screenName;
    const screens = document.querySelectorAll('.screen');
    screens.forEach(function (sec) {
      sec.classList.toggle('active', sec.id === 'screen-' + screenName);
    });
    const navItems = document.querySelectorAll('.nav-item');
    navItems.forEach(function (btn) {
      btn.classList.toggle('active', btn.getAttribute('data-screen') === screenName);
    });
    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  function getCurrentScreen() {
    return currentScreen;
  }

  function updateGlobalBadges() {
    const streak = Storage.getStreakDays();
    const dueCount = Storage.getDueReviewItems().length;

    const streakText = $('headerStreakText');
    if (streakText) streakText.textContent = streak + '日';

    const navBadge = $('navReviewBadge');
    if (navBadge) {
      if (dueCount > 0) {
        navBadge.textContent = dueCount > 99 ? '99+' : String(dueCount);
        navBadge.classList.remove('hidden');
      } else {
        navBadge.classList.add('hidden');
      }
    }
  }

  // --- Populate Select Controls ---
  function initSelectors() {
    const diffSelect = $('homeDifficultySelect');
    const catSelect = $('homeCategorySelect');
    const settings = Storage.getSettings();

    if (diffSelect) {
      diffSelect.innerHTML = Config.DIFFICULTIES.map(function (d) {
        return '<option value="' + escapeHtml(d.id) + '">' + escapeHtml(d.label) + '</option>';
      }).join('');
      diffSelect.value = settings.difficulty || '600';
    }

    if (catSelect) {
      const opts = ['<option value="all">全ジャンルおまかせ</option>'].concat(
        Config.CATEGORIES.map(function (c) {
          return '<option value="' + escapeHtml(c.id) + '">' + escapeHtml(c.label) + '</option>';
        })
      );
      catSelect.innerHTML = opts.join('');
      catSelect.value = settings.category || 'all';
    }

    const presetsWrap = $('modelPresetsWrap');
    if (presetsWrap) {
      presetsWrap.innerHTML = Config.MODEL_PRESETS.map(function (m) {
        return '<button type="button" class="chip-btn model-preset-chip" data-model="' + escapeHtml(m) + '">' + escapeHtml(m) + '</button>';
      }).join('');
    }
  }

  // --- Home Screen Rendering ---
  function renderHome() {
    const state = Storage.getState();
    const settings = state.settings;
    const today = Storage.getTodayProgress();
    const streak = Storage.getStreakDays();
    const dueItems = Storage.getDueReviewItems();
    const allReview = Storage.getAllReviewItems();
    const weakCats = Storage.getWeakCategories(3);

    updateGlobalBadges();

    // API key warning banner
    const banner = $('apiMissingBanner');
    if (banner) {
      banner.classList.toggle('hidden', !!(settings.apiKey && settings.apiKey.trim()));
    }

    // Streak & Daily Goal
    $('homeStreakCount').textContent = String(streak);
    $('homeBestStreak').textContent = String(Math.max(streak, state.stats.bestStreak || 0));
    $('homeDailyCount').textContent = String(today.attempts);
    $('homeDailyGoal').textContent = String(today.goal);
    $('homeDailyBarFill').style.width = today.percent + '%';

    const dailyBadge = $('homeDailyBadge');
    if (today.achieved) {
      dailyBadge.textContent = '今日の目標達成！';
      dailyBadge.className = 'pill-badge pill-success';
    } else {
      const left = Math.max(0, today.goal - today.attempts);
      dailyBadge.textContent = 'あと' + left + '問で達成';
      dailyBadge.className = 'pill-badge pill-accent';
    }

    // Mini Calendar (last 28 days)
    const calDays = Storage.getCalendarDays(28);
    const calGrid = $('homeCalendarGrid');
    if (calGrid) {
      calGrid.innerHTML = calDays.map(function (d) {
        const cls = 'cal-cell cal-' + d.status + (d.isToday ? ' cal-today' : '');
        const title = d.dateKey + ': ' + d.attempts + '問（正解' + d.correct + '問）';
        return '<div class="' + cls + '" title="' + escapeHtml(title) + '">' + d.dayNum + '</div>';
      }).join('');
    }

    // Controls sync
    if ($('homeDifficultySelect')) $('homeDifficultySelect').value = settings.difficulty || '600';
    if ($('homeCategorySelect')) $('homeCategorySelect').value = settings.category || 'all';
    if ($('homeTimerToggle')) $('homeTimerToggle').checked = !!settings.timerEnabled;

    // Weak mode preview
    const weakPreview = $('weakPreviewText');
    if (weakPreview) {
      if (weakCats.length > 0) {
        weakPreview.textContent = '重点対象: ' + weakCats.join(' / ');
      } else {
        weakPreview.textContent = 'まずは数問解くと苦手タグが自動集計されます';
      }
    }

    // Review counts
    $('homeReviewDueCount').textContent = String(dueItems.length);
    $('homeReviewTotalCount').textContent = String(allReview.length);
  }

  // --- Quiz Screen Rendering ---
  function updatePrefetchBadge(info) {
    const badge = $('quizPrefetchBadge');
    if (!badge) return;
    if (info.queuedCount > 0) {
      badge.textContent = '先読み済: ' + info.queuedCount + '問';
      badge.className = 'prefetch-badge ready';
    } else if (info.isPrefetching) {
      badge.textContent = '次問を先読み中...';
      badge.className = 'prefetch-badge loading';
    } else {
      badge.textContent = '';
      badge.className = 'prefetch-badge hidden';
    }
  }

  function showQuizLoading(message) {
    $('quizLoadingText').textContent = message || 'AIが問題を生成中...';
    $('quizLoadingBox').classList.remove('hidden');
    $('quizErrorBox').classList.add('hidden');
    $('quizCard').classList.add('hidden');
    $('explanationCard').classList.add('hidden');
  }

  function showQuizError(err) {
    $('quizLoadingBox').classList.add('hidden');
    $('quizCard').classList.add('hidden');
    $('explanationCard').classList.add('hidden');
    $('quizErrorBox').classList.remove('hidden');
    $('quizErrorMessage').textContent = (err && err.message) || '問題の読み込みに失敗しました。';
    const goSettingsBtn = $('btnErrorGoSettings');
    if (goSettingsBtn) {
      const isKeyErr = err && (err.code === 'NO_API_KEY' || (err.message && err.message.indexOf('APIキー') !== -1));
      goSettingsBtn.classList.toggle('hidden', !isKeyErr);
    }
  }

  function renderQuizQuestion(payload) {
    const q = payload.question;
    const sess = payload.session;

    $('quizLoadingBox').classList.add('hidden');
    $('quizErrorBox').classList.add('hidden');
    $('explanationCard').classList.add('hidden');
    $('quizCard').classList.remove('hidden');

    // Header mode label
    const modeMap = {
      'normal': '通常演習',
      'weak': '苦手特化モード',
      'review-due': '復習モード（期限到来）',
      'review-all': '復習モード（全件）',
      'review-single': '復習（個別）'
    };
    $('quizModeBadge').textContent = modeMap[sess.mode] || '演習';
    $('quizSessionCount').textContent = '今回 ' + (sess.sessionAnsweredCount + 1) + '問目';

    // Tags
    $('quizDifficultyTag').textContent = q.difficulty + '点レベル';
    $('quizCategoryTag').textContent = q.category;

    const reviewTag = $('quizReviewStageTag');
    if (payload.reviewItem) {
      reviewTag.textContent = '復習 Stage ' + (payload.reviewItem.stage || 0);
      reviewTag.classList.remove('hidden');
    } else {
      reviewTag.classList.add('hidden');
    }

    // Format blank nicely
    const escapedQ = escapeHtml(q.question).replace(/_{3,}/g, '<span class="blank-slot">_______</span>');
    $('quizQuestionText').innerHTML = escapedQ;

    // Choices
    const listEl = $('quizChoicesList');
    listEl.innerHTML = q.choices.map(function (choice, idx) {
      return (
        '<button type="button" class="choice-btn" data-index="' + idx + '">' +
          '<span class="choice-letter">' + CHOICE_LABELS[idx] + '</span>' +
          '<span class="choice-text">' + escapeHtml(choice) + '</span>' +
        '</button>'
      );
    }).join('');
  }

  function updateQuizTimer(timerState) {
    const wrap = $('quizTimerWrap');
    if (!wrap) return;
    if (!timerState.enabled) {
      wrap.classList.add('hidden');
      return;
    }
    wrap.classList.remove('hidden');
    const sec = (timerState.remainingMs / 1000).toFixed(1);
    $('quizTimerText').textContent = sec + 's';
    const fill = $('quizTimerBarFill');
    fill.style.width = (timerState.ratio * 100).toFixed(1) + '%';

    wrap.classList.remove('timer-warn', 'timer-danger');
    if (timerState.remainingMs <= 3500) {
      wrap.classList.add('timer-danger');
    } else if (timerState.remainingMs <= 7500) {
      wrap.classList.add('timer-warn');
    }
  }

  function renderExplanation(payload) {
    const q = payload.question;
    const userIdx = payload.userAnswerIndex;
    const isCorrect = payload.isCorrect;
    const timedOut = payload.timedOut;

    updateGlobalBadges();

    // Mark choice buttons
    const buttons = document.querySelectorAll('#quizChoicesList .choice-btn');
    buttons.forEach(function (btn) {
      const idx = Number(btn.getAttribute('data-index'));
      btn.disabled = true;
      if (idx === q.answer) {
        btn.classList.add('is-correct');
      } else if (idx === userIdx && !isCorrect) {
        btn.classList.add('is-wrong');
      } else {
        btn.classList.add('is-dim');
      }
    });

    // Replace blank with correct answer highlight
    const filledQ = escapeHtml(q.question).replace(
      /_{3,}/g,
      '<span class="blank-filled">' + escapeHtml(q.choices[q.answer]) + '</span>'
    );
    $('quizQuestionText').innerHTML = filledQ;

    // Result Banner
    const elapsedSec = (payload.elapsedMs / 1000).toFixed(1);
    const banner = $('resultBanner');
    let statusClass = isCorrect ? 'result-correct' : 'result-wrong';
    let titleText = isCorrect
      ? '正解！' + (payload.session.correctStreak >= 3 ? ' (' + payload.session.correctStreak + '連続)' : '')
      : (timedOut ? '時間切れ… 正解は (' + CHOICE_LABELS[q.answer] + ')' : '不正解… 正解は (' + CHOICE_LABELS[q.answer] + ')');

    let reviewNote = '';
    if (payload.reviewUpdateInfo) {
      const rInfo = payload.reviewUpdateInfo;
      if (rInfo.action === 'added' || rInfo.action === 'reset') {
        reviewNote = '復習リストに追加（' + rInfo.nextDays + '日後に再出題）';
      } else if (rInfo.action === 'advanced') {
        reviewNote = '忘却曲線ステップアップ！次回は' + rInfo.nextDays + '日後';
      } else if (rInfo.action === 'mastered') {
        reviewNote = '定着クリア！次回メンテナンスは' + rInfo.nextDays + '日後';
      }
    }

    banner.className = 'result-banner ' + statusClass;
    banner.innerHTML =
      '<div class="result-main">' +
        '<span class="result-title">' + escapeHtml(titleText) + '</span>' +
        '<span class="result-time">解答時間: ' + elapsedSec + '秒</span>' +
      '</div>' +
      (reviewNote ? '<div class="result-sub">' + escapeHtml(reviewNote) + '</div>' : '');

    // Unsure toggle button
    updateUnsureButton(payload.inReviewList);

    // Core point & Structure
    $('expCorePoint').innerHTML = formatSimpleMarkdown(q.corePoint);
    $('expStructure').innerHTML = formatSimpleMarkdown(q.structure || '（文構造データなし）');

    // Choice explanations (elimination breakdown)
    $('expChoicesList').innerHTML = q.choices.map(function (choice, idx) {
      const isAns = idx === q.answer;
      const isPicked = idx === userIdx;
      const expText = (q.choiceExplanations && q.choiceExplanations[idx]) || '';
      const badge = isAns
        ? '<span class="exp-badge exp-badge-ok">正解</span>'
        : '<span class="exp-badge exp-badge-ng">× 不正解</span>';
      const pickedBadge = isPicked && !isAns ? '<span class="exp-badge exp-badge-pick">選択</span>' : '';
      return (
        '<div class="exp-choice-item ' + (isAns ? 'exp-choice-correct' : '') + '">' +
          '<div class="exp-choice-head">' +
            '<span class="exp-choice-label">(' + CHOICE_LABELS[idx] + ') ' + escapeHtml(choice) + '</span>' +
            '<span class="exp-choice-badges">' + badge + pickedBadge + '</span>' +
          '</div>' +
          '<div class="exp-choice-desc">' + formatSimpleMarkdown(expText) + '</div>' +
        '</div>'
      );
    }).join('');

    // Translation
    $('expTranslation').textContent = q.translation || '';

    // Vocabulary
    const vocabList = $('expVocabList');
    if (q.vocabulary && q.vocabulary.length > 0) {
      vocabList.innerHTML = q.vocabulary.map(function (v) {
        return (
          '<li class="vocab-item">' +
            '<span class="vocab-word">' + escapeHtml(v.word) + '</span>' +
            '<span class="vocab-pos">' + escapeHtml(v.pos) + '</span>' +
            '<span class="vocab-meaning">' + escapeHtml(v.meaning) + '</span>' +
          '</li>'
        );
      }).join('');
    } else {
      vocabList.innerHTML = '<li class="muted-text">重要語句リストはありません</li>';
    }

    // Reset mini-chat UI
    $('chatMessages').innerHTML = '';
    $('chatInput').value = '';
    const wrongSampleIdx = q.answer === 0 ? 1 : 0;
    const chips = [
      'なぜ(' + CHOICE_LABELS[wrongSampleIdx] + ')はダメなの？',
      'この文のSVOCをもっと噛み砕いて',
      '本番で3秒で見抜くコツは？'
    ];
    $('chatQuickChips').innerHTML = chips.map(function (text) {
      return '<button type="button" class="chip-btn chat-quick-chip">' + escapeHtml(text) + '</button>';
    }).join('');

    // Next button label
    const nextBtn = $('btnNextQuestion');
    if (payload.session.mode.indexOf('review') === 0) {
      nextBtn.textContent = payload.session.remainingReviewCount > 0
        ? '次の復習問題へ（残り' + payload.session.remainingReviewCount + '問）'
        : '復習セッションを完了する';
    } else {
      nextBtn.textContent = '次の問題へ';
    }

    $('explanationCard').classList.remove('hidden');
    // Smooth scroll slightly to show result banner
    setTimeout(function () {
      banner.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }, 60);
  }

  function updateUnsureButton(inReviewList) {
    const btn = $('btnToggleUnsure');
    if (!btn) return;
    if (inReviewList) {
      btn.classList.add('active');
      btn.textContent = '★ 復習リスト登録中（タップで解除）';
    } else {
      btn.classList.remove('active');
      btn.textContent = '☆ 自信なし（復習リストに入れる）';
    }
  }

  function appendChatMessage(role, text, isPending) {
    const box = $('chatMessages');
    const div = document.createElement('div');
    div.className = 'chat-bubble ' + (role === 'user' ? 'chat-user' : 'chat-ai') + (isPending ? ' chat-pending' : '');
    div.innerHTML = isPending ? '<span class="typing-dots">考え中...</span>' : formatSimpleMarkdown(text);
    box.appendChild(div);
    box.scrollTop = box.scrollHeight;
    return div;
  }

  // --- Review Screen Rendering ---
  function setReviewTab(tab) {
    currentReviewTab = tab || 'due';
    document.querySelectorAll('.review-tab').forEach(function (btn) {
      btn.classList.toggle('active', btn.getAttribute('data-tab') === currentReviewTab);
    });
    renderReviewScreen();
  }

  function renderReviewScreen() {
    const dueItems = Storage.getDueReviewItems();
    const allItems = Storage.getAllReviewItems();
    updateGlobalBadges();

    $('reviewDueCountNum').textContent = String(dueItems.length);
    $('reviewTotalCountNum').textContent = String(allItems.length);

    $('btnReviewStartDue').disabled = dueItems.length === 0;
    $('btnReviewStartAll').disabled = allItems.length === 0;

    const items = currentReviewTab === 'due' ? dueItems : allItems;
    const container = $('reviewListContainer');

    if (items.length === 0) {
      container.innerHTML =
        '<div class="empty-state">' +
          '<p>' + (currentReviewTab === 'due'
            ? 'いま復習タイミングが来ている問題はありません！'
            : '復習リストはまだ空です。間違えた問題や「自信なし」チェックを付けた問題がここに貯まります。') + '</p>' +
        '</div>';
      return;
    }

    container.innerHTML = items.map(function (item) {
      const q = item.questionData || {};
      const dueLabel = formatRelativeDue(item.nextReviewAt);
      const isDue = item.nextReviewAt <= Date.now();
      const reasonLabel = item.reason === 'unsure' ? '自信なし' : '誤答';
      return (
        '<div class="review-item-card" data-id="' + escapeHtml(item.id) + '">' +
          '<div class="review-item-top">' +
            '<div class="review-tags">' +
              '<span class="tag tag-cat">' + escapeHtml(q.category || '語彙') + '</span>' +
              '<span class="tag tag-diff">' + escapeHtml(q.difficulty || '600') + '点</span>' +
              '<span class="tag tag-stage">Stage ' + (item.stage || 0) + ' (' + reasonLabel + ')</span>' +
            '</div>' +
            '<span class="due-badge ' + (isDue ? 'due-now' : 'due-later') + '">' + escapeHtml(dueLabel) + '</span>' +
          '</div>' +
          '<p class="review-item-question">' + escapeHtml(q.question || '') + '</p>' +
          '<div class="review-item-actions">' +
            '<button type="button" class="btn btn-sm btn-primary btn-review-one" data-id="' + escapeHtml(item.id) + '">この問題を解く</button>' +
            '<button type="button" class="btn btn-sm btn-ghost btn-review-delete" data-id="' + escapeHtml(item.id) + '">卒業（削除）</button>' +
          '</div>' +
        '</div>'
      );
    }).join('');
  }

  // --- Analysis Screen Rendering ---
  function renderAnalysisScreen() {
    const state = Storage.getState();
    const stats = state.stats;
    const total = stats.totalAttempts || 0;
    const acc = total > 0 ? Math.round((stats.totalCorrect / total) * 100) : 0;
    const avgSec = total > 0 ? (stats.totalTimeMs / total / 1000).toFixed(1) : '0.0';

    $('statTotalAttempts').textContent = total + '問';
    $('statAccuracy').textContent = total > 0 ? (acc + '%') : '--%';
    $('statAvgTime').textContent = total > 0 ? (avgSec + '秒') : '--秒';
    $('statMasteredOrReview').textContent = state.reviewList.length + '問';

    const weakCats = Storage.getWeakCategories(3);
    const weakBox = $('weakSummaryBox');
    if (weakCats.length > 0) {
      weakBox.innerHTML = '現在の弱点トップ: <strong>' + escapeHtml(weakCats.join(' / ')) + '</strong>';
    } else {
      weakBox.textContent = '問題を解くと、正答率が低いジャンルを自動で抽出します。';
    }

    const analysis = Storage.getCategoryAnalysis();
    const chartEl = $('categoryChartContainer');
    chartEl.innerHTML = analysis.map(function (row) {
      const hasData = row.attempts > 0;
      const pct = hasData ? row.accuracy : 0;
      let barClass = 'bar-neutral';
      if (hasData) {
        if (pct < 60) barClass = 'bar-low';
        else if (pct < 80) barClass = 'bar-mid';
        else barClass = 'bar-high';
      }
      const metaText = hasData
        ? (row.accuracy + '% (' + row.correct + '/' + row.attempts + '問・平均' + row.avgSec + '秒)')
        : '未出題';

      return (
        '<div class="cat-row">' +
          '<div class="cat-row-head">' +
            '<span class="cat-row-name">' + escapeHtml(row.label) + '</span>' +
            '<span class="cat-row-meta">' + escapeHtml(metaText) + '</span>' +
          '</div>' +
          '<div class="cat-bar-track">' +
            '<div class="cat-bar-fill ' + barClass + '" style="width:' + pct + '%"></div>' +
          '</div>' +
        '</div>'
      );
    }).join('');

    // Recent history (latest 15)
    const histEl = $('recentHistoryList');
    const recent = state.history.slice(0, 15);
    if (recent.length === 0) {
      histEl.innerHTML = '<p class="muted-text">まだ解答履歴がありません。</p>';
    } else {
      histEl.innerHTML = recent.map(function (h) {
        const d = new Date(h.timestamp);
        const timeStr = (d.getMonth() + 1) + '/' + d.getDate() + ' ' +
          String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
        return (
          '<div class="history-item">' +
            '<span class="history-mark ' + (h.isCorrect ? 'mark-ok' : 'mark-ng') + '">' + (h.isCorrect ? '○' : '×') + '</span>' +
            '<div class="history-body">' +
              '<div class="history-meta">' +
                '<span>' + escapeHtml(h.category) + '</span>' +
                '<span>' + escapeHtml(h.difficulty) + '点</span>' +
                '<span>' + (h.elapsedMs / 1000).toFixed(1) + '秒</span>' +
                '<span>' + timeStr + '</span>' +
              '</div>' +
              '<div class="history-snippet">' + escapeHtml(h.questionSnippet) + '...</div>' +
            '</div>' +
          '</div>'
        );
      }).join('');
    }
  }

  // --- Settings Screen Rendering ---
  function renderSettingsScreen() {
    const s = Storage.getSettings();
    $('inputApiKey').value = s.apiKey || '';
    $('inputModel').value = s.model || 'gemini-2.5-flash';
    $('inputDailyGoal').value = String(s.dailyGoal || 5);
    $('inputTimerEnabled').checked = !!s.timerEnabled;
    $('inputTimerSeconds').value = String(s.timerSeconds || 20);
    $('inputSoundEnabled').checked = !!s.soundEnabled;
    $('inputPrefetchEnabled').checked = !!s.prefetchEnabled;
    $('selectDarkMode').value = s.darkMode || 'auto';
    $('apiTestResult').textContent = '';
    $('apiTestResult').className = 'api-test-result';
  }

  global.AppUI = {
    $: $,
    applyTheme: applyTheme,
    showToast: showToast,
    showConfirmModal: showConfirmModal,
    closeConfirmModal: closeConfirmModal,
    switchScreen: switchScreen,
    getCurrentScreen: getCurrentScreen,
    updateGlobalBadges: updateGlobalBadges,
    initSelectors: initSelectors,
    renderHome: renderHome,
    updatePrefetchBadge: updatePrefetchBadge,
    showQuizLoading: showQuizLoading,
    showQuizError: showQuizError,
    renderQuizQuestion: renderQuizQuestion,
    updateQuizTimer: updateQuizTimer,
    renderExplanation: renderExplanation,
    updateUnsureButton: updateUnsureButton,
    appendChatMessage: appendChatMessage,
    setReviewTab: setReviewTab,
    renderReviewScreen: renderReviewScreen,
    renderAnalysisScreen: renderAnalysisScreen,
    renderSettingsScreen: renderSettingsScreen
  };
})(window);
