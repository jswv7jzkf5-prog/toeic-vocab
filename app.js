(function (global) {
  'use strict';

  const Storage = global.AppStorage;
  const API = global.AppAPI;
  const Quiz = global.AppQuiz;
  const UI = global.AppUI;
  const $ = UI.$;

  function ensureApiKeyOrGuide() {
    const key = (Storage.getSettings().apiKey || '').trim();
    if (!key) {
      UI.showToast('先に設定画面でGemini APIキーを登録してください', 'warn');
      UI.renderSettingsScreen();
      UI.switchScreen('settings');
      if ($('inputApiKey')) $('inputApiKey').focus();
      return false;
    }
    return true;
  }

  function startApiQuiz(mode) {
    if (!ensureApiKeyOrGuide()) return;
    const settings = Storage.getSettings();
    UI.switchScreen('quiz');
    Quiz.startSession({
      mode: mode,
      difficulty: settings.difficulty,
      targetCategory: mode === 'weak' ? 'all' : settings.category
    });
  }

  function startReviewQuiz(mode, singleItem) {
    if (mode === 'review-due' && Storage.getDueReviewItems().length === 0) {
      UI.showToast('現在、期限到来の復習問題はありません', 'info');
      return;
    }
    if (mode === 'review-all' && Storage.getAllReviewItems().length === 0) {
      UI.showToast('復習リストはまだ空です', 'info');
      return;
    }
    UI.switchScreen('quiz');
    Quiz.startSession({
      mode: mode,
      reviewItem: singleItem || null
    });
  }

  function bindNavigation() {
    document.querySelectorAll('.nav-item').forEach(function (btn) {
      btn.addEventListener('click', function () {
        const target = btn.getAttribute('data-screen');
        if (target !== 'quiz') {
          Quiz.stopTimer();
        }
        if (target === 'home') {
          UI.renderHome();
          UI.switchScreen('home');
        } else if (target === 'quiz') {
          const snap = Quiz.getSessionSnapshot();
          if (snap.sessionAnsweredCount === 0 && !document.querySelector('#quizCard:not(.hidden)')) {
            startApiQuiz('normal');
          } else {
            UI.switchScreen('quiz');
          }
        } else if (target === 'review') {
          UI.renderReviewScreen();
          UI.switchScreen('review');
        } else if (target === 'analysis') {
          UI.renderAnalysisScreen();
          UI.switchScreen('analysis');
        } else if (target === 'settings') {
          UI.renderSettingsScreen();
          UI.switchScreen('settings');
        }
      });
    });

    // Quick theme toggle
    $('btnThemeQuick').addEventListener('click', function () {
      const currentTheme = document.documentElement.getAttribute('data-theme');
      const next = currentTheme === 'dark' ? 'light' : 'dark';
      Storage.updateSettings({ darkMode: next });
      UI.applyTheme(next);
      if (UI.getCurrentScreen() === 'settings') {
        $('selectDarkMode').value = next;
      }
    });
  }

  function bindHomeEvents() {
    $('btnGoSettingsFromBanner').addEventListener('click', function () {
      UI.renderSettingsScreen();
      UI.switchScreen('settings');
    });

    $('homeDifficultySelect').addEventListener('change', function (e) {
      Storage.updateSettings({ difficulty: e.target.value });
      API.clearPrefetchQueue();
    });

    $('homeCategorySelect').addEventListener('change', function (e) {
      Storage.updateSettings({ category: e.target.value });
      API.clearPrefetchQueue();
    });

    $('homeTimerToggle').addEventListener('change', function (e) {
      Storage.updateSettings({ timerEnabled: e.target.checked });
    });

    $('btnStartNormal').addEventListener('click', function () {
      startApiQuiz('normal');
    });

    $('btnStartWeak').addEventListener('click', function () {
      startApiQuiz('weak');
    });

    $('btnStartReviewDue').addEventListener('click', function () {
      const due = Storage.getDueReviewItems();
      if (due.length > 0) {
        startReviewQuiz('review-due');
      } else if (Storage.getAllReviewItems().length > 0) {
        startReviewQuiz('review-all');
      } else {
        UI.showToast('復習リストはまだ空です', 'info');
      }
    });
  }

  function bindQuizEvents() {
    // Choice selection via event delegation
    $('quizChoicesList').addEventListener('click', function (e) {
      const btn = e.target.closest('.choice-btn');
      if (!btn || btn.disabled) return;
      const idx = Number(btn.getAttribute('data-index'));
      Quiz.submitAnswer(idx, false);
    });

    // Unsure toggle
    $('btnToggleUnsure').addEventListener('click', function () {
      const res = Quiz.toggleUnsureReview();
      UI.updateUnsureButton(res.inReviewList);
      UI.updateGlobalBadges();
      if (res.message) UI.showToast(res.message, 'info');
    });

    // Next question
    $('btnNextQuestion').addEventListener('click', function () {
      Quiz.loadNextQuestion();
    });

    // Back to home
    $('btnBackHomeFromQuiz').addEventListener('click', function () {
      Quiz.stopTimer();
      UI.renderHome();
      UI.switchScreen('home');
    });

    // Error actions
    $('btnRetryLoad').addEventListener('click', function () {
      Quiz.loadNextQuestion();
    });

    $('btnErrorGoSettings').addEventListener('click', function () {
      UI.renderSettingsScreen();
      UI.switchScreen('settings');
    });

    // Follow-up mini chat
    async function submitFollowUp(text) {
      const msg = String(text || '').trim();
      if (!msg) return;
      if (!ensureApiKeyOrGuide()) return;

      const input = $('chatInput');
      const sendBtn = $('btnChatSend');
      input.value = '';
      input.disabled = true;
      sendBtn.disabled = true;

      UI.appendChatMessage('user', msg, false);
      const pendingBubble = UI.appendChatMessage('model', '', true);

      try {
        const reply = await Quiz.sendFollowUpChat(msg);
        pendingBubble.classList.remove('chat-pending');
        pendingBubble.innerHTML = reply
          .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
          .replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
          .replace(/`([^`]+)`/g, '<code class="inline-code">$1</code>')
          .replace(/\n/g, '<br>');
      } catch (err) {
        pendingBubble.classList.remove('chat-pending');
        pendingBubble.classList.add('chat-error');
        pendingBubble.textContent = '回答取得エラー: ' + (err.message || '失敗しました');
      } finally {
        input.disabled = false;
        sendBtn.disabled = false;
        input.focus();
      }
    }

    $('chatForm').addEventListener('submit', function (e) {
      e.preventDefault();
      submitFollowUp($('chatInput').value);
    });

    $('chatQuickChips').addEventListener('click', function (e) {
      const chip = e.target.closest('.chat-quick-chip');
      if (!chip) return;
      submitFollowUp(chip.textContent);
    });

    // Keyboard shortcuts for desktop users (1-4 or A-D, Enter for Next)
    document.addEventListener('keydown', function (e) {
      if (UI.getCurrentScreen() !== 'quiz') return;
      const tag = (document.activeElement && document.activeElement.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;

      const snap = Quiz.getSessionSnapshot();
      if (!snap.answered) {
        const map = { '1': 0, '2': 1, '3': 2, '4': 3, 'a': 0, 'b': 1, 'c': 2, 'd': 3 };
        const key = e.key.toLowerCase();
        if (key in map) {
          Quiz.submitAnswer(map[key], false);
        }
      } else if (e.key === 'Enter') {
        Quiz.loadNextQuestion();
      }
    });
  }

  function bindReviewEvents() {
    document.querySelectorAll('.review-tab').forEach(function (btn) {
      btn.addEventListener('click', function () {
        UI.setReviewTab(btn.getAttribute('data-tab'));
      });
    });

    $('btnReviewStartDue').addEventListener('click', function () {
      startReviewQuiz('review-due');
    });

    $('btnReviewStartAll').addEventListener('click', function () {
      startReviewQuiz('review-all');
    });

    $('reviewListContainer').addEventListener('click', async function (e) {
      const solveBtn = e.target.closest('.btn-review-one');
      if (solveBtn) {
        const id = solveBtn.getAttribute('data-id');
        const item = Storage.getAllReviewItems().find(function (r) { return r.id === id; });
        if (item) startReviewQuiz('review-single', item);
        return;
      }

      const delBtn = e.target.closest('.btn-review-delete');
      if (delBtn) {
        const id = delBtn.getAttribute('data-id');
        const ok = await UI.showConfirmModal('復習リストから削除', 'この問題を復習リストから卒業（削除）しますか？');
        if (ok) {
          Storage.removeReviewItem(id);
          UI.renderReviewScreen();
          UI.showToast('復習リストから削除しました', 'info');
        }
      }
    });
  }

  function bindAnalysisEvents() {
    $('btnAnalysisStartWeak').addEventListener('click', function () {
      startApiQuiz('weak');
    });
  }

  function bindSettingsEvents() {
    // Toggle API key visibility
    $('btnToggleApiKeyVis').addEventListener('click', function () {
      const input = $('inputApiKey');
      const isPass = input.type === 'password';
      input.type = isPass ? 'text' : 'password';
      $('btnToggleApiKeyVis').textContent = isPass ? '隠す' : '表示';
    });

    // Model preset chips
    $('modelPresetsWrap').addEventListener('click', function (e) {
      const chip = e.target.closest('.model-preset-chip');
      if (!chip) return;
      $('inputModel').value = chip.getAttribute('data-model');
    });

    // Save settings
    function saveCurrentSettings() {
      const apiKey = $('inputApiKey').value.trim();
      const model = $('inputModel').value.trim() || 'gemini-2.5-flash';
      const dailyGoal = Math.max(1, Math.min(100, parseInt($('inputDailyGoal').value, 10) || 5));
      const timerSeconds = Math.max(5, Math.min(120, parseInt($('inputTimerSeconds').value, 10) || 20));
      const timerEnabled = $('inputTimerEnabled').checked;
      const soundEnabled = $('inputSoundEnabled').checked;
      const prefetchEnabled = $('inputPrefetchEnabled').checked;
      const darkMode = $('selectDarkMode').value;

      Storage.updateSettings({
        apiKey: apiKey,
        model: model,
        dailyGoal: dailyGoal,
        timerSeconds: timerSeconds,
        timerEnabled: timerEnabled,
        soundEnabled: soundEnabled,
        prefetchEnabled: prefetchEnabled,
        darkMode: darkMode
      });
      API.clearPrefetchQueue();
      UI.applyTheme(darkMode);
      UI.showToast('設定を保存しました', 'success');
    }

    $('btnSaveSettings').addEventListener('click', saveCurrentSettings);

    // Test API Connection
    $('btnTestApi').addEventListener('click', async function () {
      saveCurrentSettings();
      const resultEl = $('apiTestResult');
      resultEl.textContent = '接続テスト中...';
      resultEl.className = 'api-test-result testing';
      $('btnTestApi').disabled = true;
      try {
        await API.testConnection();
        resultEl.textContent = '接続成功！このAPIキーとモデルで問題生成できます。';
        resultEl.className = 'api-test-result success';
      } catch (err) {
        resultEl.textContent = '接続失敗: ' + (err.message || 'エラーが発生しました');
        resultEl.className = 'api-test-result error';
      } finally {
        $('btnTestApi').disabled = false;
      }
    });

    // Export JSON Backup
    $('btnExportJson').addEventListener('click', function () {
      const includeKey = $('chkExportApiKey').checked;
      const jsonStr = Storage.exportBackupJson(includeKey);
      const blob = new Blob([jsonStr], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'toeic-part5-backup-' + Storage.getLocalDateKey() + '.json';
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      UI.showToast('バックアップJSONをダウンロードしました', 'success');
    });

    // Import JSON Backup
    $('btnImportJson').addEventListener('click', function () {
      $('inputImportFile').value = '';
      $('inputImportFile').click();
    });

    $('inputImportFile').addEventListener('change', function (e) {
      const file = e.target.files && e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = async function (ev) {
        try {
          const text = ev.target.result;
          const ok = await UI.showConfirmModal(
            'バックアップを復元',
            '現在の学習記録・復習リストを選択したJSONファイルのデータで上書きします。よろしいですか？'
          );
          if (!ok) return;
          Storage.importBackupJson(text);
          UI.applyTheme();
          UI.initSelectors();
          UI.renderSettingsScreen();
          UI.updateGlobalBadges();
          UI.showToast('学習データを復元しました！', 'success');
        } catch (err) {
          UI.showToast('復元失敗: ' + (err.message || 'JSON形式エラー'), 'error');
        }
      };
      reader.readAsText(file);
    });

    // Reset Data
    $('btnResetData').addEventListener('click', async function () {
      const ok = await UI.showConfirmModal(
        '学習データを初期化',
        '解答履歴・弱点集計・復習リスト・ストリークをすべて削除します（APIキーと設定は残ります）。本当によろしいですか？'
      );
      if (!ok) return;
      Storage.resetLearningData();
      API.clearPrefetchQueue();
      UI.updateGlobalBadges();
      UI.showToast('学習データをリセットしました', 'info');
    });
  }

  function bindModalEvents() {
    $('btnConfirmCancel').addEventListener('click', function () {
      UI.closeConfirmModal(false);
    });
    $('btnConfirmOk').addEventListener('click', function () {
      UI.closeConfirmModal(true);
    });
    $('confirmModal').addEventListener('click', function (e) {
      if (e.target === $('confirmModal')) {
        UI.closeConfirmModal(false);
      }
    });
  }

  function init() {
    Storage.load();
    UI.applyTheme();
    UI.initSelectors();

    // Register Quiz callbacks
    Quiz.setCallbacks({
      onLoading: UI.showQuizLoading,
      onError: UI.showQuizError,
      onQuestionReady: UI.renderQuizQuestion,
      onTimerTick: UI.updateQuizTimer,
      onAnswered: UI.renderExplanation,
      onReviewFinished: function (info) {
        UI.showToast('復習セッション完了！（' + info.answeredCount + '問演習）', 'success');
        UI.renderReviewScreen();
        UI.switchScreen('review');
      }
    });

    // Register Prefetch status listener
    API.onPrefetchStatusChange(UI.updatePrefetchBadge);

    // Watch system theme change when in auto mode
    if (global.matchMedia) {
      const mq = global.matchMedia('(prefers-color-scheme: dark)');
      if (mq.addEventListener) {
        mq.addEventListener('change', function () {
          if (Storage.getSettings().darkMode === 'auto') {
            UI.applyTheme('auto');
          }
        });
      }
    }

    bindNavigation();
    bindHomeEvents();
    bindQuizEvents();
    bindReviewEvents();
    bindAnalysisEvents();
    bindSettingsEvents();
    bindModalEvents();

    UI.renderHome();
    UI.switchScreen('home');
  }

  document.addEventListener('DOMContentLoaded', init);
})(window);
