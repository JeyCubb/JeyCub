    // Storage Keys & Constants
    const STORAGE_KEY = 'utang_tracker_data_v1';
    const EXPENSES_KEY = 'jeycub_expenses_data_v1';
    const SETTINGS_KEY = 'utang_tracker_settings_v1';
    const WALLETS_KEY = 'utang_tracker_wallets_v1';
    const PROJECTED_MODE_KEY = 'jeycub_projected_mode';
    const THEME_KEY = 'jeycub_ut_theme';
    const THEME_EXPLICIT_KEY = 'jeycub_ut_theme_explicit';
    const INTEREST_RATE = 0.01; // 1%
    const INTEREST_DAYS = 30;

    // Profile Multi-User Storage Keys
    const STORAGE_KEY_PROFILES = 'jeycub_user_profiles';
    const STORAGE_KEY_ACTIVE_USER = 'jeycub_active_user';
    const STORAGE_KEY_PASSWORDS = 'jeycub_profile_passwords';
    const STORAGE_KEY_LAST_ACCESSED = 'jeycub_profile_last_accessed';
    const STORAGE_KEY_UNLOCKED = 'jeycub_profile_unlocked';

    let activeUser = 'JeyCub';
    let userProfiles = ['JeyCub'];
    let profilePasswords = {};
    let unlockedProfiles = [];

    const DEFAULT_WALLETS = {
      cash: 0,
      maribank: 0,
      bdo: 0,
      gcash: 0,
      utang: 0
    };

    const DEFAULT_SETTINGS = {
      discordWebhookUrl: '',
      interestEnabled: true,
      lastView: 'grouped', // 'grouped' | 'list'
      filter: 'unpaid',    // 'all' | 'unpaid' | 'paid'
      activeTab: 'expenses', // 'expenses' | 'debts'
      expenseFilter: 'all', // 'all' | 'today' | 'month'
      isProjectedMode: false,
      projectedTarget: 0,
      projectedBaon: 1000,
      skippedBaonDates: []
    };

    let debts = [];
    let expenses = [];
    let wallets = { ...DEFAULT_WALLETS };
    let isProjectedMode = false;
    let settings = { ...DEFAULT_SETTINGS };

    /** Round monetary amounts to 2 decimal places to prevent IEEE-754 float drift. */
    function roundMoney(n) {
      return Math.round((Number(n) || 0) * 100) / 100;
    }

    /** Safely adjust a wallet balance by delta, rounding to 2 decimal places. */
    function adjustWallet(key, delta) {
      if (!key || key === 'none' || key === 'utang' || wallets[key] === undefined) return;
      wallets[key] = roundMoney((Number(wallets[key]) || 0) + delta);
    }
    let currentDebtSearch = '';
    let currentExpenseSearch = '';

    // Firebase Cloud Sync State
    const SYNC_VERSION = 3;
    let firebaseDb = null;
    let isCloudUpdating = false;
    let cloudSyncTimeout = null;
    let hasReceivedInitialCloudData = false;
    let firebaseInitAttempts = 0;
    let currentFirebaseRef = null;
    let lastLocalSaveAt = 0;
    let lastKnownCloudUpdatedAt = 0;
    let cloudHasSeenV3 = false;
    let hasPendingLocalSave = false;
    let pendingLocalSaveBeforeCloudInit = false;
    let lastLegacyBlockToastAt = 0;
    let lastLegacyHealBackAt = 0;
    let lastSyncedCloudBase = null;
    let cloudFlushSeq = 0;
    const clientId = 'client_' + Date.now() + '_' + Math.random().toString(36).substr(2, 6);

    // ==========================================================================
    // DIAGNOSTIC LOGGER (localStorage ring buffer + Firebase mirror per device)
    // ==========================================================================
    const DEBUG_LOG_STORAGE_KEY = 'jeycub_debug_logs_v1';
    const DEBUG_DEVICE_ID_KEY = 'jeycub_debug_device_id_v1';
    const DEBUG_LOG_MAX = 150;
    let debugLogFlushTimer = null;

    function getDebugDeviceId() {
      try {
        let id = localStorage.getItem(DEBUG_DEVICE_ID_KEY);
        if (!id) {
          const ua = navigator.userAgent || '';
          const plat = /iPad/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)
            ? 'iPad'
            : /iPhone/i.test(ua) ? 'iPhone'
            : /Android/i.test(ua) ? 'Android'
            : /Win/i.test(ua) ? 'Win'
            : /Mac/i.test(ua) ? 'Mac' : 'Web';
          id = `${plat}_${Math.random().toString(36).slice(2, 8)}`;
          localStorage.setItem(DEBUG_DEVICE_ID_KEY, id);
        }
        return id.replace(/[.#$\[\]\/]/g, '_');
      } catch (_) {
        return 'unknown_dev';
      }
    }
    const debugDeviceId = getDebugDeviceId();

    function readDebugLogs() {
      try {
        const raw = localStorage.getItem(DEBUG_LOG_STORAGE_KEY);
        const arr = raw ? JSON.parse(raw) : [];
        return Array.isArray(arr) ? arr : [];
      } catch (_) {
        return [];
      }
    }

    function flushDebugLogsToCloud() {
      if (!firebaseDb) return;
      try {
        const logs = readDebugLogs();
        firebaseDb.ref(`tip_grade_calculator/jeycub_debug_logs/${debugDeviceId}`).set({
          deviceId: debugDeviceId,
          clientId: clientId,
          syncVersion: SYNC_VERSION,
          updatedAt: Date.now(),
          ua: (navigator.userAgent || '').slice(0, 140),
          logs: logs
        }).catch(() => {});
      } catch (_) {}
    }

    function jeycubDebugLog(tag, data = {}, immediate = false) {
      try {
        const logs = readDebugLogs();
        logs.push({
          t: new Date().toISOString(),
          ts: Date.now(),
          tab: clientId.slice(-6),
          tag: String(tag),
          ...data
        });
        while (logs.length > DEBUG_LOG_MAX) logs.shift();
        localStorage.setItem(DEBUG_LOG_STORAGE_KEY, JSON.stringify(logs));
        if (firebaseDb) {
          clearTimeout(debugLogFlushTimer);
          if (immediate) {
            flushDebugLogsToCloud();
          } else {
            debugLogFlushTimer = setTimeout(flushDebugLogsToCloud, 1500);
          }
        }
      } catch (_) {}
    }

    window.addEventListener('error', (ev) => {
      jeycubDebugLog('js_error', {
        msg: String(ev.message || '').slice(0, 200),
        line: ev.lineno || 0,
        col: ev.colno || 0
      }, true);
    });
    window.addEventListener('unhandledrejection', (ev) => {
      const reason = ev.reason && ev.reason.message ? ev.reason.message : String(ev.reason || '');
      jeycubDebugLog('promise_err', { msg: reason.slice(0, 200) }, true);
    });

    // Profile Storage Key Helpers
    function getExpensesKey(u = activeUser) {
      return (!u || u === 'JeyCub') ? 'jeycub_expenses_data_v1' : `jeycub_expenses_data_v1_${u}`;
    }
    function getWalletsKey(u = activeUser) {
      return (!u || u === 'JeyCub') ? 'utang_tracker_wallets_v1' : `utang_tracker_wallets_v1_${u}`;
    }
    function getDebtsKey(u = activeUser) {
      return (!u || u === 'JeyCub') ? 'utang_tracker_data_v1' : `utang_tracker_data_v1_${u}`;
    }
    function getSettingsKey(u = activeUser) {
      return (!u || u === 'JeyCub') ? 'utang_tracker_settings_v1' : `utang_tracker_settings_v1_${u}`;
    }
    function getProjectedModeKey(u = activeUser) {
      return (!u || u === 'JeyCub') ? 'jeycub_projected_mode' : `jeycub_projected_mode_${u}`;
    }
    function getFirebaseProfilePath(u = activeUser) {
      if (!u || u === 'JeyCub') {
        return 'tip_grade_calculator/jeycub_finance';
      }
      const safeUser = u.replace(/[.#$\[\]/]/g, '_');
      return `tip_grade_calculator/jeycub_finance_profiles/${safeUser}`;
    }

    function initProfiles() {
      try {
        const storedProfiles = localStorage.getItem(STORAGE_KEY_PROFILES);
        if (storedProfiles) {
          const parsed = JSON.parse(storedProfiles);
          if (Array.isArray(parsed) && parsed.length > 0) {
            userProfiles = parsed;
          }
        }
      } catch (e) {}

      try {
        const storedPasswords = localStorage.getItem(STORAGE_KEY_PASSWORDS);
        if (storedPasswords) {
          profilePasswords = JSON.parse(storedPasswords) || {};
        }
      } catch (e) {
        profilePasswords = {};
      }

      try {
        const storedUnlocked = sessionStorage.getItem(STORAGE_KEY_UNLOCKED);
        if (storedUnlocked) {
          unlockedProfiles = JSON.parse(storedUnlocked) || [];
        }
      } catch (e) {
        unlockedProfiles = [];
      }

      if (!userProfiles.includes('JeyCub')) {
        userProfiles.unshift('JeyCub');
      }
      userProfiles = userProfiles.filter(u => u && u.trim());
      localStorage.setItem(STORAGE_KEY_PROFILES, JSON.stringify(userProfiles));

      const urlParams = new URLSearchParams(window.location.search);
      const urlProfile = urlParams.get('profile');
      const savedActiveUser = localStorage.getItem(STORAGE_KEY_ACTIVE_USER);

      if (urlProfile && userProfiles.includes(urlProfile)) {
        activeUser = urlProfile;
      } else if (savedActiveUser && userProfiles.includes(savedActiveUser)) {
        activeUser = savedActiveUser;
      } else {
        activeUser = 'JeyCub';
      }

      localStorage.setItem(STORAGE_KEY_ACTIVE_USER, activeUser);
      recordProfileAccess(activeUser);
      updateProfileUrl();
    }

    function isProfileAuthenticated(u) {
      if (!getProfilePassword(u)) return true;
      return unlockedProfiles.includes(u);
    }

    function markProfileUnlocked(u) {
      if (!u) return;
      if (!unlockedProfiles.includes(u)) {
        unlockedProfiles.push(u);
        try {
          sessionStorage.setItem(STORAGE_KEY_UNLOCKED, JSON.stringify(unlockedProfiles));
        } catch (e) {}
      }
    }

    function revokeProfileAuth(u) {
      unlockedProfiles = unlockedProfiles.filter(p => p !== u);
      try {
        sessionStorage.setItem(STORAGE_KEY_UNLOCKED, JSON.stringify(unlockedProfiles));
      } catch (e) {}
    }

    function getProfilePassword(u) {
      return profilePasswords[u] || '';
    }

    function recordProfileAccess(u) {
      if (!u) return;
      try {
        const raw = localStorage.getItem(STORAGE_KEY_LAST_ACCESSED);
        const map = raw ? JSON.parse(raw) : {};
        const now = Date.now();
        map[u] = now;
        localStorage.setItem(STORAGE_KEY_LAST_ACCESSED, JSON.stringify(map));

        if (firebaseDb) {
          const safeUser = u.replace(/[.#$\[\]]/g, '_');
          firebaseDb.ref(`tip_grade_calculator/jeycub_last_accessed__global/${safeUser}`).set({
            user: u,
            timestamp: now
          }).catch(() => {});
        }
      } catch (e) {}
    }

    function getProfileLastAccessed(u) {
      try {
        const raw = localStorage.getItem(STORAGE_KEY_LAST_ACCESSED);
        if (!raw) return null;
        const map = JSON.parse(raw);
        return map[u] || null;
      } catch (e) {
        return null;
      }
    }

    function formatLastAccessed(ts) {
      if (!ts) {
        return `<div class="accessed-dt"><span class="accessed-empty">Not Accessed</span></div>`;
      }
      const d = new Date(ts);
      if (isNaN(d.getTime())) {
        return `<div class="accessed-dt"><span class="accessed-empty">Not Accessed</span></div>`;
      }
      const dateStr = d.toLocaleDateString('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric'
      });
      const timeStr = d.toLocaleTimeString('en-US', {
        hour: 'numeric',
        minute: '2-digit',
        hour12: true
      });
      return `<div class="accessed-dt"><span class="accessed-date">${dateStr}</span><span class="accessed-time">${timeStr}</span></div>`;
    }

    function updateProfileUrl() {
      try {
        const url = new URL(window.location.href);
        if (activeUser && activeUser !== 'JeyCub') {
          url.searchParams.set('profile', activeUser);
        } else {
          url.searchParams.delete('profile');
        }
        window.history.replaceState({}, '', url.toString());
      } catch (e) {}
    }

    // ==========================================================================
    // THEME CONTROLLER & SYSTEM DEVICE PREFERENCE LISTENER
    // ==========================================================================
    function getSystemTheme() {
      return (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches) ? 'dark' : 'light';
    }

    function updateThemeUI(theme, isUserManual = false) {
      document.documentElement.setAttribute('data-theme', theme);
      if (isUserManual) {
        try {
          localStorage.setItem(THEME_KEY, theme);
          localStorage.setItem(THEME_EXPLICIT_KEY, 'true');
        } catch (e) {}
      }

      const icon = document.getElementById('theme-icon');
      const btn = document.getElementById('theme-toggle');
      if (btn) {
        const titleStr = (theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode') + ' (Hold for Profile Selector)';
        btn.setAttribute('title', titleStr);
        btn.setAttribute('aria-label', titleStr);
      }
      if (icon) {
        icon.className = theme === 'dark' ? 'fa-solid fa-sun' : 'fa-solid fa-moon';
      }
      const fuelBtn = document.getElementById('btn-fuel-theme');
      const fuelIcon = document.getElementById('fuel-theme-icon');
      if (fuelBtn) {
        const fuelTitle = (theme === 'dark' ? 'Switch to Light Mode' : 'Switch to Dark Mode') + ' (Hold to Switch / Add Vehicle)';
        fuelBtn.setAttribute('title', fuelTitle);
        fuelBtn.setAttribute('aria-label', fuelTitle);
      }
      if (fuelIcon) {
        fuelIcon.className = theme === 'dark' ? 'fa-solid fa-sun' : 'fa-solid fa-moon';
      }
    }

    function initTheme() {
      const isExplicit = localStorage.getItem(THEME_EXPLICIT_KEY) === 'true';
      const savedTheme = localStorage.getItem(THEME_KEY);
      const initialTheme = (isExplicit && savedTheme) ? savedTheme : getSystemTheme();
      updateThemeUI(initialTheme, false);

      const themeBtn = document.getElementById('theme-toggle');
      if (themeBtn) {
        let holdTimer = null;
        let isHoldTriggered = false;
        let startX = 0;
        let startY = 0;

        function cancelHold() {
          if (holdTimer) {
            clearTimeout(holdTimer);
            holdTimer = null;
          }
          themeBtn.classList.remove('is-holding-theme');
        }

        themeBtn.addEventListener('pointerdown', (e) => {
          if (e.button !== undefined && e.button !== 0) return; // Primary left click / touch only
          isHoldTriggered = false;
          startX = e.clientX;
          startY = e.clientY;
          themeBtn.classList.add('is-holding-theme');

          holdTimer = setTimeout(() => {
            isHoldTriggered = true;
            cancelHold();
            try {
              if (navigator.vibrate) navigator.vibrate(50);
            } catch (_) {}
            openProfilePromptModal();
          }, 500);
        });

        themeBtn.addEventListener('pointermove', (e) => {
          if (!holdTimer) return;
          const dist = Math.hypot(e.clientX - startX, e.clientY - startY);
          if (dist > 10) {
            cancelHold();
          }
        });

        themeBtn.addEventListener('pointerup', cancelHold);
        themeBtn.addEventListener('pointercancel', cancelHold);
        themeBtn.addEventListener('pointerleave', cancelHold);
        themeBtn.addEventListener('contextmenu', (e) => {
          if (isHoldTriggered) e.preventDefault();
        });

        themeBtn.addEventListener('click', (e) => {
          if (isHoldTriggered) {
            isHoldTriggered = false;
            e.preventDefault();
            e.stopPropagation();
            return;
          }
          cancelHold();
          const currentTheme = document.documentElement.getAttribute('data-theme') || getSystemTheme();
          const nextTheme = currentTheme === 'dark' ? 'light' : 'dark';
          hcRunDarkModeWipe(themeBtn, () => {
            updateThemeUI(nextTheme, true);
            hcCrossfadeIcon(document.getElementById('theme-icon'));
          });
        });
      }

      if (window.matchMedia) {
        const colorSchemeMedia = window.matchMedia('(prefers-color-scheme: dark)');
        const handleSystemThemeChange = (e) => {
          if (localStorage.getItem(THEME_EXPLICIT_KEY) !== 'true') {
            updateThemeUI(e.matches ? 'dark' : 'light', false);
          }
        };
        if (colorSchemeMedia.addEventListener) {
          colorSchemeMedia.addEventListener('change', handleSystemThemeChange);
        } else if (colorSchemeMedia.addListener) {
          colorSchemeMedia.addListener(handleSystemThemeChange);
        }
      }
    }

    // Synchronize Utang card balance with active unpaid Utangs:
    // Borrowing (Income) = you owe money -> negative liability (-amt)
    // Lending (Expense) = someone owes you -> positive receivable (+amt)
    function computeUtangFromItems(items, onlyHidden = false) {
      let totalUtang = 0;
      for (const item of (Array.isArray(items) ? items : [])) {
        if (item && item.wallet === 'utang' && !item.isProjected && !item.isPaid) {
          if (onlyHidden && !item.isHidden) continue;
          const amt = Number(item.amount) || 0;
          if (item.type === 'income') {
            totalUtang -= amt; // Borrowed: you owe this money
          } else {
            totalUtang += amt; // Lent: someone owes you this money
          }
        }
      }
      return roundMoney(totalUtang);
    }

    function syncUtangWalletBalance() {
      const offset = Number(settings && settings.utangManualOffset) || 0;
      wallets.utang = roundMoney(computeUtangFromItems(expenses) + offset);
    }

    // ==========================================================================
    // CLOUD 3-WAY MERGE (prevents stale tabs/devices from reverting newer edits)
    // ==========================================================================
    function financeCanon(v) {
      if (v === null || v === undefined) return undefined;
      if (typeof v === 'number') return isFinite(v) ? Math.round(v * 100) / 100 : undefined;
      if (Array.isArray(v)) {
        const arr = v.map(financeCanon).filter(x => x !== undefined);
        return arr.length ? arr : undefined;
      }
      if (typeof v === 'object') {
        const out = {};
        let n = 0;
        Object.keys(v).sort().forEach(k => {
          const c = financeCanon(v[k]);
          if (c !== undefined) { out[k] = c; n++; }
        });
        return n ? out : undefined;
      }
      return v;
    }
    function financeSame(a, b) {
      return JSON.stringify(financeCanon(a)) === JSON.stringify(financeCanon(b));
    }
    function financeToArr(v) {
      if (Array.isArray(v)) return v.filter(Boolean);
      if (v && typeof v === 'object') return Object.values(v).filter(Boolean);
      return [];
    }

    function threeWayMergeFinance(base, local, remote) {
      base = base || {};
      local = local || {};
      remote = remote || {};

      // Expenses: per-item merge by id
      const mapOf = (arr) => {
        const m = new Map();
        financeToArr(arr).forEach(e => { if (e && e.id !== undefined && e.id !== null) m.set(String(e.id), e); });
        return m;
      };
      const B = mapOf(base.expenses), L = mapOf(local.expenses), R = mapOf(remote.expenses);
      const mergedExpenses = [];
      const seen = new Set();
      const consider = (id) => {
        if (seen.has(id)) return;
        seen.add(id);
        const b = B.get(id), l = L.get(id), r = R.get(id);
        let pick = null;
        if (b) {
          const lChanged = l ? !financeSame(l, b) : true;
          const rChanged = r ? !financeSame(r, b) : true;
          if (l && r) pick = lChanged ? l : r;
          else if (l && !r) pick = lChanged ? l : null; // deleted remotely, keep only if edited locally
          else if (!l && r) pick = rChanged ? r : null; // deleted locally, keep only if edited remotely
        } else {
          pick = l || r; // newly added on either side
        }
        if (pick) mergedExpenses.push(pick);
      };
      financeToArr(local.expenses).forEach(e => {
        if (e.id === undefined || e.id === null) mergedExpenses.push(e);
        else consider(String(e.id));
      });
      financeToArr(remote.expenses).forEach(e => {
        if (e.id !== undefined && e.id !== null) consider(String(e.id));
      });

      // Wallets: apply local deltas (local - base) on top of remote
      const bw = base.wallets || {}, lw = local.wallets || {}, rw = remote.wallets || {};
      const mergedWallets = {};
      new Set([...Object.keys(bw), ...Object.keys(lw), ...Object.keys(rw)]).forEach(k => {
        const inB = bw[k] !== undefined && bw[k] !== null;
        const inL = lw[k] !== undefined && lw[k] !== null;
        const inR = rw[k] !== undefined && rw[k] !== null;
        if (inB && inL && inR) {
          mergedWallets[k] = roundMoney((Number(rw[k]) || 0) + ((Number(lw[k]) || 0) - (Number(bw[k]) || 0)));
        } else if (inL) {
          mergedWallets[k] = roundMoney(Number(lw[k]) || 0);
        } else if (inR && !inB) {
          mergedWallets[k] = roundMoney(Number(rw[k]) || 0);
        }
      });
      // Settings: per-key, local wins only where it actually changed
      const bs = base.settings || {}, ls = local.settings || {}, rs = remote.settings || {};
      const mergedSettings = {};
      new Set([...Object.keys(bs), ...Object.keys(ls), ...Object.keys(rs)]).forEach(k => {
        const val = !financeSame(ls[k], bs[k]) ? ls[k] : rs[k];
        if (val !== undefined) mergedSettings[k] = val;
      });

      const mergedUtangOffset = Number(mergedSettings.utangManualOffset) || 0;
      mergedWallets.utang = roundMoney(computeUtangFromItems(mergedExpenses) + mergedUtangOffset);

      return { expenses: mergedExpenses, wallets: mergedWallets, settings: mergedSettings };
    }

    function getCloudBaseKey(u = activeUser) {
      return (!u || u === 'JeyCub') ? 'jeycub_cloud_base_v1' : `jeycub_cloud_base_v1_${u}`;
    }
    function setLastSyncedCloudBase(doc) {
      try {
        lastSyncedCloudBase = doc ? JSON.parse(JSON.stringify(doc)) : null;
        if (lastSyncedCloudBase) localStorage.setItem(getCloudBaseKey(activeUser), JSON.stringify(lastSyncedCloudBase));
        else localStorage.removeItem(getCloudBaseKey(activeUser));
      } catch (_) {}
    }
    function loadLastSyncedCloudBase() {
      try {
        const raw = localStorage.getItem(getCloudBaseKey(activeUser));
        lastSyncedCloudBase = raw ? JSON.parse(raw) : null;
      } catch (_) {
        lastSyncedCloudBase = null;
      }
    }

    // ==========================================================================
    // DATA PERSISTENCE & HELPERS
    // ==========================================================================
    function loadStorage(user = activeUser) {
      const expensesKey = getExpensesKey(user);
      const walletsKey = getWalletsKey(user);
      const debtsKey = getDebtsKey(user);
      const settingsKey = getSettingsKey(user);
      const projModeKey = getProjectedModeKey(user);

      try {
        const storedExpenses = localStorage.getItem(expensesKey);
        if (storedExpenses !== null) {
          expenses = JSON.parse(storedExpenses) || [];
        } else {
          expenses = [];
        }
      } catch (e) {
        console.error('Failed to load expenses:', e);
        expenses = [];
      }

      try {
        const storedDebts = localStorage.getItem(debtsKey);
        if (storedDebts !== null) {
          debts = JSON.parse(storedDebts) || [];
        } else {
          debts = [];
        }
      } catch (e) {
        console.error('Failed to load debts:', e);
        debts = [];
      }

      try {
        const storedSettings = localStorage.getItem(settingsKey);
        if (storedSettings) {
          settings = { ...DEFAULT_SETTINGS, ...JSON.parse(storedSettings) };
        } else {
          settings = { ...DEFAULT_SETTINGS };
        }
      } catch (e) {
        console.error('Failed to load settings:', e);
        settings = { ...DEFAULT_SETTINGS };
      }
      if (user === 'JeyCub') {
        if (settings.projectedTarget === undefined || settings.projectedTarget === null) {
          settings.projectedTarget = 16000;
        }
      } else {
        if (settings.projectedTarget === undefined || settings.projectedTarget === null) {
          settings.projectedTarget = 0;
        }
      }
      if (settings.projectedBaon === undefined || Number(settings.projectedBaon) <= 0) {
        settings.projectedBaon = 1000;
      }
      if (!settings.lastUsedWallet && expenses.length > 0) {
        const lastExp = expenses.find(e => e.wallet && e.wallet !== 'none');
        if (lastExp) settings.lastUsedWallet = lastExp.wallet;
      }

      try {
        const storedWallets = localStorage.getItem(walletsKey);
        if (storedWallets) {
          wallets = { ...DEFAULT_WALLETS, ...JSON.parse(storedWallets) };
        } else {
          wallets = { ...DEFAULT_WALLETS };
        }
      } catch (e) {
        console.error('Failed to load wallets:', e);
        wallets = { ...DEFAULT_WALLETS };
      }

      // Ensure secondary wallet balance adjustments for any legacy paid items
      let migrationApplied = false;
      expenses.forEach(item => {
        if (item.isProjected) {
          item.wasProjected = true;
        }
        if (item.wallet === 'utang' && item.isPaid && !item.paidApplied && !item.isOffsetSettlement && !item.isProjected) {
          const amt = Number(item.amount) || 0;
          const secWallet = item.paidWallet || item.utangWallet;
          if (item.type === 'income') {
            adjustWallet(secWallet, -amt);
          } else {
            adjustWallet(secWallet, amt);
          }
          item.paidApplied = true;
          migrationApplied = true;
        }
      });

      // Migrations and heals for JeyCub default profile
      if (user === 'JeyCub') {

        expenses.forEach(e => {
          if (!e.isProjected && e.type === 'income' && ((e.title || '').trim().toLowerCase() === 'baon') && e.wallet === 'cash' && e.date && e.date.startsWith('2026-11-22')) {
            e.date = '2026-12-01T08:00:00+08:00';
            e.wasProjected = true;
            e.wasProjectedBaon = true;
            e.convertedFromProjected = true;
            migrationApplied = true;
          }
        });

        const seenBaonDays = new Set();
        const duplicatesToRemove = [];
        expenses.forEach(e => {
          if (!e.isProjected && e.type === 'income' && ((e.title || '').trim().toLowerCase() === 'baon') && e.wallet === 'cash' && e.date) {
            const dayKey = e.date.slice(0, 10);
            if (seenBaonDays.has(dayKey)) {
              duplicatesToRemove.push(e);
            } else {
              seenBaonDays.add(dayKey);
            }
          }
        });
        if (duplicatesToRemove.length > 0) {
          const dupIds = new Set(duplicatesToRemove.map(d => d.id));
          expenses = expenses.filter(e => !dupIds.has(e.id));
          const refundAmt = 1000 * duplicatesToRemove.length;
          wallets.cash = Math.max(0, (Number(wallets.cash) || 0) - refundAmt);
          migrationApplied = true;
        }

        if ((Number(wallets.cash) || 0) < 0) {
          wallets.cash = 0;
          migrationApplied = true;
        }
      }

      syncUtangWalletBalance();
      if (migrationApplied) {
        saveStorage();
      }

      try {
        const storedProjMode = localStorage.getItem(projModeKey);
        if (storedProjMode !== null) {
          isProjectedMode = storedProjMode === 'true';
        } else if (settings && settings.isProjectedMode !== undefined) {
          isProjectedMode = Boolean(settings.isProjectedMode);
        } else {
          isProjectedMode = false;
        }
      } catch (e) {
        isProjectedMode = false;
      }
    }

    function saveStorage(syncToCloud = true, immediateCloud = false) {
      try {
        const expensesKey = getExpensesKey(activeUser);
        const walletsKey = getWalletsKey(activeUser);
        const debtsKey = getDebtsKey(activeUser);
        const settingsKey = getSettingsKey(activeUser);
        const projModeKey = getProjectedModeKey(activeUser);

        localStorage.setItem('jeycub_initialized', 'true');
        localStorage.setItem(debtsKey, JSON.stringify(debts));
        localStorage.setItem(expensesKey, JSON.stringify(expenses));
        localStorage.setItem(settingsKey, JSON.stringify(settings));
        localStorage.setItem(walletsKey, JSON.stringify(wallets));
        localStorage.setItem(projModeKey, isProjectedMode ? 'true' : 'false');
        localStorage.setItem('jeycub_last_updated', Date.now().toString());
      } catch (e) {
        console.error('Failed to save to localStorage:', e);
      }

      if (syncToCloud && !isCloudUpdating) {
        if (immediateCloud) {
          lastLocalSaveAt = Date.now();
          cloudHasSeenV3 = true;
          if (!firebaseDb || !hasReceivedInitialCloudData) {
            pendingLocalSaveBeforeCloudInit = true;
            return;
          }
        }
        if (firebaseDb) {
          saveToCloud(immediateCloud);
        }
      }
    }

    function saveToCloud(immediate = false) {
      if (!firebaseDb || !hasReceivedInitialCloudData) {
        if (immediate) pendingLocalSaveBeforeCloudInit = true;
        return;
      }
      clearTimeout(cloudSyncTimeout);
      hasPendingLocalSave = true;
      lastLocalSaveAt = Date.now();
      cloudHasSeenV3 = true;

      const flush = () => {
        if (!firebaseDb) {
          hasPendingLocalSave = false;
          return;
        }
        try {
          lastLocalSaveAt = Date.now();
          const flushId = ++cloudFlushSeq;
          const localCore = JSON.parse(JSON.stringify({
            expenses: expenses || [],
            wallets: wallets || {},
            settings: settings || {}
          }));
          const baseAtFlush = lastSyncedCloudBase;
          const baseTs = baseAtFlush ? (Number(baseAtFlush.updatedAt) || 0) : 0;
          let mergedFromRemote = false;
          const path = getFirebaseProfilePath(activeUser);

          firebaseDb.ref(path).transaction((current) => {
            mergedFromRemote = false;
            let core = localCore;
            const curTs = current ? (Number(current.updatedAt) || 0) : 0;
            const curVer = current ? (Number(current.syncVersion) || 0) : 0;
            // Cloud changed since this device last synced (another tab/device wrote) -> 3-way merge
            if (current && typeof current === 'object' && baseAtFlush && curVer >= SYNC_VERSION && curTs !== baseTs) {
              core = threeWayMergeFinance(baseAtFlush, localCore, current);
              mergedFromRemote = true;
            }
            const saveTs = Math.max(Date.now(), curTs + 1, lastKnownCloudUpdatedAt + 1);
            return JSON.parse(JSON.stringify({
              expenses: core.expenses || [],
              wallets: core.wallets || {},
              settings: core.settings || {},
              lastSender: clientId,
              syncVersion: SYNC_VERSION,
              updatedAt: saveTs
            }));
          }, null, false).then((result) => {
            hasPendingLocalSave = false;
            pendingLocalSaveBeforeCloudInit = false;
            const committed = result && result.committed && result.snapshot ? result.snapshot.val() : null;
            if (!committed) return;
            const committedTs = Number(committed.updatedAt) || 0;
            if (committedTs > lastKnownCloudUpdatedAt) lastKnownCloudUpdatedAt = committedTs;
            setLastSyncedCloudBase(committed);
            jeycubDebugLog('cloud_push', {
              merged: mergedFromRemote,
              ts: committedTs,
              nExp: financeToArr(committed.expenses).length,
              utang: committed.wallets ? committed.wallets.utang : null,
              gcash: committed.wallets ? committed.wallets.gcash : null,
              cash: committed.wallets ? committed.wallets.cash : null
            });
            // Pull the merged result back in, unless a newer local flush is already in flight
            if (mergedFromRemote && flushId === cloudFlushSeq) {
              isCloudUpdating = true;
              try {
                expenses = financeToArr(committed.expenses);
                wallets = { ...DEFAULT_WALLETS, ...(committed.wallets || {}) };
                settings = { ...DEFAULT_SETTINGS, ...(committed.settings || {}) };
                syncUtangWalletBalance();
                saveStorage(false);
                render();
              } finally {
                isCloudUpdating = false;
              }
            }
          }).catch(err => {
            hasPendingLocalSave = false;
            console.warn('Firebase set error:', err);
            jeycubDebugLog('cloud_push_err', { msg: String(err && err.message ? err.message : err).slice(0, 160) }, true);
            if (typeof showToast === 'function') {
              showToast('Cloud sync failed — kept locally. Check connection.', 'error');
            }
          });
        } catch (e) {
          hasPendingLocalSave = false;
          console.warn('Firebase save error:', e);
        }
      };

      if (immediate) {
        flush();
      } else {
        cloudSyncTimeout = setTimeout(flush, 250);
      }
    }

    function getManilaDateCode(dateObj, index = 1) {
      const d = new Date(dateObj);
      const mm = String(d.getMonth() + 1).padStart(2, '0');
      const dd = String(d.getDate()).padStart(2, '0');
      const yy = String(d.getFullYear()).slice(-2);
      return `${mm}-${dd}-${yy}-G${index}`;
    }

    function formatCurrency(num) {
      let val = Math.trunc(Number(num) || 0);
      if (Object.is(val, -0)) val = 0;
      return '₱' + val.toLocaleString('en-PH', { minimumFractionDigits: 0, maximumFractionDigits: 0 });
    }

    function escapeHtml(str) {
      if (str === null || str === undefined) return '';
      return String(str)
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#039;');
    }

    function calculateDaysPassed(dateString) {
      const past = new Date(dateString);
      const now = new Date();
      const diffTime = Math.abs(now - past);
      return Math.floor(diffTime / (1000 * 60 * 60 * 24));
    }

    function getCategoryIcon(cat) {
      switch (cat) {
        case 'Food & Drinks': return 'fa-solid fa-burger';
        case 'Transportation': return 'fa-solid fa-bus';
        case 'Shopping': return 'fa-solid fa-bag-shopping';
        case 'Bills & Utilities': return 'fa-solid fa-bolt';
        case 'School / Academics': return 'fa-solid fa-graduation-cap';
        case 'Entertainment': return 'fa-solid fa-gamepad';
        case 'Personal': return 'fa-solid fa-heart';
        case 'Income / Top-up': return 'fa-solid fa-money-bill-trend-up';
        case 'Utang': return 'fa-solid fa-hand-holding-dollar';
        default: return 'fa-solid fa-tag';
      }
    }

    // ==========================================================================
    // DISCORD WEBHOOK INTEGRATION
    // ==========================================================================
    async function sendDiscordNotification(title, description, color = 0xea580c, fields = []) {
      if (!settings.discordWebhookUrl) return;

      const payload = {
        embeds: [{
          title: title,
          description: description,
          color: color,
          fields: fields,
          footer: { text: "JeyCub Finance Tracker • Manila GMT+8" },
          timestamp: new Date().toISOString()
        }]
      };

      try {
        await fetch(settings.discordWebhookUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
      } catch (err) {
        console.warn('Discord webhook failed to send:', err);
      }
    }

    // ==========================================================================
    // RENDER FUNCTIONS & STATS
    // ==========================================================================
    function getProjectedWallets() {
      const proj = {
        cash: Number(wallets.cash) || 0,
        maribank: Number(wallets.maribank) || 0,
        bdo: Number(wallets.bdo) || 0,
        gcash: Number(wallets.gcash) || 0,
        utang: Number(wallets.utang) || 0
      };
      for (const item of expenses) {
        if (item.isProjected && item.wallet && item.wallet !== 'none' && proj[item.wallet] !== undefined) {
          const amt = Number(item.amount) || 0;
          if (item.type === 'income') {
            proj[item.wallet] += amt;
          } else {
            proj[item.wallet] -= amt;
          }
        }
        if (item.isProjected && item.wallet === 'utang' && item.utangWallet && item.utangWallet !== 'none' && proj[item.utangWallet] !== undefined) {
          const amt = Number(item.amount) || 0;
          if (item.type === 'income') {
            proj[item.utangWallet] += amt;
          } else {
            proj[item.utangWallet] -= amt;
          }
        }
      }
      return proj;
    }

    let projectedModeTransition = null;
    let projectedLeaveTimer = null;
    let projectedWalletHideTimer = null;

    function toggleProjectedMode() {
      isProjectedMode = !isProjectedMode;
      try {
        localStorage.setItem(getProjectedModeKey(activeUser), isProjectedMode ? 'true' : 'false');
      } catch (e) {}
      settings.isProjectedMode = isProjectedMode;
      hcTriggerSquash(document.getElementById('btn-toggle-projected-mode'));
      if (projectedLeaveTimer) {
        clearTimeout(projectedLeaveTimer);
        projectedLeaveTimer = null;
      }
      if (isProjectedMode) {
        projectedModeTransition = 'in';
        syncProjectedBaonToTarget();
      } else {
        const container = document.getElementById('expenses-timeline-container');
        const leavingItems = container ? container.querySelectorAll('.calendar-day-item.is-projected-only-item') : [];
        const leavingCells = container ? container.querySelectorAll('.calendar-day-cell.is-projected-only-cell') : [];
        if (document.body.classList.contains('is-wide-mode') && (leavingItems.length > 0 || leavingCells.length > 0)) {
          projectedModeTransition = 'out';
          if (typeof syncCustomWalletsUI === 'function') syncCustomWalletsUI();
          updateOverviewStats();
          leavingItems.forEach(el => {
            el.classList.remove('proj-item-enter');
            el.classList.add('proj-item-leave');
          });
          leavingCells.forEach(el => {
            el.classList.remove('proj-cell-enter');
            el.classList.add('proj-cell-leave');
          });
          projectedLeaveTimer = setTimeout(() => {
            projectedLeaveTimer = null;
            projectedModeTransition = null;
            renderExpensesTimeline();
          }, 220);
        } else {
          projectedModeTransition = null;
          render();
        }
      }
      hcCrossfadeIcon(document.querySelector('#hero-stat-label i'));
    }

    function render() {
      if (typeof syncCustomWalletsUI === 'function') syncCustomWalletsUI();
      updateOverviewStats();
      renderExpensesTimeline();
    }

    function syncCustomWalletsUI() {
      const list = Array.isArray(settings.customWallets) ? settings.customWallets : [];
      const grid = document.querySelector('.wallets-grid');
      if (grid) {
        grid.querySelectorAll('.wallet-card[data-custom-wallet="true"]').forEach(el => el.remove());
        const spacerEl = grid.querySelector('.wallets-landscape-spacer');
        const utangCard = grid.querySelector('.wallet-card[data-wallet="utang"]');
        list.forEach(cw => {
          if (wallets[cw.key] === undefined) wallets[cw.key] = 0;
          const card = document.createElement('div');
          card.className = 'wallet-card';
          card.dataset.wallet = cw.key;
          card.dataset.customWallet = 'true';
          card.title = `Click to update ${cw.name} balance`;
          card.onclick = () => editWalletBalance(cw.key);
          card.innerHTML = `
            <div class="wallet-top">
              <span class="wallet-brand">${cw.icon || '💳'} ${escapeHtml(cw.name)}</span>
            </div>
            <div class="wallet-amount mono" id="wallet-val-${cw.key}">₱0</div>
          `;
          const isTuition = /tui?tion/i.test(`${cw.key || ''} ${cw.name || ''}`);
          if (isTuition) {
            card.dataset.isTuition = 'true';
            if (!isProjectedMode) card.style.display = 'none';
            grid.appendChild(card);
          } else if (spacerEl) {
            grid.insertBefore(card, spacerEl);
          } else if (utangCard) {
            grid.insertBefore(card, utangCard);
          } else {
            grid.appendChild(card);
          }
        });
      }
      ['expense-input-wallet', 'expense-input-utang-wallet', 'utang-paid-wallet-select', 'wallet-transfer-to'].forEach(selId => {
        const sel = document.getElementById(selId);
        if (!sel) return;
        sel.querySelectorAll('option[data-custom-wallet="true"]').forEach(o => o.remove());
        const anchor = sel.querySelector('option[value="utang"], option[value="none"]');
        list.forEach(cw => {
          const opt = document.createElement('option');
          opt.value = cw.key;
          opt.textContent = `${cw.icon || '💳'} ${cw.name}`;
          opt.dataset.customWallet = 'true';
          if (anchor) sel.insertBefore(opt, anchor);
          else sel.appendChild(opt);
        });
      });
    }

    function updateOverviewStats() {
      // 1. Wallets & Overall Liquid
      const customList = Array.isArray(settings.customWallets) ? settings.customWallets : [];
      const cash = Number(wallets.cash) || 0;
      const maribank = Number(wallets.maribank) || 0;
      const bdo = Number(wallets.bdo) || 0;
      const gcash = Number(wallets.gcash) || 0;
      const utang = Number(wallets.utang) || 0;
      const isTuitionWallet = (cw) => /tui?tion/i.test(`${cw?.key || ''} ${cw?.name || ''}`);
      const customSum = customList.reduce((acc, cw) => acc + (isTuitionWallet(cw) ? 0 : (Number(wallets[cw.key]) || 0)), 0);
      const totalLiquid = cash + maribank + bdo + gcash + utang + customSum;

      // 2. Projected Calculations derived from main data + projected items
      const projWallets = getProjectedWallets();
      const projCustomSum = customList.reduce((acc, cw) => acc + (isTuitionWallet(cw) ? 0 : (Number(projWallets[cw.key] !== undefined ? projWallets[cw.key] : wallets[cw.key]) || 0)), 0);
      const projTotal = projWallets.cash + projWallets.maribank + projWallets.bdo + projWallets.gcash + projWallets.utang + projCustomSum;
      const netDiff = projTotal - totalLiquid;

      const displayTotal = isProjectedMode ? projTotal : totalLiquid;

      const elCash = document.getElementById('wallet-val-cash');
      const elMari = document.getElementById('wallet-val-maribank');
      const elBdo = document.getElementById('wallet-val-bdo');
      const elGcash = document.getElementById('wallet-val-gcash');
      const elUtang = document.getElementById('wallet-val-utang');
      const elProjectedCard = document.getElementById('wallet-card-projected');
      const elProjectedVal = document.getElementById('wallet-val-projected');
      const elTotal = document.getElementById('wallet-total-sum');
      const elHeroLiquid = document.getElementById('hero-total-liquid');
      const elHeroCard = document.getElementById('hero-overview-card');
      const elHeroLabel = document.getElementById('hero-stat-label');
      const elHeroBadge = document.getElementById('hero-mode-badge');
      const elHeroDiff = document.getElementById('hero-projected-diff');
      const elWalletsTitle = document.getElementById('wallets-title-text');
      const btnToggleProjected = document.getElementById('btn-toggle-projected-mode');
      const btnOpenExpText = document.getElementById('btn-open-expense-text');

      if (elCash) hcSetOdometer(elCash, formatCurrency(wallets.cash));
      if (elMari) hcSetOdometer(elMari, formatCurrency(wallets.maribank));
      if (elBdo) hcSetOdometer(elBdo, formatCurrency(wallets.bdo));
      if (elGcash) hcSetOdometer(elGcash, formatCurrency(wallets.gcash));
      if (elUtang) hcSetOdometer(elUtang, formatCurrency(wallets.utang));
      const elUtangCard = document.querySelector('.wallet-card[data-wallet="utang"]');
      if (elUtangCard) {
        const hasUtang = Math.abs(Number(wallets.utang) || 0) >= 0.005;
        elUtangCard.style.display = hasUtang ? '' : 'none';
      }
      customList.forEach(cw => {
        const elCustom = document.getElementById(`wallet-val-${cw.key}`);
        if (elCustom) hcSetOdometer(elCustom, formatCurrency(wallets[cw.key] || 0));
      });
      const projOnlyCards = [
        elProjectedCard,
        ...document.querySelectorAll('.wallet-card[data-is-tuition="true"], .wallet-card[data-wallet="tution"], .wallet-card[data-wallet="tuition"]')
      ].filter((el, idx, arr) => el && arr.indexOf(el) === idx);
      if (projOnlyCards.length > 0) {
        if (projectedWalletHideTimer) {
          clearTimeout(projectedWalletHideTimer);
          projectedWalletHideTimer = null;
        }
        if (isProjectedMode) {
          projOnlyCards.forEach(card => {
            const wasHidden = card.style.display === 'none';
            if (wasHidden) {
              card.classList.add('proj-wallet-hidden');
              card.style.display = '';
              void card.offsetHeight;
              requestAnimationFrame(() => card.classList.remove('proj-wallet-hidden'));
            } else {
              card.classList.remove('proj-wallet-hidden');
            }
          });
        } else {
          const visibleCards = projOnlyCards.filter(card => card.style.display !== 'none');
          if (visibleCards.length > 0) {
            visibleCards.forEach(card => card.classList.add('proj-wallet-hidden'));
            projectedWalletHideTimer = setTimeout(() => {
              projectedWalletHideTimer = null;
              if (!isProjectedMode) {
                visibleCards.forEach(card => {
                  card.style.display = 'none';
                  card.classList.remove('proj-wallet-hidden');
                });
              }
            }, 300);
          }
        }
      }
      if (elProjectedVal) {
        const projText = (netDiff > 0 ? '+' : '') + formatCurrency(netDiff);
        hcSetOdometer(elProjectedVal, projText);
      }
      if (elTotal) hcSetOdometer(elTotal, formatCurrency(displayTotal));
      if (elHeroLiquid) hcSetOdometer(elHeroLiquid, formatCurrency(displayTotal));
      document.body.classList.toggle('is-projected-mode', Boolean(isProjectedMode));

      if (isProjectedMode) {
        if (elHeroCard) elHeroCard.classList.add('is-projected-mode');
        if (elHeroLabel) elHeroLabel.innerHTML = '<i class="fa-solid fa-wand-magic-sparkles"></i> Net:';
        if (elWalletsTitle) elWalletsTitle.textContent = 'Projected Amount in Accounts';
        if (btnToggleProjected) {
          btnToggleProjected.classList.add('is-active');
          btnToggleProjected.setAttribute('aria-pressed', 'true');
        }
        if (btnOpenExpText) btnOpenExpText.textContent = 'Add Projected';
        const btnOpenExp = document.getElementById('btn-open-expense-bottom');
        if (btnOpenExp) btnOpenExp.title = 'Add Projected';
        if (elHeroLiquid) {
          elHeroLiquid.classList.add('is-clickable');
          elHeroLiquid.setAttribute('tabindex', '0');
          elHeroLiquid.setAttribute('role', 'button');
          elHeroLiquid.title = 'Click to change projected money (or scroll / arrow keys to add/lower)';
        }
      } else {
        if (elHeroCard) elHeroCard.classList.remove('is-projected-mode');
        if (elHeroLabel) elHeroLabel.innerHTML = '<i class="fa-solid fa-coins"></i> Net:';
        if (elWalletsTitle) elWalletsTitle.textContent = 'Amount Left in Accounts';
        if (btnToggleProjected) {
          btnToggleProjected.classList.remove('is-active');
          btnToggleProjected.setAttribute('aria-pressed', 'false');
        }
        if (btnOpenExpText) btnOpenExpText.textContent = 'Add Expense';
        const btnOpenExp = document.getElementById('btn-open-expense-bottom');
        if (btnOpenExp) btnOpenExp.title = 'Add Expense';
        if (elHeroLiquid) {
          elHeroLiquid.classList.remove('is-clickable');
          elHeroLiquid.removeAttribute('tabindex');
          elHeroLiquid.removeAttribute('role');
          elHeroLiquid.title = '';
        }
      }

      // 3. Projected Date of Completion on Hero Card (Single line target date)
      const elCompletionStat = document.getElementById('hero-completion-stat');
      const elCompletionDate = document.getElementById('hero-completion-date');
      const elCompletionSub = document.getElementById('hero-completion-subtext');
      const hideCompletionStatSmooth = () => {
        if (!elCompletionStat || elCompletionStat.style.display === 'none') return;
        clearTimeout(window._projDateHideTimer);
        elCompletionStat.classList.add('proj-date-hidden');
        window._projDateHideTimer = setTimeout(() => {
          window._projDateHideTimer = null;
          if (!isProjectedMode || !(Number(settings.projectedTarget) > 0)) {
            elCompletionStat.style.display = 'none';
            elCompletionStat.classList.remove('proj-date-hidden');
          }
        }, 250);
      };

      if (isProjectedMode) {
        const targetVal = Number(settings.projectedTarget) || 0;
        if (targetVal > 0) {
          const plan = calculateTargetPlan(targetVal);

          if (elCompletionDate) {
            const prevDateText = elCompletionDate.textContent;
            elCompletionDate.textContent = plan.finalDateFormatted;
            if (prevDateText && prevDateText !== '--' && prevDateText !== plan.finalDateFormatted && elCompletionStat && elCompletionStat.style.display !== 'none') {
              elCompletionDate.classList.remove('proj-date-bump');
              void elCompletionDate.offsetWidth;
              elCompletionDate.classList.add('proj-date-bump');
            }
          }
          if (elCompletionStat) {
            clearTimeout(window._projDateHideTimer);
            window._projDateHideTimer = null;
            const goalPct = targetVal > 0 ? Math.max(0, Math.min(100, Math.round((Math.max(0, totalLiquid) / targetVal) * 100))) : 0;
            const remainingGoal = Math.max(0, roundMoney(targetVal - Math.max(0, totalLiquid)));
            const wasReached = elCompletionStat.classList.contains('is-goal-reached');
            const isReached = goalPct >= 100;
            elCompletionStat.style.setProperty('--goal-pct', `${goalPct}%`);
            elCompletionStat.classList.toggle('is-near-goal', goalPct >= 75 && !isReached);
            elCompletionStat.classList.toggle('is-goal-reached', isReached);
            const wasHidden = elCompletionStat.style.display === 'none';
            if (wasHidden) {
              elCompletionStat.classList.add('proj-date-hidden');
              elCompletionStat.style.display = 'inline-flex';
              void elCompletionStat.offsetWidth;
              requestAnimationFrame(() => elCompletionStat.classList.remove('proj-date-hidden'));
            } else {
              elCompletionStat.style.display = 'inline-flex';
              elCompletionStat.classList.remove('proj-date-hidden');
            }
            if (isReached && !wasReached && elCompletionStat.dataset.hcGoalInit === '1') {
              hcTriggerLiquidSlosh(elCompletionStat);
            }
            elCompletionStat.dataset.hcGoalInit = '1';

            if (elCompletionSub) {
              const now = new Date();
              const compDate = plan.completionDate || new Date();
              const diffMs = compDate - now;
              const diffDays = Math.ceil(diffMs / (1000 * 60 * 60 * 24));
              const tipText = isReached
                ? `Goal reached! ${goalPct}% of ${formatCurrency(targetVal)} target`
                : (diffDays > 0
                  ? `Projected: ${plan.finalDateFormatted} (${diffDays}d) • ${formatCurrency(remainingGoal)} left (${goalPct}%)`
                  : `Projected: ${plan.finalDateFormatted} • ${formatCurrency(remainingGoal)} left (${goalPct}%)`);
              elCompletionStat.title = tipText;
              if (elCompletionStat.dataset.jeycubTip !== undefined) {
                elCompletionStat.dataset.jeycubTip = tipText;
              }
              elCompletionSub.style.display = 'none';
            }
          }
        } else {
          hideCompletionStatSmooth();
        }
      } else {
        hideCompletionStatSmooth();
      }

      // 4. Expenses Total & Utang as Expense Total
      const relevantExpenses = isProjectedMode
        ? expenses
        : expenses.filter(item => !item.isProjected);

      const totalExpenses = relevantExpenses
        .filter(item => item.type !== 'income')
        .reduce((sum, item) => sum + (Number(item.amount) || 0), 0);
      const totalUtangExpense = relevantExpenses
        .filter(item => item.type !== 'income' && (item.category === 'Utang' || (item.title || '').toLowerCase().includes('utang')))
        .reduce((sum, item) => sum + (Number(item.amount) || 0), 0);

      const elTotalExp = document.getElementById('stat-total-expenses');
      if (elTotalExp) hcSetOdometer(elTotalExp, formatCurrency(totalExpenses));

      const elBadgeExp = document.getElementById('badge-expenses-count');
      if (elBadgeExp) hcSetOdometer(elBadgeExp, relevantExpenses.length);

      const elUtangCollectibles = document.getElementById('stat-utang-collectibles');
      if (elUtangCollectibles) hcSetOdometer(elUtangCollectibles, formatCurrency(totalUtangExpense));
    }

    let currentEditExpenseId = null;
    let currentExpenseHidden = false;
    let currentExpenseNoStrike = false;

    function updateStrikeExpenseButtonUI(showBtn) {
      const btn = document.getElementById('btn-toggle-strike-expense');
      if (!btn) return;
      if (showBtn !== undefined) {
        btn.style.display = showBtn ? 'inline-flex' : 'none';
      }
      if (currentExpenseNoStrike) {
        btn.style.color = 'var(--accent-primary)';
        btn.style.borderColor = 'var(--accent-primary)';
        btn.title = 'Strikethrough removed (click to restore)';
      } else {
        btn.style.color = 'var(--text-muted)';
        btn.style.borderColor = 'var(--border-color)';
        btn.title = 'Remove strikethrough';
      }
    }

    function updateHideExpenseButtonUI() {
      const btn = document.getElementById('btn-toggle-hide-expense');
      if (!btn) return;
      if (currentExpenseHidden) {
        btn.innerHTML = '<i class="fa-solid fa-eye-slash"></i>';
        btn.style.color = 'var(--accent-primary)';
        btn.title = 'Hidden from normal list (always shown in Projected)';
      } else {
        btn.innerHTML = '<i class="fa-solid fa-eye"></i>';
        btn.style.color = 'var(--text-muted)';
        btn.title = 'Visible in normal list (click to hide)';
      }
    }

    let timelineSavedListScrollTop = 0;

    function renderExpensesTimeline() {
      const container = document.getElementById('expenses-timeline-container');
      if (!container) return;
      const wasListMode = !container.querySelector('.calendar-view-wrap');
      if (wasListMode && container.scrollTop > 0) {
        timelineSavedListScrollTop = container.scrollTop;
      }
      container.innerHTML = '';

      let filtered = isProjectedMode
        ? [...expenses]
        : expenses.filter(item => !item.isProjected && !item.isHidden);

      if (document.body.classList.contains('is-wide-mode')) {
        renderCalendarView(container, filtered);
        projectedModeTransition = null;
        return;
      }

      if (filtered.length === 0) {
        const msg = isProjectedMode ? 'No projected items yet' : 'No expenses recorded yet';
        container.innerHTML = `
          <div class="empty-state">
            <div class="empty-state-icon">
              <i class="fa-solid fa-receipt"></i>
            </div>
            <p class="empty-state-title">${msg}</p>
            <p class="empty-state-desc">Log your daily meals, transport fare, bills, or shopping to see your chronological spending timeline.</p>
            <button type="button" class="btn-primary" onclick="openExpenseModal()" style="margin-top: 0.5rem;">
              <i class="fa-solid fa-plus"></i> ${isProjectedMode ? 'Add Projected' : 'Add First Expense'}
            </button>
          </div>
        `;
        return;
      }

      // Sort descending by date (most recent first)
      filtered.sort((a, b) => new Date(b.date) - new Date(a.date));

      // Render flat compact expense rows directly in the container
      container.innerHTML = filtered.map(item => renderExpenseRow(item)).join('');
      if (timelineSavedListScrollTop > 0) {
        container.scrollTop = timelineSavedListScrollTop;
      }

      // Bind hold & tap listeners to rows
      container.querySelectorAll('.expense-row').forEach(row => {
        const id = row.getAttribute('data-id');
        let pressTimer = null;
        let isLongPress = false;

        const startPress = () => {
          isLongPress = false;
          row.classList.add('is-pressing');
          clearTimeout(pressTimer);
          pressTimer = setTimeout(() => {
            isLongPress = true;
            row.classList.remove('is-pressing');
            if (navigator.vibrate) navigator.vibrate(40);
            openExpenseModalForEdit(id);
          }, 400);
        };

        const cancelPress = () => {
          clearTimeout(pressTimer);
          row.classList.remove('is-pressing');
        };

        row.addEventListener('touchstart', startPress, { passive: true });
        row.addEventListener('touchend', (e) => {
          cancelPress();
          if (isLongPress) {
            e.preventDefault();
          }
        });
        row.addEventListener('touchcancel', cancelPress);
        row.addEventListener('touchmove', cancelPress);

        row.addEventListener('contextmenu', (e) => {
          e.preventDefault();
          cancelPress();
          openExpenseModalForEdit(id);
        });
        row.addEventListener('mousedown', startPress);
        row.addEventListener('mouseup', cancelPress);
        row.addEventListener('mouseleave', cancelPress);

        row.addEventListener('click', (e) => {
          if (!isLongPress) {
            openExpenseModalForEdit(id);
          }
        });
      });
    }

    let calendarCenterWeekOffset = 0;
    let calendarSavedFractionalTopWeek = null;
    let calScrollIdleTimer = 0;
    let calWalletsRevealTimer = 0;
    let calResizeObserver = null;
    let calLastRubberAt = 0;

    window.changeCalendarMonth = function(delta) {
      const vp = document.getElementById('calendar-weeks-viewport');
      if (vp) {
        const rowH = parseFloat(vp.style.getPropertyValue('--cal-row-h')) || (vp.clientHeight / 5) || 120;
        const targetTop = Math.max(0, Math.min(vp.scrollHeight - vp.clientHeight, vp.scrollTop + delta * rowH));
        vp.scrollTo({ top: targetTop, behavior: hcReducedMotion() ? 'auto' : 'smooth' });
        return;
      }
      calendarCenterWeekOffset += delta;
      renderExpensesTimeline();
    };

    window.resetCalendarToToday = function() {
      calendarCenterWeekOffset = 0;
      calendarSavedFractionalTopWeek = null;
      const vp = document.getElementById('calendar-weeks-viewport');
      if (vp && vp.dataset.todayTopIdx !== undefined) {
        const rowH = parseFloat(vp.style.getPropertyValue('--cal-row-h')) || (vp.clientHeight / 5) || 120;
        const targetTop = Number(vp.dataset.todayTopIdx) * rowH;
        vp.scrollTo({ top: targetTop, behavior: hcReducedMotion() ? 'auto' : 'smooth' });
        const todayPill = document.getElementById('btn-cal-return-today');
        if (todayPill) hcTriggerSquash(todayPill);
        return;
      }
      renderExpensesTimeline();
    };

    window.openExpenseModalForDate = function(ymd) {
      openExpenseModal();
      const dtEl = document.getElementById('expense-input-datetime');
      if (dtEl && ymd) {
        const now = new Date();
        const hh = String(now.getHours()).padStart(2, '0');
        const mm = String(now.getMinutes()).padStart(2, '0');
        dtEl.value = `${ymd}T${hh}:${mm}`;
        if (typeof syncDatetimeTriggerDisplay === 'function') syncDatetimeTriggerDisplay();
      }
    };

    function renderCalendarView(container, items) {
      // Preserve current scroll position as a fractional week index across re-renders
      const prevVp = container.querySelector('#calendar-weeks-viewport');
      if (prevVp && prevVp.dataset.firstWeekOffset !== undefined) {
        const prevRowH = parseFloat(prevVp.style.getPropertyValue('--cal-row-h')) || (prevVp.clientHeight / 5) || 120;
        if (prevRowH > 0) {
          calendarSavedFractionalTopWeek = Number(prevVp.dataset.firstWeekOffset) + (prevVp.scrollTop / prevRowH);
        }
      }
      if (calResizeObserver) {
        try { calResizeObserver.disconnect(); } catch (_) {}
        calResizeObserver = null;
      }

      const itemsByYmd = new Map();
      items.forEach(item => {
        const ymd = getLocalYMD(item.date) || (item.date ? String(item.date).slice(0, 10) : '');
        if (!ymd) return;
        if (!itemsByYmd.has(ymd)) itemsByYmd.set(ymd, []);
        itemsByYmd.get(ymd).push(item);
      });

      const now = new Date();
      const todayYmd = getLocalYMD(now);
      const currentWeekSunday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - now.getDay());
      let minAllowedOffset = 0;
      let maxAllowedOffset = 0;
      if (items.length > 0) {
        let minTime = Infinity;
        let maxTime = -Infinity;
        items.forEach(item => {
          const t = new Date(item.date).getTime();
          if (!isNaN(t)) {
            if (t < minTime) minTime = t;
            if (t > maxTime) maxTime = t;
          }
        });
        if (minTime !== Infinity && maxTime !== -Infinity) {
          const minD = new Date(minTime);
          const maxD = new Date(maxTime);
          const minSun = new Date(minD.getFullYear(), minD.getMonth(), minD.getDate() - minD.getDay());
          const maxSun = new Date(maxD.getFullYear(), maxD.getMonth(), maxD.getDate() - maxD.getDay());
          minAllowedOffset = Math.min(0, Math.round((minSun - currentWeekSunday) / (7 * 86400000)) + 2);
          maxAllowedOffset = Math.max(0, Math.round((maxSun - currentWeekSunday) / (7 * 86400000)));
        }
      }

      // Clamp total span sensibly (up to ±104 weeks) so DOM always stays silky 120fps
      minAllowedOffset = Math.max(-104, minAllowedOffset);
      maxAllowedOffset = isProjectedMode ? Math.min(104, maxAllowedOffset) : 0;
      calendarCenterWeekOffset = Math.max(minAllowedOffset, Math.min(maxAllowedOffset, calendarCenterWeekOffset));

      // Continuous range: 2 weeks before earliest center -> 2 weeks after latest center
      const firstWeekOffset = minAllowedOffset - 2;
      const lastWeekOffset = maxAllowedOffset + 2;
      const totalWeeks = (lastWeekOffset - firstWeekOffset) + 1;
      const todayTopIdx = Math.max(0, (-2) - firstWeekOffset);

      const weekdays = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
      let weeksHtml = '';
      let prevWeekLastMonthKey = null;
      let initialMonthLabel = '';

      for (let idx = 0; idx < totalWeeks; idx++) {
        const weekOffset = firstWeekOffset + idx;
        const weekSun = new Date(
          currentWeekSunday.getFullYear(),
          currentWeekSunday.getMonth(),
          currentWeekSunday.getDate() + (weekOffset * 7)
        );
        const weekDates = [];
        for (let d = 0; d < 7; d++) {
          weekDates.push(new Date(weekSun.getFullYear(), weekSun.getMonth(), weekSun.getDate() + d));
        }

        const firstDayMatch = weekDates.find(dt => dt.getDate() === 1);
        const sunMonthKey = `${weekDates[0].getFullYear()}-${weekDates[0].getMonth()}`;
        const sunMonthLabel = weekDates[0].toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
        let monthHeaderText = '';
        let monthStartCol = 1;
        let isMidWeekSplit = false;
        let isSunMonthStart = false;

        if (firstDayMatch && firstDayMatch.getDay() > 0) {
          monthHeaderText = firstDayMatch.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
          monthStartCol = firstDayMatch.getDay() + 1;
          isMidWeekSplit = true;
        } else if (firstDayMatch && firstDayMatch.getDay() === 0) {
          monthHeaderText = firstDayMatch.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
          monthStartCol = 1;
          isSunMonthStart = idx > 0;
        } else if (prevWeekLastMonthKey && sunMonthKey !== prevWeekLastMonthKey) {
          monthHeaderText = sunMonthLabel;
          monthStartCol = 1;
          isSunMonthStart = idx > 0;
        }

        if (idx === todayTopIdx) {
          initialMonthLabel = sunMonthLabel;
        }

        const isCurrentWeek = weekDates.some(dt => getLocalYMD(dt) === todayYmd);
        prevWeekLastMonthKey = `${weekDates[6].getFullYear()}-${weekDates[6].getMonth()}`;

        let rowCellsHtml = '';
        for (let d = 0; d < 7; d++) {
          const cellDate = weekDates[d];
          const ymd = getLocalYMD(cellDate);
          const isToday = ymd === todayYmd;
          const dayItems = itemsByYmd.get(ymd) || [];
          dayItems.sort((a, b) => new Date(a.date) - new Date(b.date));

          const animateProjIn = projectedModeTransition === 'in';
          const itemsHtml = dayItems.map((item, itemIdx) => {
            const isIncome = item.type === 'income';
            const isProj = Boolean(item.isProjected);
            const isPaid = Boolean(item.isPaid) && !item.noStrikethrough;
            const isProjOnly = Boolean(item.isProjected || item.isHidden);
            const prefix = isIncome ? '+' : '-';
            const enterCls = (animateProjIn && isProjOnly) ? ' proj-item-enter' : '';
            const enterStyle = (animateProjIn && isProjOnly) ? ` style="animation-delay: ${Math.min(itemIdx * 25, 120)}ms;"` : '';
            return `
              <div class="calendar-day-item ${isProj ? 'is-projected' : ''} ${isPaid ? 'is-paid' : ''} ${isProjOnly ? 'is-projected-only-item' : ''}${enterCls}"${enterStyle} onclick="openExpenseModalForEdit('${item.id}')" title="${escapeHtml(item.title)} (${prefix}${formatCurrency(item.amount)})">
                <div class="calendar-day-item-title">
                  ${isProj ? '<i class="fa-solid fa-clock" style="color: var(--accent-primary); font-size: 0.62rem; flex-shrink: 0;"></i>' : ''}
                  <span>${escapeHtml(item.title)}</span>
                </div>
                <span class="calendar-day-item-amt ${isIncome ? 'is-income' : ''}">${prefix}${formatCurrency(item.amount)}</span>
              </div>
            `;
          }).join('');

          const isEmpty = dayItems.length === 0;
          const isProjOnlyCell = !isEmpty && dayItems.every(item => item.isProjected || item.isHidden);
          const cellEnterCls = (animateProjIn && isProjOnlyCell) ? ' proj-cell-enter' : '';
          const cellHtml = `
            <div class="calendar-day-cell ${isCurrentWeek ? 'is-current-week' : ''} ${isToday ? 'is-today' : ''} ${isEmpty ? 'is-empty' : ''} ${isProjOnlyCell ? 'is-projected-only-cell' : ''}${cellEnterCls}" data-ymd="${ymd}">
              <div class="calendar-day-top">
                <span class="calendar-day-num">${cellDate.getDate()}</span>
              </div>
              <div class="calendar-day-items">${itemsHtml}</div>
            </div>
          `;

          if (isMidWeekSplit) {
            const colIndex = d + 1;
            if (colIndex < monthStartCol) {
              rowCellsHtml += `
                <div class="calendar-split-col is-old-month">
                  ${cellHtml}
                  <div class="calendar-split-bar"></div>
                </div>
              `;
            } else {
              const isStart = colIndex === monthStartCol;
              rowCellsHtml += `
                <div class="calendar-split-col ${isStart ? 'is-new-month-first' : ''}">
                  <div class="calendar-split-bar is-new-month ${isStart ? 'is-new-month-start' : ''}">${isStart ? monthHeaderText : ''}</div>
                  ${cellHtml}
                </div>
              `;
            }
          } else {
            rowCellsHtml += cellHtml;
          }
        }

        const dividerHtml = isSunMonthStart
          ? `<div class="calendar-week-month-divider"><span class="calendar-week-month-label" style="grid-column: 1 / -1;">${monthHeaderText}</span></div>`
          : '';

        weeksHtml += `
          <div class="calendar-week-row ${isSunMonthStart ? 'is-month-start-row' : ''}" data-week-offset="${weekOffset}" data-month-label="${escapeHtml(sunMonthLabel)}">
            ${dividerHtml}
            <div class="calendar-week-cells">${rowCellsHtml}</div>
          </div>
        `;
      }

      if (!initialMonthLabel) {
        initialMonthLabel = now.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
      }

      container.innerHTML = `
        <div class="calendar-view-wrap">
          <div class="calendar-grid-scroll">
            <div class="calendar-grid-inner">
              <div class="calendar-weekdays">
                ${weekdays.map(w => `<div class="calendar-weekday">${w}</div>`).join('')}
              </div>
              <div class="calendar-active-month-bar" id="calendar-active-month-bar">
                <span class="calendar-active-month-text" id="calendar-active-month-text">${escapeHtml(initialMonthLabel)}</span>
              </div>
              <div class="calendar-weeks-viewport" id="calendar-weeks-viewport" data-first-week-offset="${firstWeekOffset}" data-today-top-idx="${todayTopIdx}">
                ${weeksHtml}
              </div>
            </div>
          </div>
          <button type="button" class="calendar-return-today-pill" id="btn-cal-return-today" onclick="resetCalendarToToday()" title="Scroll back to Today">
            <i class="fa-solid fa-calendar-day"></i> Today
          </button>
        </div>
      `;

      const vp = container.querySelector('#calendar-weeks-viewport');
      const monthTextEl = container.querySelector('#calendar-active-month-text');
      const todayPillEl = container.querySelector('#btn-cal-return-today');
      if (!vp) return;

      const weekRowEls = Array.from(vp.querySelectorAll('.calendar-week-row'));
      let currentRowH = 120;

      const syncRowHeight = (restorePos = false) => {
        const vpH = vp.clientHeight;
        if (!vpH) return;
        const isCompact = window.innerHeight <= 540 || window.innerWidth <= 680;
        const minH = isCompact ? 46 : 76;
        const nextRowH = Math.max(minH, vpH / 5);
        const prevRowH = currentRowH;
        const fracTop = restorePos && prevRowH > 0 ? (vp.scrollTop / prevRowH) : null;
        currentRowH = nextRowH;
        vp.style.setProperty('--cal-row-h', `${nextRowH.toFixed(2)}px`);
        if (fracTop !== null) {
          vp.scrollTop = fracTop * nextRowH;
        }
      };

      const syncScrollState = (markActiveScrolling = false) => {
        if (!currentRowH) return;
        const topIdxFloat = vp.scrollTop / currentRowH;
        const topIdx = Math.max(0, Math.min(weekRowEls.length - 1, Math.round(topIdxFloat)));
        const topWeekOffset = firstWeekOffset + topIdx;
        calendarCenterWeekOffset = topWeekOffset + 2;
        calendarSavedFractionalTopWeek = firstWeekOffset + topIdxFloat;

        const todayScrollTop = todayTopIdx * currentRowH;
        const distFromToday = Math.abs(vp.scrollTop - todayScrollTop);
        const isOffToday = distFromToday > currentRowH * 0.45;
        if (isOffToday) {
          clearTimeout(calWalletsRevealTimer);
          calWalletsRevealTimer = 0;
          document.body.classList.add('is-calendar-scrolled');
        } else if (!isProjectedMode || !markActiveScrolling || !document.body.classList.contains('is-calendar-scrolled')) {
          clearTimeout(calWalletsRevealTimer);
          calWalletsRevealTimer = 0;
          document.body.classList.remove('is-calendar-scrolled');
          document.body.classList.remove('is-wallets-force-shown');
        } else {
          clearTimeout(calWalletsRevealTimer);
          calWalletsRevealTimer = setTimeout(() => {
            calWalletsRevealTimer = 0;
            const curDist = Math.abs(vp.scrollTop - todayTopIdx * currentRowH);
            if (curDist <= currentRowH * 0.45) {
              document.body.classList.remove('is-calendar-scrolled');
            }
          }, 1600);
        }

        if (todayPillEl) {
          todayPillEl.classList.toggle('is-visible', distFromToday > currentRowH * 1.4);
        }

        const activeRow = weekRowEls[topIdx];
        if (activeRow && monthTextEl) {
          const nextMonth = activeRow.getAttribute('data-month-label') || '';
          if (nextMonth && monthTextEl.textContent !== nextMonth) {
            monthTextEl.textContent = nextMonth;
            if (!hcReducedMotion()) {
              monthTextEl.classList.remove('is-updating');
              void monthTextEl.offsetWidth;
              monthTextEl.classList.add('is-updating');
            }
          }
        }

        if (markActiveScrolling) {
          document.body.classList.add('is-calendar-scrolling');
          clearTimeout(calScrollIdleTimer);
          calScrollIdleTimer = setTimeout(() => {
            document.body.classList.remove('is-calendar-scrolling');
          }, 750);
        }
      };

      // Prevent iOS/iPadOS Safari rubber-band overscroll past first/last week
      let calEdgeStartY = 0;
      vp.addEventListener('touchstart', (e) => {
        if (e.touches && e.touches.length === 1) calEdgeStartY = e.touches[0].clientY;
      }, { passive: true });
      vp.addEventListener('touchmove', (e) => {
        if (!e.touches || e.touches.length !== 1) return;
        const dy = e.touches[0].clientY - calEdgeStartY;
        const atTop = vp.scrollTop <= 0;
        const atBottom = Math.ceil(vp.scrollTop + vp.clientHeight) >= vp.scrollHeight;
        if ((atTop && dy > 0) || (atBottom && dy < 0)) {
          if (e.cancelable) e.preventDefault();
        }
      }, { passive: false });

      // Double-click / double-tap any calendar cell date to add an expense for that date
      vp.addEventListener('dblclick', (e) => {
        if (e.target.closest('.calendar-day-item')) return;
        const cell = e.target.closest('.calendar-day-cell[data-ymd]');
        if (cell && cell.dataset.ymd) {
          openExpenseModalForDate(cell.dataset.ymd);
        }
      });
      let lastCellTapAt = 0;
      let lastCellTapYmd = '';
      let cellTouchStartY = 0;
      let cellTouchMoved = false;
      vp.addEventListener('touchstart', (e) => {
        if (e.touches && e.touches.length === 1) {
          cellTouchStartY = e.touches[0].clientY;
          cellTouchMoved = false;
        }
      }, { passive: true });
      vp.addEventListener('touchmove', (e) => {
        if (e.touches && e.touches.length === 1 && Math.abs(e.touches[0].clientY - cellTouchStartY) > 8) {
          cellTouchMoved = true;
        }
      }, { passive: true });
      vp.addEventListener('touchend', (e) => {
        if (cellTouchMoved || e.target.closest('.calendar-day-item')) return;
        const cell = e.target.closest('.calendar-day-cell[data-ymd]');
        if (!cell || !cell.dataset.ymd) return;
        const nowTap = Date.now();
        if (cell.dataset.ymd === lastCellTapYmd && (nowTap - lastCellTapAt) < 320) {
          lastCellTapAt = 0;
          lastCellTapYmd = '';
          e.preventDefault();
          openExpenseModalForDate(cell.dataset.ymd);
        } else {
          lastCellTapAt = nowTap;
          lastCellTapYmd = cell.dataset.ymd;
        }
      }, { passive: false });

      // Initial sizing & scroll positioning (instant, no flicker)
      syncRowHeight(false);
      const targetTopIdxFloat = calendarSavedFractionalTopWeek !== null
        ? (calendarSavedFractionalTopWeek - firstWeekOffset)
        : (calendarCenterWeekOffset - 2 - firstWeekOffset);
      const clampedIdxFloat = Math.max(0, Math.min(Math.max(0, totalWeeks - 5), targetTopIdxFloat));
      vp.scrollTop = clampedIdxFloat * currentRowH;
      syncScrollState(false);

      // Re-sync cleanly once layout settles & on viewport resizes
      requestAnimationFrame(() => {
        syncRowHeight(false);
        vp.scrollTop = clampedIdxFloat * currentRowH;
        syncScrollState(false);
        if (typeof window.fitCalendarCellItems === 'function') window.fitCalendarCellItems();
      });

      if (typeof ResizeObserver === 'function') {
        calResizeObserver = new ResizeObserver(() => {
          syncRowHeight(true);
          if (typeof window.fitCalendarCellItems === 'function') window.fitCalendarCellItems();
        });
        calResizeObserver.observe(vp);
      }

      let scrollRaf = 0;
      vp.addEventListener('scroll', () => {
        if (scrollRaf) return;
        scrollRaf = requestAnimationFrame(() => {
          scrollRaf = 0;
          syncScrollState(true);
        });
      }, { passive: true });

      // Desktop boundary rubber-band polish when wheeling past earliest/latest week
      vp.addEventListener('wheel', (e) => {
        if (hcReducedMotion() || Math.abs(e.deltaY) < Math.abs(e.deltaX)) return;
        const dayItems = e.target.closest('.calendar-day-items');
        if (dayItems && dayItems.scrollHeight > dayItems.clientHeight + 1) return;
        const maxScroll = Math.max(0, vp.scrollHeight - vp.clientHeight);
        const nowTs = Date.now();
        if (nowTs - calLastRubberAt < 420) return;
        if (e.deltaY < -8 && vp.scrollTop <= 1) {
          calLastRubberAt = nowTs;
          vp.classList.remove('hc-rubber-top', 'hc-rubber-bottom');
          void vp.offsetWidth;
          vp.classList.add('hc-rubber-top');
          setTimeout(() => vp.classList.remove('hc-rubber-top'), 380);
        } else if (e.deltaY > 8 && vp.scrollTop >= maxScroll - 1) {
          calLastRubberAt = nowTs;
          vp.classList.remove('hc-rubber-top', 'hc-rubber-bottom');
          void vp.offsetWidth;
          vp.classList.add('hc-rubber-bottom');
          setTimeout(() => vp.classList.remove('hc-rubber-bottom'), 380);
        }
      }, { passive: true });
    }

    function renderExpenseRow(item) {
      const isIncome = item.type === 'income';
      const isProjected = Boolean(item.isProjected);
      const d = new Date(item.date);
      const dateStr = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
      const timeStr = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' });
      const walletNames = {
        cash: 'Cash',
        maribank: 'MariBank',
        bdo: 'BDO',
        gcash: 'GCash',
        utang: 'Utang',
        none: 'None'
      };
      let walletLabel = walletNames[item.wallet] || item.wallet || 'Cash';
      if (item.wallet === 'utang' && item.utangWallet && item.utangWallet !== 'none') {
        walletLabel = `Utang (${walletNames[item.utangWallet] || item.utangWallet})`;
      }
      let displaySubLabel = walletLabel;
      if (item.wallet === 'utang' && item.debtor && item.debtor.toLowerCase() !== (item.title || '').trim().toLowerCase()) {
        displaySubLabel = `${walletLabel} &bull; <span style="color: var(--accent-primary); font-weight: 700;">${escapeHtml(item.debtor)}</span>`;
      }
      const isUtang = item.wallet === 'utang';
      const isPaid = Boolean(item.isPaid);
      const showStrike = isPaid && !item.noStrikethrough;
      const isHiddenItem = Boolean(item.isHidden);
      // Expenses and Lending are negative (-), Income and Borrowing are positive (+)
      const showAsPositive = isIncome;
      const amountPrefix = showAsPositive ? '+' : '-';
      const amountClass = showAsPositive ? 'expense-item-amount is-income mono' : 'expense-item-amount mono';
      const paidClass = showStrike ? 'is-paid' : '';
      const rowClass = `${isProjected ? 'expense-row is-projected-item' : 'expense-row'} ${paidClass}`.trim();

      return `
        <div class="${rowClass}" data-id="${item.id}" title="${isProjected ? 'Projected • ' : ''}${isHiddenItem ? 'Hidden in normal view • ' : ''}${isPaid ? 'Paid • ' : ''}Tap or hold to edit/delete">
          <div class="expense-line-1">
            <span class="expense-item-name" style="display: flex; align-items: center; gap: 0.35rem; min-width: 0; overflow: hidden;">
              ${isProjected ? '<i class="fa-solid fa-clock" title="Projected" style="color: var(--accent-primary); font-size: 0.75rem; flex-shrink: 0;"></i>' : ''}
              ${isHiddenItem ? '<i class="fa-solid fa-eye-slash" title="Hidden from normal list (still counted in wallets & Utang)" style="color: var(--text-muted); font-size: 0.72rem; flex-shrink: 0;"></i>' : ''}
              <span style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap; ${showStrike ? 'text-decoration: line-through; color: var(--text-muted);' : ''}">${escapeHtml(item.title)}</span>
              ${isPaid ? '<span class="badge-paid-tag"><i class="fa-solid fa-check"></i> Paid</span>' : ''}
            </span>
            <span class="${amountClass}" style="${showStrike ? 'text-decoration: line-through !important; opacity: 0.65;' : ''}">${amountPrefix}${formatCurrency(item.amount)}</span>
          </div>
          <div class="expense-line-2">
            <span class="wallet-source-mini">${displaySubLabel}</span>
            <span>&bull;</span>
            <span>${isProjectedMode ? `${dateStr}, ${timeStr}` : dateStr}</span>
          </div>
        </div>
      `;
    }

    // ==========================================================================
    // PROJECTED BAON SCHEDULE & TARGET ADJUSTMENT
    // ==========================================================================
    function isAutoGeneratedBaon(item) {
      return Boolean(
        item &&
        item.isProjected &&
        item.type === 'income' &&
        String(item.id).startsWith('exp_proj_baon_') &&
        !item.isCustomized &&
        item.wallet === 'cash' &&
        (item.title || '').trim().toLowerCase() === 'baon'
      );
    }

    function getLocalYMD(dateInput) {
      const d = new Date(dateInput);
      if (isNaN(d.getTime())) return '';
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }

    function getWeekTuesdayYMD(dateInput) {
      const d = new Date(dateInput);
      if (isNaN(d.getTime())) return '';
      const day = d.getDay(); // 0=Sun, 1=Mon, 2=Tue, ...
      const diffToTuesday = day === 0 ? -5 : (2 - day);
      d.setDate(d.getDate() + diffToTuesday);
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    }

    function markBaonDateSkipped(dateStr) {
      const ymd = dateStr ? String(dateStr).slice(0, 10) : '';
      if (!ymd) return;
      if (!Array.isArray(settings.skippedBaonDates)) settings.skippedBaonDates = [];
      if (!settings.skippedBaonDates.includes(ymd)) {
        settings.skippedBaonDates.push(ymd);
      }
    }

    function getScheduleTuesdays(count) {
      const tuesdays = [];
      let curr = new Date('2026-12-01T08:00:00+08:00');

      // Check which Tuesdays already have a Baon fulfilled, manually planned, or skipped/deleted
      const occupiedBaonDates = new Set();
      if (Array.isArray(settings.skippedBaonDates)) {
        settings.skippedBaonDates.forEach(d => {
          if (d) occupiedBaonDates.add(String(d).slice(0, 10));
        });
      }
      if (Array.isArray(expenses)) {
        expenses.forEach(e => {
          const isBaonTitle = ((e.title || '').trim().toLowerCase() === 'baon') || Boolean(e.wasProjectedBaon);
          const isIncome = e.type === 'income';
          if (!isIncome || !isBaonTitle || !e.date) return;

          // 1. Fulfilled actual Baon
          if (!e.isProjected || e.convertedFromProjected) {
            if (e.scheduledBaonDate) occupiedBaonDates.add(String(e.scheduledBaonDate).slice(0, 10));
            occupiedBaonDates.add(getLocalYMD(e.date) || e.date.slice(0, 10));
            const weekTue = getWeekTuesdayYMD(e.date);
            if (weekTue) occupiedBaonDates.add(weekTue);
          }
          // 2. Manual or user-customized projected Baon
          else if (!isAutoGeneratedBaon(e)) {
            if (e.scheduledBaonDate) occupiedBaonDates.add(String(e.scheduledBaonDate).slice(0, 10));
            occupiedBaonDates.add(getLocalYMD(e.date) || e.date.slice(0, 10));
            const weekTue = getWeekTuesdayYMD(e.date);
            if (weekTue) occupiedBaonDates.add(weekTue);
          }
        });
      }

      while (tuesdays.length < count) {
        const y = curr.getFullYear();
        const m = curr.getMonth() + 1;
        const d = curr.getDate();
        const dateStr = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;

        // Check TIP school breaks
        let isBreak = false;
        // Christmas Break: Dec 20, 2026 - Jan 03, 2027
        if (dateStr >= '2026-12-20' && dateStr <= '2027-01-03') {
          isBreak = true;
        }
        // Semestral Break: Apr 15, 2027 - May 02, 2027
        else if (dateStr >= '2027-04-15' && dateStr <= '2027-05-02') {
          isBreak = true;
        }
        // Summer Break: Jun 12, 2027 - Jul 04, 2027
        else if (dateStr >= '2027-06-12' && dateStr <= '2027-07-04') {
          isBreak = true;
        }

        if (!isBreak && !occupiedBaonDates.has(dateStr)) {
          tuesdays.push(dateStr);
        }
        curr.setDate(curr.getDate() + 7);
      }
      return tuesdays;
    }

    function adjustProjectedBaon(newCount) {
      newCount = Math.max(0, parseInt(newCount, 10) || 0);
      const baonAmount = Number(settings.projectedBaon) > 0 ? Number(settings.projectedBaon) : 1000;

      // Separate auto-generated Baons from user-created/customized items
      const existingAutoBaons = expenses.filter(isAutoGeneratedBaon);
      const otherExpenses = expenses.filter(item => !isAutoGeneratedBaon(item));

      // Index existing auto-baons by date (YYYY-MM-DD)
      const existingAutoBaonByDate = new Map();
      existingAutoBaons.forEach(item => {
        const d = item.date ? item.date.slice(0, 10) : '';
        if (d && !existingAutoBaonByDate.has(d)) {
          item.amount = baonAmount;
          existingAutoBaonByDate.set(d, item);
        }
      });

      const dates = getScheduleTuesdays(newCount);
      const nowIso = new Date().toISOString();

      const newAutoBaonItems = dates.map((dStr, idx) => {
        const existing = existingAutoBaonByDate.get(dStr);
        if (existing) {
          existing.amount = baonAmount;
          return existing;
        }

        const ts = new Date(`${dStr}T08:00:00+08:00`).getTime();
        return {
          id: `exp_proj_baon_${idx + 1}_${ts}`,
          title: 'Baon',
          amount: baonAmount,
          type: 'income',
          wallet: 'cash',
          category: 'Income / Top-up',
          date: `${dStr}T08:00:00+08:00`,
          scheduledBaonDate: dStr,
          isProjected: true,
          wasProjected: true,
          createdAt: nowIso
        };
      });

      expenses = [...newAutoBaonItems, ...otherExpenses];
      saveStorage(true);
      render();
    }

    function stepProjectedBaon(step) {
      const currentAutoCount = expenses.filter(isAutoGeneratedBaon).length;
      const nextCount = Math.max(0, currentAutoCount + step);
      adjustProjectedBaon(nextCount);
      const projWallets = getProjectedWallets();
      const newTotal = projWallets.cash + projWallets.maribank + projWallets.bdo + projWallets.gcash + projWallets.utang;
      settings.projectedTarget = Math.round(newTotal);
      saveStorage(true);
    }

    function calculateTargetPlan(desiredTarget, customBaon = null) {
      desiredTarget = Number(desiredTarget) || 0;
      const baonAmount = (customBaon !== null && Number(customBaon) > 0)
        ? Number(customBaon)
        : (Number(settings.projectedBaon) > 0 ? Number(settings.projectedBaon) : 1000);

      const currentLiquid = (Number(wallets.cash) || 0) + 
                            (Number(wallets.maribank) || 0) + 
                            (Number(wallets.bdo) || 0) + 
                            (Number(wallets.gcash) || 0) + 
                            (Number(wallets.utang) || 0);

      // Rule: Cover ALL future projected expenses first before counting savings toward the goal.
      // Separate non-auto-generated projected income from all projected expenses.
      let futureExpenses = 0;
      let manualProjIncome = 0;
      for (const item of expenses) {
        if (!item.isProjected) continue;
        const amt = Number(item.amount) || 0;
        if (item.type !== 'income') {
          futureExpenses += amt;
        } else if (!isAutoGeneratedBaon(item)) {
          manualProjIncome += amt;
        }
      }

      const netAfterFutureExpenses = currentLiquid - futureExpenses;
      const base = netAfterFutureExpenses + manualProjIncome;

      if (desiredTarget <= 0) {
        return {
          neededWeeks: 0,
          finalDateStr: null,
          finalDateFormatted: '',
          completionDate: null,
          projectedTotal: base,
          desiredTarget: 0,
          base,
          neededFromAutoBaon: 0
        };
      }

      const neededFromAutoBaon = Math.max(0, desiredTarget - base);
      const neededWeeks = Math.ceil(neededFromAutoBaon / baonAmount);
      const dates = getScheduleTuesdays(neededWeeks);
      const finalDateStr = dates.length > 0 ? dates[dates.length - 1] : null;

      let finalDateFormatted = 'Today (Already met)';
      let compDate = new Date();

      if (finalDateStr) {
        compDate = new Date(`${finalDateStr}T08:00:00+08:00`);
        finalDateFormatted = compDate.toLocaleDateString('en-US', {
          month: 'short',
          day: 'numeric',
          year: 'numeric'
        });
      } else if (neededWeeks === 0 && netAfterFutureExpenses < desiredTarget) {
        const manualIncomes = expenses
          .filter(item => item.isProjected && item.type === 'income' && !isAutoGeneratedBaon(item))
          .sort((a, b) => new Date(a.date || a.createdAt) - new Date(b.date || b.createdAt));

        let runBal = netAfterFutureExpenses;
        let metDate = null;
        for (const mItem of manualIncomes) {
          runBal += (Number(mItem.amount) || 0);
          if (runBal >= desiredTarget) {
            metDate = new Date(mItem.date || mItem.createdAt);
            break;
          }
        }
        if (metDate && !isNaN(metDate.getTime())) {
          compDate = metDate;
          finalDateFormatted = compDate.toLocaleDateString('en-US', {
            month: 'short',
            day: 'numeric',
            year: 'numeric'
          });
        }
      }

      const projectedTotal = base + (neededWeeks * baonAmount);
      return {
        neededWeeks,
        finalDateStr,
        finalDateFormatted,
        completionDate: compDate,
        projectedTotal,
        desiredTarget,
        base,
        neededFromAutoBaon
      };
    }

    function syncShopeeVipSpayLater() {
      const VIP_START_YM = '2027-02';
      const VIP_FEE = 40;
      let maxYm = '';
      for (const e of expenses) {
        if (!e || !e.isProjected || e.isAutoSpayVip) continue;
        const ym = String(e.date || '').slice(0, 7);
        if (ym >= VIP_START_YM && ym > maxYm) maxYm = ym;
      }

      let changed = false;
      // Remove any auto-generated Shopee VIP entries beyond the active projected horizon
      const beforeLen = expenses.length;
      expenses = expenses.filter(e => {
        if (!e || !e.isAutoSpayVip) return true;
        const ym = String(e.date || '').slice(0, 7);
        return Boolean(maxYm && ym >= VIP_START_YM && ym <= maxYm);
      });
      if (expenses.length !== beforeLen) changed = true;
      if (!maxYm) return changed;

      // Walk each month from 2027-02 up to maxYm
      let [y, m] = VIP_START_YM.split('-').map(Number);
      const [maxY, maxM] = maxYm.split('-').map(Number);
      while (y < maxY || (y === maxY && m <= maxM)) {
        const ym = `${y}-${String(m).padStart(2, '0')}`;
        const existing = expenses.find(e =>
          e && e.isProjected &&
          String(e.title || '').trim().toLowerCase() === 'spay later' &&
          String(e.date || '').slice(0, 7) === ym
        );
        if (existing) {
          if (!existing.hasShopeeVip) {
            const oldAmt = roundMoney(Number(existing.amount) || 0);
            existing.amount = roundMoney(oldAmt + VIP_FEE);
            existing.amountExpr = `${oldAmt}+${VIP_FEE}`;
            existing.hasShopeeVip = true;
            changed = true;
          }
        } else {
          const ymd = `${ym}-05`;
          expenses.push({
            id: `exp_proj_spayvip_${ymd}`,
            title: 'SPay Later',
            amount: VIP_FEE,
            type: 'expense',
            wallet: 'maribank',
            date: `${ymd}T08:00:00+08:00`,
            isProjected: true,
            wasProjected: true,
            isPaid: false,
            isHidden: false,
            isCustomized: false,
            isAutoSpayVip: true,
            hasShopeeVip: true,
            createdAt: new Date().toISOString()
          });
          changed = true;
        }
        m++;
        if (m > 12) { m = 1; y++; }
      }
      return changed;
    }

    function syncMonthly275Payment() {
      const START_YM = '2027-01';
      const FEE = 275;
      let maxYm = '';
      for (const e of expenses) {
        if (!e || !e.isProjected || isAutoGeneratedBaon(e) || e.isAutoSpayVip || e.isAutoMonthly275) continue;
        const ym = String(e.date || '').slice(0, 7);
        if (ym >= START_YM && ym > maxYm) maxYm = ym;
      }

      let changed = false;
      const beforeLen = expenses.length;
      expenses = expenses.filter(e => {
        if (!e || !e.isAutoMonthly275) return true;
        const ym = String(e.date || '').slice(0, 7);
        return Boolean(maxYm && ym >= START_YM && ym <= maxYm);
      });
      if (expenses.length !== beforeLen) changed = true;
      if (!maxYm) return changed;

      let [y, m] = START_YM.split('-').map(Number);
      const [maxY, maxM] = maxYm.split('-').map(Number);
      while (y < maxY || (y === maxY && m <= maxM)) {
        const ym = `${y}-${String(m).padStart(2, '0')}`;
        const ymd = `${ym}-01`;
        const id = `exp_proj_monthly275_${ymd}`;
        const existing = expenses.find(e => e && e.id === id);
        if (!existing) {
          expenses.push({
            id,
            title: 'Google AI Pro',
            amount: FEE,
            type: 'expense',
            wallet: 'maribank',
            date: `${ymd}T08:00:00+08:00`,
            isProjected: true,
            wasProjected: true,
            isPaid: false,
            isHidden: false,
            isCustomized: false,
            isAutoMonthly275: true,
            createdAt: new Date().toISOString()
          });
          changed = true;
        } else if (existing.title !== 'Google AI Pro' && !existing.isCustomized) {
          existing.title = 'Google AI Pro';
          changed = true;
        }
        m++;
        if (m > 12) { m = 1; y++; }
      }
      return changed;
    }

    function syncProjectedBaonToTarget() {
      if (!isProjectedMode && !settings.projectedTarget) return;
      const target = Number(settings.projectedTarget) || 0;
      if (target <= 0) {
        adjustProjectedBaon(0);
        syncShopeeVipSpayLater();
        syncMonthly275Payment();
        return;
      }
      const plan = calculateTargetPlan(target);
      adjustProjectedBaon(plan.neededWeeks);
      const vipChanged = syncShopeeVipSpayLater();
      const m275Changed = syncMonthly275Payment();
      if (vipChanged || m275Changed) {
        const plan2 = calculateTargetPlan(target);
        if (plan2.neededWeeks !== plan.neededWeeks) {
          adjustProjectedBaon(plan2.neededWeeks);
          syncShopeeVipSpayLater();
          syncMonthly275Payment();
        }
      }
    }

    // ==========================================================================
    // TOAST NOTIFICATIONS & APP MODAL UTILITIES
    // ==========================================================================
    function hcLayoutToasts(container) {
      const items = [...container.querySelectorAll('.toast:not(.is-leaving)')];
      const total = items.length;
      items.forEach((el, idx) => {
        const depth = total - 1 - idx;
        el.style.setProperty('--toast-scale', Math.max(0.84, 1 - depth * 0.055));
        el.style.setProperty('--toast-y', `${-(depth * 10)}px`);
        el.style.setProperty('--toast-hover-y', `${-(depth * 56)}px`);
        el.style.setProperty('--toast-opacity', depth > 2 ? 0 : Math.max(0.45, 1 - depth * 0.22));
        el.style.zIndex = String(100 + idx);
      });
    }

    window.showToast = function(message, type = 'info', opts = {}) {
      const container = document.getElementById('toast-container');
      if (!container) return;
      const hasUndo = Boolean(opts && typeof opts.onUndo === 'function');
      const duration = Number(opts && opts.duration) || (hasUndo ? 5000 : 3200);
      const toast = document.createElement('div');
      toast.className = `toast is-${type}${hasUndo ? ' has-undo' : ''}`;
      let iconHtml = `<i class="fa-solid fa-circle-info toast-icon"></i>`;
      if (type === 'success') {
        iconHtml = `<svg class="toast-icon" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.8" stroke-linecap="round" stroke-linejoin="round"><polyline class="hc-check-path" points="20 6 9 17 4 12"/></svg>`;
      } else if (type === 'error') {
        iconHtml = `<i class="fa-solid fa-circle-exclamation toast-icon"></i>`;
      }

      toast.innerHTML = `${iconHtml}<span class="toast-msg">${message}</span>`;
      let timerId = null;

      const dismiss = () => {
        if (timerId) { clearTimeout(timerId); timerId = null; }
        if (toast.classList.contains('is-leaving')) return;
        toast.classList.add('is-leaving');
        toast.classList.remove('is-visible');
        hcLayoutToasts(container);
        setTimeout(() => toast.remove(), 260);
      };

      if (hasUndo) {
        const undoBtn = document.createElement('button');
        undoBtn.type = 'button';
        undoBtn.className = 'toast-undo-btn';
        undoBtn.textContent = (opts && opts.undoLabel) ? opts.undoLabel : 'Undo';
        undoBtn.addEventListener('click', (e) => {
          e.stopPropagation();
          dismiss();
          try { opts.onUndo(); } catch (_) {}
        });
        toast.appendChild(undoBtn);
      }

      container.appendChild(toast);
      toast.addEventListener('click', dismiss);

      const active = [...container.querySelectorAll('.toast:not(.is-leaving)')];
      if (active.length > 3) active[0].click();
      hcLayoutToasts(container);

      requestAnimationFrame(() => {
        toast.classList.add('is-visible');
      });

      timerId = setTimeout(dismiss, duration);
    };

    window.showAppConfirm = function({
      title = 'Confirm Action',
      message = 'Are you sure you want to proceed?',
      confirmText = 'Confirm',
      cancelText = 'Cancel',
      isDanger = false,
      icon = 'fa-triangle-exclamation',
      disableEnterConfirm = false,
      dismissReturnsNull = false
    } = {}) {
      return new Promise((resolve) => {
        const modal = document.getElementById('modal-app-confirm');
        const titleEl = document.getElementById('modal-confirm-title');
        const msgEl = document.getElementById('modal-confirm-msg');
        const iconEl = document.getElementById('modal-confirm-icon');
        const iconWrap = document.getElementById('modal-confirm-icon-wrap');
        const btnOk = document.getElementById('btn-app-confirm-ok');
        const btnCancel = document.getElementById('btn-app-confirm-cancel');

        titleEl.textContent = title || '';
        titleEl.style.display = title ? '' : 'none';
        msgEl.innerHTML = message;
        iconEl.className = 'fa-solid ' + icon;
        
        if (isDanger) {
          iconWrap.style.background = 'rgba(239, 68, 68, 0.15)';
          iconWrap.style.color = 'var(--color-error)';
          btnOk.style.background = 'linear-gradient(135deg, #ef4444 0%, #dc2626 100%)';
          btnOk.style.borderColor = '#ef4444';
          btnOk.style.color = '#ffffff';
        } else {
          iconWrap.style.background = 'rgba(249, 115, 22, 0.15)';
          iconWrap.style.color = 'var(--accent-primary)';
          btnOk.style.background = 'var(--accent-primary)';
          btnOk.style.borderColor = 'var(--accent-primary)';
          btnOk.style.color = '#ffffff';
        }
        btnOk.textContent = confirmText;
        btnCancel.textContent = cancelText;
        btnCancel.style.display = (cancelText && cancelText !== 'Cancel') ? 'inline-flex' : 'none';

        let keyTimer = null;
        modal.dataset.dismissNull = dismissReturnsNull ? '1' : '0';
        const cleanup = () => {
          if (keyTimer) clearTimeout(keyTimer);
          delete modal.dataset.dismissNull;
          modal.classList.remove('is-active');
          btnOk.removeEventListener('click', onOk);
          btnCancel.removeEventListener('click', onCancel);
          modal.removeEventListener('click', onBackdrop);
          window.removeEventListener('keydown', onKey);
        };

        const onOk = () => {
          cleanup();
          resolve(true);
        };
        const onCancel = () => {
          cleanup();
          resolve(false);
        };
        const onDismiss = () => {
          cleanup();
          resolve(dismissReturnsNull ? null : false);
        };
        const onBackdrop = (e) => {
          if (e.target === modal) {
            e.stopPropagation();
            onDismiss();
          }
        };
        const onKey = (e) => {
          if (e.key === 'Escape') onDismiss();
          if (e.key === 'Enter' && !disableEnterConfirm) onOk();
        };

        btnOk.addEventListener('click', onOk);
        btnCancel.addEventListener('click', onCancel);
        modal.addEventListener('click', onBackdrop);
        // Defer key listener so the Enter key that triggered form submit cannot immediately confirm
        keyTimer = setTimeout(() => {
          window.addEventListener('keydown', onKey);
        }, 60);

        modal.classList.add('is-active');
        if (!disableEnterConfirm) {
          btnOk.focus();
        } else if (document.activeElement && typeof document.activeElement.blur === 'function') {
          document.activeElement.blur();
        }
      });
    };

    window.showUtangPaidWalletPrompt = function(item) {
      return new Promise((resolve) => {
        const modal = document.getElementById('modal-utang-paid-wallet');
        const titleEl = document.getElementById('modal-utang-paid-title');
        const msgEl = document.getElementById('utang-paid-wallet-msg');
        const labelEl = document.getElementById('utang-paid-wallet-label');
        const selectEl = document.getElementById('utang-paid-wallet-select');
        const btnOk = document.getElementById('btn-utang-paid-confirm');
        const btnCancel = document.getElementById('btn-utang-paid-cancel');

        const isBorrowing = item.type === 'income';
        const amt = Number(item.amount) || 0;
        const safeTitle = escapeHtml(item.title || 'this item');

        titleEl.textContent = isBorrowing ? 'Mark Borrowing as Paid' : 'Mark Lending as Paid';
        if (item.isProjected) {
          msgEl.innerHTML = `Mark projected <strong>${safeTitle}</strong> (${formatCurrency(amt)}) as paid?<br><span style="font-size: 0.75rem; color: var(--text-muted);">Projected items do not modify actual wallet balances.</span>`;
        } else if (isBorrowing) {
          msgEl.innerHTML = `Which wallet should <span style="color: var(--color-error); font-weight: 700;">-${formatCurrency(amt)}</span> be <strong>subtracted from</strong> to pay <strong>${safeTitle}</strong>?`;
        } else {
          msgEl.innerHTML = `Which wallet should <span style="color: #10b981; font-weight: 700;">+${formatCurrency(amt)}</span> be <strong>added to</strong> for <strong>${safeTitle}</strong>?`;
        }

        labelEl.textContent = isBorrowing ? 'Wallet to Subtract From' : 'Wallet to Add To';
        const defaultWallet = item.utangWallet || 'cash';
        selectEl.value = Array.from(selectEl.options).some(o => o.value === defaultWallet) ? defaultWallet : 'cash';

        const cleanup = () => {
          modal.classList.remove('is-active');
          btnOk.removeEventListener('click', onOk);
          btnCancel.removeEventListener('click', onCancel);
          modal.removeEventListener('click', onBackdrop);
          window.removeEventListener('keydown', onKey);
        };

        const onOk = () => {
          const val = selectEl.value;
          cleanup();
          resolve(val);
        };
        const onCancel = () => {
          cleanup();
          resolve(null);
        };
        const onBackdrop = (e) => {
          if (e.target === modal) onCancel();
        };
        const onKey = (e) => {
          if (e.key === 'Escape') {
            e.preventDefault();
            onCancel();
          } else if (e.key === 'Enter' && document.activeElement !== btnCancel) {
            e.preventDefault();
            onOk();
          }
        };

        btnOk.addEventListener('click', onOk);
        btnCancel.addEventListener('click', onCancel);
        modal.addEventListener('click', onBackdrop);
        window.addEventListener('keydown', onKey);

        modal.classList.add('is-active');
        selectEl.focus();
      });
    };

    // PROJECTED TARGET MODAL CONTROLLER
    function updateProjectedTargetPreview(targetVal) {
      const baonVal = parseFloat(document.getElementById('proj-baon-input')?.value) || Number(settings.projectedBaon) || 1000;
      const plan = calculateTargetPlan(targetVal, baonVal);
      const dateEl = document.getElementById('proj-dialog-date');
      const daysEl = document.getElementById('proj-dialog-days');
      const weeksEl = document.getElementById('proj-dialog-weeks');

      if (!dateEl || !daysEl || !weeksEl) return;

      if (targetVal <= 0) {
        dateEl.textContent = 'None';
        daysEl.textContent = 'Target is 0';
        weeksEl.textContent = '0 Baons needed';
        return;
      }

      dateEl.textContent = plan.finalDateFormatted;

      if (plan.neededWeeks > 0) {
        const compDate = plan.completionDate || new Date();
        const today = new Date();
        today.setHours(0, 0, 0, 0);
        const compDay = new Date(compDate);
        compDay.setHours(0, 0, 0, 0);
        const diffDays = Math.ceil((compDay - today) / (1000 * 60 * 60 * 24));
        daysEl.textContent = diffDays > 0 ? `${diffDays} days away` : 'Reached today!';
        weeksEl.textContent = `${plan.neededWeeks} Tuesdays (${formatCurrency(plan.neededWeeks * baonVal)})`;
      } else {
        daysEl.textContent = 'Target already met!';
        weeksEl.textContent = '0 Tuesdays needed';
      }
    }

    window.editProjectedOverallMoney = function() {
      if (!isProjectedMode) return;
      const modal = document.getElementById('modal-projected-target');
      if (!modal) return;

      const projWallets = getProjectedWallets();
      const currentTotal = projWallets.cash + projWallets.maribank + projWallets.bdo + projWallets.gcash + projWallets.utang;
      const actualLiquid = (Number(wallets.cash) || 0) + (Number(wallets.maribank) || 0) + (Number(wallets.bdo) || 0) + (Number(wallets.gcash) || 0) + (Number(wallets.utang) || 0);

      document.getElementById('proj-dialog-actual').textContent = formatCurrency(actualLiquid);
      document.getElementById('proj-dialog-current').textContent = formatCurrency(currentTotal);

      const targetInput = document.getElementById('proj-target-input');
      const baonInput = document.getElementById('proj-baon-input');
      const currentTarget = Number(settings.projectedTarget) || 0;
      targetInput.value = Math.round(currentTarget);
      if (baonInput) {
        baonInput.value = Math.round(Number(settings.projectedBaon) || 1000);
      }
      updateProjectedTargetPreview(currentTarget);

      modal.classList.add('is-active');
      targetInput.focus();
      try {
        targetInput.select();
      } catch (e) {}
      setTimeout(() => {
        targetInput.focus();
        try {
          targetInput.select();
        } catch (e) {}
      }, 50);
    };

    function closeProjectedTargetModal() {
      const modal = document.getElementById('modal-projected-target');
      if (modal) modal.classList.remove('is-active');
    }

    // WALLET BALANCE MODAL CONTROLLER
    let currentEditWalletKey = null;

    window.editWalletBalance = function(walletKey) {
      if (walletKey === 'utang') {
        openUtangBreakdownModal();
        return;
      }
      currentEditWalletKey = walletKey;
      const modal = document.getElementById('modal-edit-wallet');
      if (!modal) return;

      const walletConfig = {
        cash: { name: 'Cash', icon: 'fa-money-bill-wave' },
        maribank: { name: 'MariBank', icon: 'fa-credit-card' },
        bdo: { name: 'BDO', icon: 'fa-building-columns' },
        gcash: { name: 'GCash', icon: 'fa-mobile-screen-button' },
        utang: { name: 'Utang', icon: 'fa-hand-holding-dollar' }
      };

      const customMatch = (Array.isArray(settings.customWallets) ? settings.customWallets : []).find(c => c.key === walletKey);
      const cfg = walletConfig[walletKey] || (customMatch ? { name: customMatch.name, icon: 'fa-wallet' } : { name: walletKey, icon: 'fa-wallet' });
      const current = roundMoney(wallets[walletKey]);

      document.getElementById('modal-edit-wallet-title').textContent = `Update ${cfg.name} Balance`;
      const sub = document.getElementById('modal-edit-wallet-sub');
      if (sub) {
        if (walletKey === 'utang') {
          const hiddenSum = computeUtangFromItems(expenses, true);
          sub.textContent = `Auto-calculated from unpaid utang entries${hiddenSum !== 0 ? ` (incl. ${formatCurrency(hiddenSum)} from hidden entries)` : ''}. Edit or mark entries as paid to change it.`;
        } else {
          sub.textContent = isProjectedMode
            ? `Actual balance: ${formatCurrency(current)}. Projected total will update automatically.`
            : `Enter current funds available in ${cfg.name}`;
        }
      }

      const avatar = document.getElementById('wallet-modal-avatar');
      if (avatar) avatar.innerHTML = `<i class="fa-solid ${cfg.icon}"></i>`;

      const input = document.getElementById('wallet-modal-input');
      input.value = current;
      const transferAmtEl = document.getElementById('wallet-transfer-amount');
      const transferToEl = document.getElementById('wallet-transfer-to');
      if (transferAmtEl) transferAmtEl.value = '';
      if (transferToEl) {
        Array.from(transferToEl.options).forEach(opt => {
          opt.disabled = (opt.value === walletKey);
        });
        const firstValid = Array.from(transferToEl.options).find(opt => opt.value !== walletKey);
        if (firstValid) transferToEl.value = firstValid.value;
      }

      modal.classList.add('is-active');
      input.focus();
      try {
        input.select();
      } catch (e) {}
      setTimeout(() => {
        input.focus();
        try {
          input.select();
        } catch (e) {}
      }, 50);
    };

    function closeWalletModal() {
      currentEditWalletKey = null;
      const modal = document.getElementById('modal-edit-wallet');
      if (modal) modal.classList.remove('is-active');
    }

    window.closeUtangBreakdownModal = function() {
      const modal = document.getElementById('modal-utang-breakdown');
      if (modal) modal.classList.remove('is-active');
    };

    window.openUtangBreakdownModal = function() {
      const modal = document.getElementById('modal-utang-breakdown');
      const body = document.getElementById('utang-breakdown-body');
      if (!modal || !body) return;

      const activeUtangs = (Array.isArray(expenses) ? expenses : []).filter(
        e => e && e.wallet === 'utang' && !e.isProjected && !e.isPaid
      );

      if (activeUtangs.length === 0) {
        body.innerHTML = `<div style="text-align: center; padding: 2rem 1rem; color: var(--text-muted); font-size: 0.88rem;">No active utang 🎉</div>`;
        modal.classList.add('is-active');
        return;
      }

      const byPerson = new Map();
      activeUtangs.forEach(item => {
        const displayName = String(item.debtor || item.title || 'Unknown').trim();
        const key = displayName.toLowerCase();
        if (!byPerson.has(key)) {
          byPerson.set(key, { name: displayName, net: 0, items: [] });
        }
        const entry = byPerson.get(key);
        const amt = Number(item.amount) || 0;
        entry.net = roundMoney(entry.net + (item.type === 'income' ? -amt : amt));
        entry.items.push(item);
      });

      const rows = Array.from(byPerson.values())
        .filter(r => Math.abs(r.net) > 0.0001)
        .sort((a, b) => Math.abs(b.net) - Math.abs(a.net));

      if (rows.length === 0) {
        body.innerHTML = `<div style="text-align: center; padding: 2rem 1rem; color: var(--text-muted); font-size: 0.88rem;">No active utang 🎉</div>`;
        modal.classList.add('is-active');
        return;
      }

      const grandTotal = roundMoney(rows.reduce((sum, r) => sum + r.net, 0));

      let html = `
        <table class="utang-table">
          <thead>
            <tr>
              <th>Person</th>
              <th>Status</th>
              <th>Balance</th>
            </tr>
          </thead>
          <tbody>
      `;

      rows.forEach((r, idx) => {
        const isOwe = r.net < 0;
        const statusLabel = isOwe ? 'You owe' : (r.net > 0 ? 'Owes you' : 'Settled');
        const statusCls = isOwe ? 'is-owe' : 'is-owed';
        const amtCls = isOwe ? 'utang-amt-owe' : 'utang-amt-owed';
        const formattedAmt = (r.net > 0 ? '+' : '') + formatCurrency(r.net);
        const subId = `utang-sub-${idx}`;

        html += `
          <tr class="utang-person-row" onclick="const s=document.getElementById('${subId}'); if(s) s.style.display = s.style.display === 'none' ? '' : 'none';">
            <td>
              <div class="utang-person-name">
                <span>${escapeHtml(r.name)}</span>
                <span class="utang-count-badge">${r.items.length}</span>
              </div>
            </td>
            <td><span class="utang-status-pill ${statusCls}">${statusLabel}</span></td>
            <td class="mono ${amtCls}">${formattedAmt}</td>
          </tr>
          <tr class="utang-sub-row" id="${subId}" style="display: none;">
            <td colspan="3">
              ${r.items.map(it => {
                const itAmt = Number(it.amount) || 0;
                const itSign = it.type === 'income' ? '-' : '+';
                const itCls = it.type === 'income' ? 'utang-amt-owe' : 'utang-amt-owed';
                const dt = it.date ? new Date(it.date).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '';
                return `
                  <div class="utang-sub-item" onclick="event.stopPropagation(); closeUtangBreakdownModal(); openExpenseModalForEdit('${it.id}');">
                    <div>
                      ${it.isHidden ? '<i class="fa-solid fa-eye-slash" title="Hidden from normal list" style="color: var(--text-muted); font-size: 0.68rem; margin-right: 0.35rem;"></i>' : ''}
                      <span style="font-weight: 600; color: var(--text-primary);">${escapeHtml(it.title || r.name)}</span>
                      ${dt ? `<span style="color: var(--text-muted); margin-left: 0.4rem;">${dt}</span>` : ''}
                    </div>
                    <span class="mono ${itCls}">${itSign}${formatCurrency(itAmt)}</span>
                  </div>
                `;
              }).join('')}
            </td>
          </tr>
        `;
      });

      const manualOffset = roundMoney(Number(settings && settings.utangManualOffset) || 0);
      const displayGrandTotal = roundMoney(grandTotal + manualOffset);
      if (Math.abs(manualOffset) >= 0.01) {
        const adjCls = manualOffset < 0 ? 'utang-amt-owe' : 'utang-amt-owed';
        const adjFmt = (manualOffset > 0 ? '+' : '') + formatCurrency(manualOffset);
        html += `
          <tr class="utang-person-row" style="cursor: default; opacity: 0.75;">
            <td colspan="2" style="font-size: 0.8rem; color: var(--text-muted);">Kept Balance Adjustment</td>
            <td class="mono ${adjCls}" style="font-size: 0.82rem;">${adjFmt}</td>
          </tr>
        `;
      }
      const totalCls = displayGrandTotal < 0 ? 'utang-amt-owe' : (displayGrandTotal > 0 ? 'utang-amt-owed' : '');
      const formattedTotal = (displayGrandTotal > 0 ? '+' : '') + formatCurrency(displayGrandTotal);
      html += `
          <tr class="utang-total-row">
            <td colspan="2">Total Active Utang</td>
            <td class="mono ${totalCls}">${formattedTotal}</td>
          </tr>
        </tbody>
      </table>
      `;

      body.innerHTML = html;
      modal.classList.add('is-active');
    };

    // ==========================================================================
    // ACTION CONTROLLERS & ACTIONS
    // ==========================================================================

    function getPreviousUtangPeople() {
      const namesSet = new Set();
      const hiddenSet = new Set((Array.isArray(settings.hiddenUtangPeople) ? settings.hiddenUtangPeople : []).map(n => String(n).trim().toLowerCase()));

      // Only collect actual person (debtor) names from recorded utang expenses
      if (Array.isArray(expenses)) {
        expenses.forEach(item => {
          if (item && item.wallet === 'utang' && item.debtor && typeof item.debtor === 'string') {
            const trimmed = item.debtor.trim();
            if (trimmed && trimmed.toLowerCase() !== 'utang' && !hiddenSet.has(trimmed.toLowerCase())) {
              namesSet.add(trimmed);
            }
          }
        });
      }

      return Array.from(namesSet).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
    }

    function renderUtangPersonSuggestions(filterText = '') {
      const dropdown = document.getElementById('utang-person-suggestions');
      const input = document.getElementById('expense-input-utang-person');
      if (!dropdown || !input) return;

      const people = getPreviousUtangPeople();
      const query = (filterText !== undefined && filterText !== null ? String(filterText) : input.value).trim().toLowerCase();

      const filtered = query
        ? people.filter(p => hcForgivingMatch(p, query))
        : people;

      if (filtered.length === 0) {
        dropdown.style.display = 'none';
        dropdown.innerHTML = '';
        return;
      }

      dropdown.innerHTML = filtered.map(p => `
        <div class="autocomplete-item" data-value="${escapeHtml(p)}">
          <i class="fa-solid fa-user"></i>
          <span>${escapeHtml(p)}</span>
        </div>
      `).join('');

      dropdown.style.display = 'flex';

      dropdown.querySelectorAll('.autocomplete-item').forEach(item => {
        let holdTimer = null;
        let didHold = false;
        const val = item.getAttribute('data-value');

        const cancelHold = () => {
          if (holdTimer) {
            clearTimeout(holdTimer);
            holdTimer = null;
          }
        };

        item.addEventListener('pointerdown', (e) => {
          if (e.button !== undefined && e.button !== 0) return;
          didHold = false;
          cancelHold();
          holdTimer = setTimeout(async () => {
            holdTimer = null;
            didHold = true;
            if (!val) return;
            const ok = await showAppConfirm({
              title: '',
              message: `Remove <strong>${escapeHtml(val)}</strong> from person suggestions?`,
              confirmText: 'Remove',
              cancelText: 'Cancel',
              isDanger: true,
              icon: 'fa-user-minus'
            });
            if (ok) {
              if (!Array.isArray(settings.hiddenUtangPeople)) settings.hiddenUtangPeople = [];
              const key = val.trim().toLowerCase();
              if (!settings.hiddenUtangPeople.some(n => String(n).trim().toLowerCase() === key)) {
                settings.hiddenUtangPeople.push(key);
              }
              saveStorage(true, true);
              renderUtangPersonSuggestions(input.value);
            }
          }, 500);
        });

        item.addEventListener('pointerup', cancelHold);
        item.addEventListener('pointercancel', cancelHold);
        item.addEventListener('pointerleave', cancelHold);

        item.addEventListener('mousedown', (e) => {
          e.preventDefault();
        });

        item.addEventListener('click', (e) => {
          if (didHold) {
            didHold = false;
            return;
          }
          if (val) {
            input.value = val;
          }
          dropdown.style.display = 'none';
        });
      });
    }

    function updateUtangWalletVisibility() {
      const walletSelect = document.getElementById('expense-input-wallet');
      const utangGroup = document.getElementById('group-utang-wallet');
      const utangLabel = document.getElementById('expense-utang-wallet-label');
      const utangPersonGroup = document.getElementById('group-utang-person');
      const chk = document.getElementById('checkbox-toggle-income');
      const rawAmount = (document.getElementById('expense-input-amount') ? document.getElementById('expense-input-amount').value : '').trim();
      const isIncome = chk ? chk.checked : rawAmount.startsWith('+');

      if (!walletSelect) return;

      const isUtang = walletSelect.value === 'utang';

      if (utangGroup) {
        utangGroup.style.display = isUtang ? 'flex' : 'none';
        if (utangLabel) {
          utangLabel.textContent = 'Through';
        }
      }

      if (utangPersonGroup) {
        utangPersonGroup.style.display = isUtang ? 'flex' : 'none';
        if (!isUtang) {
          const dropdown = document.getElementById('utang-person-suggestions');
          if (dropdown) dropdown.style.display = 'none';
        }
      }
      const curStrikeItem = currentEditExpenseId ? expenses.find(e => e.id === currentEditExpenseId) : null;
      updateStrikeExpenseButtonUI(Boolean(isUtang && curStrikeItem && curStrikeItem.isPaid));
    }

    function updateSaveActualButtonUI(isProjected, isIncome, isUtang) {
      const btnSaveActual = document.getElementById('btn-save-as-actual');
      const btnSaveActualText = document.getElementById('btn-save-as-actual-text');
      const btnSaveActualIcon = document.getElementById('btn-save-as-actual-icon');
      const expModal = document.getElementById('modal-expense');
      const actExpense = document.getElementById('modal-actions-expense');

      const curItem = currentEditExpenseId ? expenses.find(e => e.id === currentEditExpenseId) : null;
      const canShowSaveActual = Boolean(
        currentEditExpenseId && 
        (isProjected || (curItem && (curItem.wasProjected || curItem.convertedFromProjected || curItem.wasProjectedBaon || String(curItem.id).startsWith('exp_proj_baon_'))))
      );

      if (canShowSaveActual) {
        if (btnSaveActual) {
          btnSaveActual.style.display = 'inline-flex';
          if (isProjected) {
            btnSaveActual.classList.remove('is-revert');
            if (btnSaveActualIcon) btnSaveActualIcon.className = 'fa-solid fa-circle-check';
            if (btnSaveActualText) {
              if (isUtang) {
                btnSaveActualText.textContent = isIncome ? 'Save as Actual Borrowing' : 'Save as Actual Lending';
              } else {
                btnSaveActualText.textContent = isIncome ? 'Save as Actual Saving' : 'Save as Actual Expense';
              }
            }
          } else {
            btnSaveActual.classList.add('is-revert');
            if (btnSaveActualIcon) btnSaveActualIcon.className = 'fa-solid fa-clock-rotate-left';
            if (btnSaveActualText) {
              if (isUtang) {
                btnSaveActualText.textContent = isIncome ? 'Unsave to Projected Borrowing' : 'Unsave to Projected Lending';
              } else {
                btnSaveActualText.textContent = isIncome ? 'Unsave to Projected Saving' : 'Unsave to Projected Expense';
              }
            }
          }
        }
        if (expModal) expModal.classList.add('has-save-actual');
        if (actExpense) actExpense.classList.add('has-save-actual');
      } else {
        if (btnSaveActual) btnSaveActual.style.display = 'none';
        if (expModal) expModal.classList.remove('has-save-actual');
        if (actExpense) actExpense.classList.remove('has-save-actual');
      }
    }

    function updateProjectedModeUI(isProjected) {
      const labelWallet = document.getElementById('expense-account-label');
      const submitBtn = document.getElementById('btn-submit-expense');
      const chk = document.getElementById('checkbox-toggle-income');
      const rawAmount = (document.getElementById('expense-input-amount') ? document.getElementById('expense-input-amount').value : '').trim();
      const isIncome = chk ? chk.checked : rawAmount.startsWith('+');
      const walletSelect = document.getElementById('expense-input-wallet');
      const isUtang = walletSelect && walletSelect.value === 'utang';
      if (walletSelect) {
        walletSelect.classList.toggle('is-muted-utang', isUtang);
        const csTrigger = walletSelect.parentElement && walletSelect.parentElement.querySelector('.custom-select-trigger');
        if (csTrigger) csTrigger.classList.toggle('is-muted-utang', isUtang);
      }

      if (isProjected) {
        if (labelWallet) {
          labelWallet.textContent = 'Wallet';
        }
        if (submitBtn) {
          submitBtn.textContent = 'Save';
        }
      } else {
        if (labelWallet) {
          labelWallet.textContent = 'Wallet';
        }
        if (submitBtn) {
          submitBtn.textContent = 'Save';
        }
      }

      updateSaveActualButtonUI(isProjected, isIncome, isUtang);
      updateUtangWalletVisibility();
    }

    function updateIncomeModeUI(isIncome) {
      const labelWallet = document.getElementById('expense-account-label');
      const toggleBtn = document.getElementById('btn-toggle-income');
      const toggleText = document.getElementById('btn-toggle-income-text');
      const submitBtn = document.getElementById('btn-submit-expense');
      const titleModal = document.getElementById('modal-expense-title');
      const chkIncome = document.getElementById('checkbox-toggle-income');
      const toggleCtrl = document.getElementById('income-toggle-control');
      const toggleLbl = document.getElementById('income-toggle-label');
      const walletSelect = document.getElementById('expense-input-wallet');
      const isUtang = walletSelect && walletSelect.value === 'utang';
      if (walletSelect) {
        walletSelect.classList.toggle('is-muted-utang', isUtang);
        const csTrigger = walletSelect.parentElement && walletSelect.parentElement.querySelector('.custom-select-trigger');
        if (csTrigger) csTrigger.classList.toggle('is-muted-utang', isUtang);
      }
      const isProjected = currentEditExpenseId 
        ? Boolean(expenses.find(e => e.id === currentEditExpenseId)?.isProjected) 
        : Boolean(isProjectedMode);

      if (chkIncome) chkIncome.checked = Boolean(isIncome);
      if (toggleCtrl) {
        toggleCtrl.classList.toggle('is-active', Boolean(isIncome));
        toggleCtrl.classList.toggle('is-utang', Boolean(isUtang));
      }

      if (isUtang) {
        if (toggleLbl) {
          const pillColors = isIncome
            ? 'background:rgba(16,185,129,0.14);border:1px solid rgba(16,185,129,0.35);color:#10b981;'
            : 'background:rgba(239,68,68,0.14);border:1px solid rgba(239,68,68,0.4);color:#ef4444;';
          const btnStyle = `display:inline-flex;align-items:center;padding:0.28rem 0.65rem;border-radius:8px;${pillColors}font-weight:700;cursor:pointer;margin-right:0.35rem;`;
          toggleLbl.innerHTML = isIncome
            ? `<span style="${btnStyle}">Borrowing</span>`
            : `<span style="${btnStyle}">Lending</span>`;
        }
      } else {
        if (toggleLbl) toggleLbl.textContent = isIncome ? 'Saving' : 'Expense';
      }

      updateSaveActualButtonUI(isProjected, isIncome, isUtang);
      updateUtangWalletVisibility();

      if (isIncome) {
        if (labelWallet) {
          labelWallet.textContent = 'Wallet';
        }
        if (toggleBtn) {
          toggleBtn.style.borderColor = 'var(--color-success)';
          toggleBtn.style.color = 'var(--color-success)';
          toggleBtn.style.background = 'var(--color-success-bg)';
        }
        if (toggleText) toggleText.textContent = isUtang ? 'Borrowing (You owe them)' : '+ Adding to Account';
        if (submitBtn) {
          submitBtn.textContent = 'Save';
          submitBtn.style.background = '';
          submitBtn.classList.add('is-income-submit');
          submitBtn.classList.remove('is-expense-submit');
        }
        if (titleModal) {
          if (isUtang) {
            titleModal.textContent = currentEditExpenseId 
              ? (isProjected ? 'Edit Projected Borrowing' : 'Edit Borrowing') 
              : (isProjected ? 'Record Projected Borrowing' : 'Record Borrowing');
          } else {
            titleModal.textContent = currentEditExpenseId 
              ? (isProjected ? 'Edit Projected Value' : 'Edit Value / Saving') 
              : (isProjected ? 'Add Projected Value' : 'Add Value / Saving');
          }
        }
      } else {
        if (labelWallet) {
          labelWallet.textContent = 'Wallet';
        }
        if (toggleBtn) {
          toggleBtn.style.borderColor = '';
          toggleBtn.style.color = '';
          toggleBtn.style.background = '';
        }
        if (toggleText) toggleText.textContent = isUtang ? 'Lending (They owe you)' : 'Type + to Add';
        if (submitBtn) {
          submitBtn.textContent = 'Save';
          submitBtn.style.background = '';
          submitBtn.classList.add('is-expense-submit');
          submitBtn.classList.remove('is-income-submit');
        }
        if (titleModal) {
          if (isUtang) {
            titleModal.textContent = currentEditExpenseId 
              ? (isProjected ? 'Edit Projected Lending' : 'Edit Lending') 
              : (isProjected ? 'Record Projected Lending' : 'Record Lending');
          } else {
            titleModal.textContent = currentEditExpenseId 
              ? (isProjected ? 'Edit Projected Expense' : 'Edit Expense') 
              : (isProjected ? 'Record Projected Expense' : 'Record Expense');
          }
        }
      }
    }

    window.openExpenseModalForEdit = function(id) {
      const item = expenses.find(e => e.id === id);
      if (!item) return;

      currentEditExpenseId = id;
      currentExpenseHidden = Boolean(item.isHidden);
      updateHideExpenseButtonUI();
      currentExpenseNoStrike = Boolean(item.noStrikethrough);
      updateStrikeExpenseButtonUI(Boolean(item.wallet === 'utang' && item.isPaid));
      const isIncome = item.type === 'income';
      const isProjected = Boolean(item.isProjected);

      const titleModal = document.getElementById('modal-expense-title');
      if (titleModal) {
        titleModal.textContent = isProjected
          ? (isIncome ? 'Edit Projected Value' : 'Edit Projected Expense')
          : (isIncome ? 'Edit Value / Saving' : 'Edit Expense');
      }
      document.getElementById('expense-input-title').value = item.title || '';
      const displayEditAmount = Number(item.amount);
      const useExpr = item.amountExpr && (item.originalAmount === undefined || item.originalAmount === null || Number(item.originalAmount) === displayEditAmount);
      document.getElementById('expense-input-amount').value = (isIncome ? '+' : '-') + (useExpr ? item.amountExpr : (!isNaN(displayEditAmount) ? displayEditAmount : ''));
      document.getElementById('expense-input-wallet').value = (item.wallet && item.wallet !== 'none') ? item.wallet : 'cash';
      const elUtangWallet = document.getElementById('expense-input-utang-wallet');
      if (elUtangWallet) {
        elUtangWallet.value = (item.utangWallet && item.utangWallet !== 'none') ? item.utangWallet : 'none';
      }
      const elUtangPerson = document.getElementById('expense-input-utang-person');
      if (elUtangPerson) {
        elUtangPerson.value = item.debtor || (item.wallet === 'utang' ? item.title : '');
      }

      const d = new Date(item.date || item.createdAt);
      d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
      document.getElementById('expense-input-datetime').value = d.toISOString().slice(0, 16);
      if (typeof syncDatetimeTriggerDisplay === 'function') syncDatetimeTriggerDisplay();

      const btnDelete = document.getElementById('btn-delete-expense');
      if (btnDelete) btnDelete.style.display = 'inline-flex';

      const btnSubmit = document.getElementById('btn-submit-expense');
      if (btnSubmit) {
        btnSubmit.textContent = 'Save';
        btnSubmit.style.background = isIncome ? 'linear-gradient(135deg, #10b981 0%, #059669 100%)' : '';
      }

      updateIncomeModeUI(isIncome);
      updateProjectedModeUI(isProjected);
      updateUtangWalletVisibility();
      const expModal = document.getElementById('modal-expense');
      const actExpense = document.getElementById('modal-actions-expense');
      if (expModal) {
        expModal.classList.add('is-edit-mode');
        expModal.classList.add('is-active');
      }
      if (actExpense) {
        actExpense.classList.add('is-edit-mode');
      }
    };

    function revertUtangOffsets(item) {
      if (!item || !Array.isArray(item.offsetTargets) || item.offsetTargets.length === 0) return;
      item.offsetTargets.forEach((t) => {
        const target = expenses.find(e => e.id === t.id);
        if (!target) return;
        if (t.markedPaid) {
          target.isPaid = false;
          target.isOffsetSettlement = false;
        } else {
          target.amount = roundMoney((Number(target.amount) || 0) + (Number(t.amount) || 0));
          target.amountExpr = null;
        }
      });
      item.offsetTargets = null;
      item.isOffsetSettlement = false;
      item.originalAmount = null;
    }

    const deletedUndoStack = [];
    function pushUndoSnapshot(title, action = 'change') {
      try {
        const snap = {
          title: title || 'Item',
          action,
          expenses: JSON.parse(JSON.stringify(expenses)),
          wallets: JSON.parse(JSON.stringify(wallets)),
          skippedBaonDates: JSON.parse(JSON.stringify(settings.skippedBaonDates || [])),
          utangManualOffset: Number(settings && settings.utangManualOffset) || 0
        };
        deletedUndoStack.push(snap);
        if (deletedUndoStack.length > 20) deletedUndoStack.shift();
        return snap;
      } catch (_) {
        return null;
      }
    }
    function undoLastDeletedExpense(targetSnap) {
      if (deletedUndoStack.length === 0) return;
      let snap = null;
      if (targetSnap) {
        const idx = deletedUndoStack.lastIndexOf(targetSnap);
        if (idx === -1) return;
        snap = deletedUndoStack.splice(idx, 1)[0];
      } else {
        snap = deletedUndoStack.pop();
      }
      expenses = snap.expenses;
      wallets = snap.wallets;
      settings.skippedBaonDates = snap.skippedBaonDates;
      settings.utangManualOffset = Number(snap.utangManualOffset) || 0;
      syncProjectedBaonToTarget();
      jeycubDebugLog('undo_change', { action: snap.action || 'delete', title: snap.title, utang: wallets.utang, gcash: wallets.gcash });
      saveStorage(true, true);
      render();
      showToast(`Undid ${snap.action === 'edit' ? 'edit to' : 'delete of'} "${snap.title}"`, 'success');
    }

    window.addEventListener('keydown', (e) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'z') return;
      const tag = (e.target && e.target.tagName) ? e.target.tagName.toUpperCase() : '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (e.target && e.target.isContentEditable)) return;
      if (document.body.classList.contains('is-led-mode') || document.body.classList.contains('is-usage-mode')) return;
      if (document.querySelector('.modal-overlay.is-active, .modal.is-active, .profile-modal-overlay.is-active')) return;
      if (deletedUndoStack.length === 0) return;
      e.preventDefault();
      undoLastDeletedExpense();
    });

    function performDeleteExpense(item, opts = {}) {
      if (!item) return;
      const keepWallets = Boolean(opts && opts.keepWallets);
      const preservedWallets = keepWallets ? JSON.parse(JSON.stringify(wallets)) : null;
      const undoSnap = pushUndoSnapshot(item.title || 'Item', 'delete');
      const isIncome = item.type === 'income' || 
        (item.category && item.category.toLowerCase().includes('income')) || 
        ((item.title || '').trim().toLowerCase() === 'baon') ||
        (String(item.amount).startsWith('+'));
      const amt = Math.abs(Number(item.originalAmount !== undefined && item.originalAmount !== null ? item.originalAmount : item.amount)) || 0;
      const wKey = (item.wallet || 'cash').toLowerCase();
      const utangKey = item.utangWallet ? item.utangWallet.toLowerCase() : 'cash';
      const isProj = Boolean(item.isProjected);
      const labelType = isIncome ? 'saving' : 'expense';
      const labelProj = isProj ? 'Projected ' : '';

      if (!keepWallets) {
        revertUtangOffsets(item);
      }

      if (!isProj && !keepWallets) {
        // Actual item: adjust actual wallet
        if (wKey && wKey !== 'none' && wKey !== 'utang' && wallets[wKey] !== undefined) {
          adjustWallet(wKey, isIncome ? -amt : amt);
        }
        if (wKey === 'utang' && utangKey && utangKey !== 'none' && wallets[utangKey] !== undefined) {
          adjustWallet(utangKey, isIncome ? -amt : amt);
        }
        const paidKey = (item.paidWallet || item.utangWallet || '').toLowerCase();
        if (wKey === 'utang' && item.isPaid && item.paidApplied && paidKey && paidKey !== 'none' && wallets[paidKey] !== undefined) {
          adjustWallet(paidKey, isIncome ? amt : -amt);
        }
      }

      if (isProj && (isAutoGeneratedBaon(item) || item.wasProjectedBaon || (item.title || '').trim().toLowerCase() === 'baon')) {
        markBaonDateSkipped(item.scheduledBaonDate || getLocalYMD(item.date));
      }

      const finalizeDelete = () => {
        expenses = expenses.filter(e => e.id !== item.id);
        if (keepWallets && preservedWallets) {
          wallets = preservedWallets;
          settings.utangManualOffset = roundMoney((Number(wallets.utang) || 0) - computeUtangFromItems(expenses));
        } else {
          syncUtangWalletBalance();
          syncProjectedBaonToTarget();
        }
        jeycubDebugLog('delete_expense', {
          id: item.id,
          title: item.title,
          amt: amt,
          w: wKey,
          utang: wallets.utang,
          gcash: wallets.gcash
        });
        saveStorage(true, true);
        render();
        showToast(`${labelProj}${labelType.charAt(0).toUpperCase() + labelType.slice(1)} deleted.`, 'info', undoSnap ? {
          undoLabel: 'Undo',
          duration: 5000,
          onUndo: () => undoLastDeletedExpense(undoSnap)
        } : {});
      };

      closeExpenseModal();
      const rowEls = [...document.querySelectorAll(`.expense-row[data-id="${CSS.escape(String(item.id))}"]`)];
      if (rowEls.length > 0 && !hcReducedMotion()) {
        rowEls.forEach(r => {
          r.style.maxHeight = `${r.offsetHeight}px`;
          r.classList.add('hc-collapsing');
          void r.offsetHeight;
          r.classList.add('hc-collapsed');
        });
        setTimeout(finalizeDelete, 220);
      } else {
        finalizeDelete();
      }
    }

    async function promptAndDeleteExpense(item) {
      if (!item) return;
      const amt = Math.abs(Number(item.amount)) || 0;
      if (item.isProjected) {
        const ok = await showAppConfirm({
          title: '',
          message: `Delete projected <strong>${escapeHtml(item.title)}</strong> for <span style="color: var(--accent-primary); font-weight: 700;">${formatCurrency(amt)}</span>?`,
          confirmText: 'Delete',
          cancelText: 'Cancel',
          isDanger: true,
          icon: 'fa-trash-can',
          disableEnterConfirm: true,
          dismissReturnsNull: true
        });
        if (ok === true) performDeleteExpense(item, { keepWallets: false });
        return;
      }

      const choice = await showAppConfirm({
        title: '',
        message: `Delete <strong>${escapeHtml(item.title)}</strong> for <span style="color: var(--accent-primary); font-weight: 700;">${formatCurrency(amt)}</span>?`,
        confirmText: 'Update Wallets',
        cancelText: 'Keep Same Balance',
        isDanger: true,
        icon: 'fa-trash-can',
        disableEnterConfirm: true,
        dismissReturnsNull: true
      });
      if (choice === null) return; // Clicked outside or Escape -> cancel safely
      performDeleteExpense(item, { keepWallets: choice === false });
    }

    window.deleteExpense = async function(id) {
      const item = expenses.find(e => e.id === id);
      if (!item) return;
      await promptAndDeleteExpense(item);
    };

    // ==========================================================================
    // MODALS CONTROLS & SUBMITS
    // ==========================================================================
    window.openExpenseModal = function() {
      currentEditExpenseId = null;
      currentExpenseHidden = false;
      updateHideExpenseButtonUI();
      currentExpenseNoStrike = false;
      updateStrikeExpenseButtonUI(false);
      document.getElementById('form-add-expense').reset();
      const titleModal = document.getElementById('modal-expense-title');
      if (titleModal) {
        titleModal.textContent = isProjectedMode ? 'Record Projected Expense' : 'Record Expense';
      }

      // Retain previously used payment method
      const targetWallet = settings.lastUsedWallet || (expenses.find(e => e.wallet && e.wallet !== 'none')?.wallet) || 'cash';
      const elWallet = document.getElementById('expense-input-wallet');
      if (elWallet) elWallet.value = targetWallet;

      const now = new Date();
      now.setMinutes(now.getMinutes() - now.getTimezoneOffset());
      document.getElementById('expense-input-datetime').value = now.toISOString().slice(0, 16);
      if (typeof syncDatetimeTriggerDisplay === 'function') syncDatetimeTriggerDisplay();

      const elUtangWallet = document.getElementById('expense-input-utang-wallet');
      if (elUtangWallet) {
        elUtangWallet.value = settings.lastUsedUtangWallet || 'cash';
      }
      const elUtangPerson = document.getElementById('expense-input-utang-person');
      if (elUtangPerson) elUtangPerson.value = '';

      const btnDelete = document.getElementById('btn-delete-expense');
      if (btnDelete) btnDelete.style.display = 'none';

      const btnSubmit = document.getElementById('btn-submit-expense');
      if (btnSubmit) {
        btnSubmit.textContent = 'Save';
        btnSubmit.style.background = '';
      }

      updateIncomeModeUI(false);
      updateProjectedModeUI(Boolean(isProjectedMode));
      updateUtangWalletVisibility();
      const expModal = document.getElementById('modal-expense');
      const actExpense = document.getElementById('modal-actions-expense');
      if (expModal) {
        expModal.classList.remove('is-edit-mode');
        expModal.classList.add('is-active');
      }
      if (actExpense) {
        actExpense.classList.remove('is-edit-mode');
      }
      const titleEl = document.getElementById('expense-input-title');
      if (titleEl) {
        if (expModal) void expModal.offsetHeight;
        try { titleEl.focus({ preventScroll: true }); } catch (_) { titleEl.focus(); }
        setTimeout(() => {
          if (expModal && expModal.classList.contains('is-active') && document.activeElement !== titleEl) {
            try { titleEl.focus({ preventScroll: true }); } catch (_) { titleEl.focus(); }
          }
        }, 60);
      }
    };

    function closeExpenseModal() {
      currentEditExpenseId = null;
      const btnDelete = document.getElementById('btn-delete-expense');
      if (btnDelete) btnDelete.style.display = 'none';
      const btnSaveActual = document.getElementById('btn-save-as-actual');
      if (btnSaveActual) btnSaveActual.style.display = 'none';
      const personDropdown = document.getElementById('utang-person-suggestions');
      if (personDropdown) personDropdown.style.display = 'none';
      const expModal = document.getElementById('modal-expense');
      const actExpense = document.getElementById('modal-actions-expense');
      if (expModal) {
        expModal.classList.remove('is-edit-mode');
        expModal.classList.remove('has-save-actual');
        expModal.classList.remove('is-active');
      }
      if (actExpense) {
        actExpense.classList.remove('is-edit-mode');
        actExpense.classList.remove('has-save-actual');
      }
    }

    function openSettingsModal() {
      document.getElementById('setting-webhook-url').value = settings.discordWebhookUrl || '';
      document.getElementById('setting-interest-enabled').checked = settings.interestEnabled;
      document.getElementById('setting-wallet-cash').value = wallets.cash || '';
      document.getElementById('setting-wallet-maribank').value = wallets.maribank || '';
      document.getElementById('setting-wallet-bdo').value = wallets.bdo || '';
      document.getElementById('setting-wallet-gcash').value = wallets.gcash || '';
      document.getElementById('setting-wallet-utang').value = wallets.utang || '';
      document.getElementById('modal-settings').classList.add('is-active');
    }

    function closeSettingsModal() {
      document.getElementById('modal-settings').classList.remove('is-active');
    }

    // Expense Form Submit & Actual Save Handler
    let isSavingExpense = false;
    async function handleSaveExpense(forceActual = false) {
      if (isSavingExpense) return;
      isSavingExpense = true;
      try {
        await handleSaveExpenseInner(forceActual);
      } finally {
        isSavingExpense = false;
      }
    }

    async function handleSaveExpenseInner(forceActual = false) {
      lastLocalSaveAt = Date.now();
      const title = document.getElementById('expense-input-title').value.trim();
      const rawAmount = document.getElementById('expense-input-amount').value.trim();
      const chk = document.getElementById('checkbox-toggle-income');
      const isIncome = chk ? chk.checked : rawAmount.startsWith('+');
      const cleanedAmountExpr = rawAmount.replace(/^[+-]\s*/, '').trim();
      const amount = evalAmountExpression(cleanedAmountExpr || rawAmount);
      const savedAmountExpr = /[+\-*/()]/.test(cleanedAmountExpr) ? cleanedAmountExpr : null;
      const wallet = document.getElementById('expense-input-wallet').value;
      const utangWalletInput = document.getElementById('expense-input-utang-wallet');
      const utangWallet = (wallet === 'utang' && utangWalletInput) ? utangWalletInput.value : null;
      const utangPersonInput = document.getElementById('expense-input-utang-person');
      const debtor = (wallet === 'utang' && utangPersonInput) ? utangPersonInput.value.trim() : null;
      const dtInput = document.getElementById('expense-input-datetime').value;
      let date = dtInput ? new Date(dtInput).toISOString() : new Date().toISOString();

      const isProjected = forceActual 
        ? false 
        : (currentEditExpenseId 
            ? Boolean(expenses.find(e => e.id === currentEditExpenseId)?.isProjected) 
            : Boolean(isProjectedMode));

      let finalTitle = title;
      if (wallet === 'utang' && !finalTitle && debtor) {
        finalTitle = debtor;
      }

      if (!finalTitle || isNaN(amount) || amount < 0) {
        if (!finalTitle && (isNaN(amount) || amount < 0)) {
          hcTriggerInlineShake(document.getElementById('expense-input-title'));
          hcTriggerInlineShake(document.getElementById('expense-input-amount'));
          showToast('Add a title (e.g. Lunch) and an amount of 0 or more to save.', 'error');
        } else if (!finalTitle) {
          hcTriggerInlineShake(document.getElementById('expense-input-title'));
          showToast(wallet === 'utang' ? 'Enter a title or person name so you can track this utang.' : 'Enter a short title (e.g. Lunch, Fare) so you can identify this entry.', 'error');
        } else {
          hcTriggerInlineShake(document.getElementById('expense-input-amount'));
          showToast('Enter an amount of 0 or more — math like 120+35 works too.', 'error');
        }
        return;
      }

      let wasProj = false;
      let savedItemRef = null;
      let applyWalletChanges = true;
      let walletEffectChanged = false;
      let editUndoSnap = null;
      const preservedWallets = JSON.parse(JSON.stringify(wallets));

      if (currentEditExpenseId) {
        const item = expenses.find(e => e.id === currentEditExpenseId);
        if (item) {
          editUndoSnap = pushUndoSnapshot(item.title || finalTitle || 'Item', 'edit');
          savedItemRef = item;
          const oldWallet = item.wallet;
          const oldUtangWallet = item.utangWallet;
          const oldAmount = Number(item.amount) || 0;
          const oldIsIncome = item.type === 'income';
          const oldIsProjected = Boolean(item.isProjected);
          const wasPaid = Boolean(item.isPaid) && Boolean(item.paidApplied);
          const wasOffset = Boolean(item.isOffsetSettlement);
          wasProj = oldIsProjected;

          applyWalletChanges = true;
          const normW = (v) => (!v || v === 'none') ? 'none' : String(v);
          const oldEffUtangW = oldWallet === 'utang' ? normW(oldUtangWallet) : 'none';
          const newEffUtangW = wallet === 'utang' ? normW(utangWallet) : 'none';
          walletEffectChanged = (
            roundMoney(oldAmount) !== roundMoney(amount) ||
            normW(oldWallet) !== normW(wallet) ||
            oldEffUtangW !== newEffUtangW ||
            oldIsIncome !== isIncome ||
            oldIsProjected !== isProjected
          );
          if (!oldIsProjected && !isProjected && walletEffectChanged) {
            const walletChoice = await showAppConfirm({
              title: '',
              message: `Apply changes to your wallet balances for <strong>${escapeHtml(finalTitle)}</strong>, or keep your current balances as is?`,
              confirmText: 'Update Wallets',
              cancelText: 'Keep Same Balance',
              isDanger: false,
              icon: 'fa-wallet',
              disableEnterConfirm: true,
              dismissReturnsNull: true
            });
            if (walletChoice === null) return; // Clicked outside or Escape -> cancel edit cleanly
            applyWalletChanges = walletChoice;
          }

          if (Array.isArray(item.offsetTargets) && item.offsetTargets.length > 0 && walletEffectChanged && applyWalletChanges) {
            revertUtangOffsets(item);
            if (wasOffset) item.isPaid = false;
          }

          if (walletEffectChanged && applyWalletChanges) {
            // 1. Revert old transaction effect if it was NOT projected
            if (!oldIsProjected && oldWallet && oldWallet !== 'none' && oldWallet !== 'utang') {
              adjustWallet(oldWallet, oldIsIncome ? -oldAmount : oldAmount);
            }
            if (!oldIsProjected && oldWallet === 'utang' && oldUtangWallet) {
              adjustWallet(oldUtangWallet, oldIsIncome ? -oldAmount : oldAmount);
            }
            if (!oldIsProjected && oldWallet === 'utang' && wasPaid) {
              const oldPaidWallet = item.paidWallet || oldUtangWallet;
              adjustWallet(oldPaidWallet, oldIsIncome ? oldAmount : -oldAmount);
            }

            // 2. Apply new transaction effect if it is NOT projected
            if (!isProjected && wallet && wallet !== 'none' && wallet !== 'utang') {
              adjustWallet(wallet, isIncome ? amount : -amount);
            }
            if (!isProjected && wallet === 'utang' && utangWallet) {
              adjustWallet(utangWallet, isIncome ? amount : -amount);
            }
            if (!isProjected && wallet === 'utang' && item.isPaid) {
              if (item.paidWallet && item.paidWallet === oldUtangWallet && utangWallet && utangWallet !== oldUtangWallet) {
                item.paidWallet = utangWallet;
              }
              const newPaidWallet = item.paidWallet || utangWallet;
              adjustWallet(newPaidWallet, isIncome ? -amount : amount);
              item.paidApplied = true;
            }
          } else if (!isProjected && wallet === 'utang' && item.isPaid && item.paidWallet && item.paidWallet === oldUtangWallet && utangWallet) {
            item.paidWallet = utangWallet;
          }

          const wasBaonItem = (item.title || '').trim().toLowerCase() === 'baon' || item.wasProjectedBaon || (item.id && String(item.id).startsWith('exp_proj_baon_'));
          const oldBaonYmd = item.scheduledBaonDate || getLocalYMD(item.date);
          const newBaonYmd = getLocalYMD(date);
          if (oldIsProjected && wasBaonItem && (!isProjected || (oldBaonYmd && newBaonYmd && oldBaonYmd !== newBaonYmd))) {
            markBaonDateSkipped(oldBaonYmd);
          }

          item.title = finalTitle;
          item.isHidden = Boolean(currentExpenseHidden);
          item.noStrikethrough = Boolean(currentExpenseNoStrike);
          item.amount = amount;
          item.amountExpr = savedAmountExpr;
          item.type = isIncome ? 'income' : 'expense';
          item.wallet = wallet;
          item.utangWallet = utangWallet;
          item.debtor = debtor;
          item.date = date;
          item.isProjected = isProjected;
          if (oldIsProjected || item.wasProjected) {
            item.wasProjected = true;
          }
          if (forceActual) {
            item.convertedFromProjected = true;
            item.isPaid = false;
            item.paidApplied = false;
            item.isOffsetSettlement = false;
            item.offsetTargets = null;
          } else {
            item.isPaid = Boolean(item.isPaid);
          }
          item.isCustomized = true;

          // If turning projected baon into actual, assign a permanent id
          if (!isProjected && item.id && (String(item.id).startsWith('exp_proj_baon_') || (item.title || '').trim().toLowerCase() === 'baon' || item.wasProjectedBaon)) {
            if (String(item.id).startsWith('exp_proj_baon_')) {
              item.id = 'exp_' + Date.now() + '_' + Math.random().toString(36).substr(2, 4);
            }
            item.wasProjectedBaon = true;
            item.convertedFromProjected = true;
          }
        }
      } else {
        const newExpense = {
          id: 'exp_' + Date.now() + '_' + Math.random().toString(36).substr(2, 4),
          title: finalTitle,
          amount: amount,
          amountExpr: savedAmountExpr,
          type: isIncome ? 'income' : 'expense',
          wallet: wallet,
          utangWallet: utangWallet,
          debtor: debtor,
          date: date,
          isProjected: isProjected,
          wasProjected: Boolean(isProjected),
          isCustomized: Boolean(isProjected),
          isPaid: false,
          createdAt: new Date().toISOString()
        };

        // Deduct/Add to actual wallet only if NOT projected
        if (!isProjected && wallet && wallet !== 'none' && wallet !== 'utang') {
          adjustWallet(wallet, isIncome ? amount : -amount);
        }
        if (!isProjected && wallet === 'utang' && utangWallet) {
          adjustWallet(utangWallet, isIncome ? amount : -amount);
        }

        newExpense.isHidden = Boolean(currentExpenseHidden);
        expenses.unshift(newExpense);
        savedItemRef = newExpense;

        const isUtang = wallet === 'utang';
        const displayWallet = (isUtang && utangWallet && utangWallet !== 'none')
          ? `UTANG (${utangWallet.toUpperCase()})`
          : wallet.toUpperCase();

        if (isIncome) {
          sendDiscordNotification(
            isUtang
              ? (isProjected ? "🔮 Projected Utang Borrowed" : "🤝 Utang Borrowed / Added")
              : (isProjected ? "🔮 Projected Value / Saving Planned" : "💰 Value Added / Saving"),
            isProjected
              ? `Planned **+${formatCurrency(amount)}** for **${displayWallet}** (*${finalTitle}*) by ${new Date(date).toLocaleDateString()}.`
              : `Added **+${formatCurrency(amount)}** to **${displayWallet}** (*${finalTitle}*).`,
            0x10b981,
            [
              { name: "Item", value: finalTitle, inline: true },
              ...(debtor ? [{ name: "Person", value: debtor, inline: true }] : []),
              { name: "Amount", value: `+${formatCurrency(amount)}`, inline: true },
              { name: "Account", value: displayWallet, inline: true },
              { name: "Status", value: isProjected ? "Projected" : "Actual", inline: true }
            ]
          );
        } else {
          sendDiscordNotification(
            isUtang
              ? (isProjected ? "🔮 Projected Utang Lent" : "🤝 Utang Lent")
              : (isProjected ? "🔮 Projected Expense Planned" : "💸 Expense Recorded"),
            isProjected
              ? `Planned **-${formatCurrency(amount)}** on *${finalTitle}* via **${displayWallet}** for ${new Date(date).toLocaleDateString()}.`
              : `Lent **-${formatCurrency(amount)}** on *${finalTitle}* via **${displayWallet}**.`,
            isProjected ? 0xf59e0b : 0xef4444,
            [
              { name: "Item", value: finalTitle, inline: true },
              ...(debtor ? [{ name: "Person", value: debtor, inline: true }] : []),
              { name: "Amount", value: `-${formatCurrency(amount)}`, inline: true },
              { name: "Account", value: displayWallet, inline: true },
              { name: "Status", value: isProjected ? "Projected" : "Actual", inline: true }
            ]
          );
        }
      }

      // Retain used payment method for future records
      settings.lastUsedWallet = wallet;
      if (utangWallet) settings.lastUsedUtangWallet = utangWallet;

      if (currentEditExpenseId && !applyWalletChanges) {
        // User explicitly chose "Keep Same Balance": guarantee zero change to every wallet (including Utang) across syncs & reloads
        wallets = preservedWallets;
        settings.utangManualOffset = roundMoney((Number(wallets.utang) || 0) - computeUtangFromItems(expenses));
      } else if (!currentEditExpenseId || (walletEffectChanged && applyWalletChanges)) {
        syncUtangWalletBalance();
        syncProjectedBaonToTarget();
      } else {
        syncProjectedBaonToTarget();
      }
      jeycubDebugLog('save_expense', {
        edit: Boolean(currentEditExpenseId),
        id: savedItemRef ? savedItemRef.id : null,
        title: finalTitle,
        type: isIncome ? 'in' : 'out',
        amt: amount,
        w: wallet,
        uw: utangWallet,
        debtor: debtor,
        proj: isProjected,
        paid: savedItemRef ? Boolean(savedItemRef.isPaid) : false,
        utang: wallets.utang,
        gcash: wallets.gcash,
        cash: wallets.cash
      });
      saveStorage(true, true);
      render();
      closeExpenseModal();
      hcTriggerPulseConfirm(document.getElementById('hero-overview-card'));
      const undoOpts = editUndoSnap ? {
        undoLabel: 'Undo',
        duration: 5000,
        onUndo: () => undoLastDeletedExpense(editUndoSnap)
      } : {};
      showToast('Saved successfully!', 'success', undoOpts);
    }

    document.getElementById('form-add-expense').addEventListener('submit', (e) => {
      e.preventDefault();
      handleSaveExpense(false);
    });

    function handleUnsaveToProjected() {
      if (!currentEditExpenseId) return;
      const item = expenses.find(e => e.id === currentEditExpenseId);
      if (!item) return;

      // 1. Revert actual wallet transaction effect based on current stored item values
      if (!item.isProjected) {
        const oldAmt = Number(item.amount) || 0;
        const oldWallet = item.wallet;
        const oldUtangWallet = item.utangWallet;
        const oldIsIncome = item.type === 'income';

        if (oldWallet && oldWallet !== 'none' && oldWallet !== 'utang') {
          adjustWallet(oldWallet, oldIsIncome ? -oldAmt : oldAmt);
        }
        if (oldWallet === 'utang' && oldUtangWallet) {
          adjustWallet(oldUtangWallet, oldIsIncome ? -oldAmt : oldAmt);
        }
        const oldPaidWallet = item.paidWallet || oldUtangWallet;
        if (oldWallet === 'utang' && item.isPaid && item.paidApplied) {
          adjustWallet(oldPaidWallet, oldIsIncome ? oldAmt : -oldAmt);
        }
      }

      // 2. Read any edits currently in the modal fields to preserve user changes
      const rawTitle = (document.getElementById('expense-input-title')?.value || '').trim();
      const rawAmountStr = (document.getElementById('expense-input-amount')?.value || '').trim();
      const parsedAmount = evalAmountExpression(rawAmountStr);
      const newAmount = !isNaN(parsedAmount) ? parsedAmount : (Number(item.amount) || 0);
      const newWallet = document.getElementById('expense-input-wallet')?.value || item.wallet || 'cash';
      const newUtangWallet = document.getElementById('expense-input-utang-wallet')?.value || item.utangWallet || null;
      const newDebtor = document.getElementById('expense-input-utang-person')?.value?.trim() || item.debtor || null;
      const dateVal = document.getElementById('expense-input-datetime')?.value;
      const newDate = dateVal ? new Date(dateVal).toISOString() : (item.date || new Date().toISOString());
      const chkIncome = document.getElementById('checkbox-toggle-income');
      const newIsIncome = chkIncome ? chkIncome.checked : (rawAmountStr.startsWith('+') || item.type === 'income');

      if (rawTitle) {
        item.title = rawTitle;
      }
      item.amount = newAmount;
      item.type = newIsIncome ? 'income' : 'expense';
      item.wallet = newWallet;
      item.utangWallet = newUtangWallet;
      item.debtor = newDebtor;
      item.date = newDate;

      // 3. Mark state as projected and customized
      item.isProjected = true;
      item.wasProjected = true;
      item.isCustomized = true;
      item.isPaid = false;
      item.paidApplied = false;
      item.paidWallet = null;
      if ((item.title || '').trim().toLowerCase() === 'baon' || item.wasProjectedBaon || (item.id && String(item.id).startsWith('exp_proj_baon_'))) {
        item.wasProjectedBaon = true;
      }

      // 4. Synchronize balances, target plan, and storage
      syncUtangWalletBalance();
      syncProjectedBaonToTarget();
      jeycubDebugLog('unsave_to_projected', { id: item.id, title: item.title, utang: wallets.utang, gcash: wallets.gcash });
      saveStorage(true, true);
      render();
      closeExpenseModal();

      if (typeof sendDiscordNotification === 'function') {
        const isUtang = item.wallet === 'utang';
        sendDiscordNotification(
          isUtang ? "🔮 Reverted Utang to Projected" : "🔮 Reverted to Projected",
          `**${item.title}** (${formatCurrency(item.amount)}) was moved back to projected plan. Account balance reverted.`,
          0xf59e0b,
          [
            { name: "Item", value: item.title, inline: true },
            ...(item.debtor ? [{ name: "Person", value: item.debtor, inline: true }] : []),
            { name: "Amount", value: formatCurrency(item.amount), inline: true },
            { name: "Status", value: "Projected", inline: true }
          ]
        );
      }

      showToast(item.type === 'income' ? 'Unsaved to projected income!' : 'Unsaved to projected expense!', 'info');
    }

    const btnSaveActualEl = document.getElementById('btn-save-as-actual');
    if (btnSaveActualEl) {
      btnSaveActualEl.addEventListener('click', () => {
        if (btnSaveActualEl.disabled) return;
        btnSaveActualEl.disabled = true;
        setTimeout(() => { if (btnSaveActualEl) btnSaveActualEl.disabled = false; }, 600);

        if (!currentEditExpenseId) {
          handleSaveExpense(true);
          return;
        }
        const item = expenses.find(e => e.id === currentEditExpenseId);
        if (!item) return;

        if (item.isProjected) {
          handleSaveExpense(true);
        } else if (item.wasProjected || item.convertedFromProjected || item.wasProjectedBaon || String(item.id).startsWith('exp_proj_baon_')) {
          handleUnsaveToProjected();
        }
      });
    }

    const btnMarkPaidUtang = document.getElementById('btn-mark-paid-utang');
    if (btnMarkPaidUtang) {
      btnMarkPaidUtang.addEventListener('click', async () => {
        if (!currentEditExpenseId) return;
        const item = expenses.find(e => e.id === currentEditExpenseId);
        if (!item) return;

        const willBePaid = !item.isPaid;
        const amt = Number(item.amount) || 0;
        let secWallet = item.paidWallet || item.utangWallet;

        if (willBePaid) {
          const chosenWallet = await showUtangPaidWalletPrompt(item);
          if (!chosenWallet) return;
          secWallet = chosenWallet;
        }

        if (!item.isProjected) {
          if (willBePaid) {
            // Settling Utang:
            // Borrowing (Income): repaid from wallet -> subtracts from chosen wallet
            // Lending (Expense): collected into wallet -> adds back to chosen wallet
            if (item.type === 'income') {
              adjustWallet(secWallet, -amt);
            } else {
              adjustWallet(secWallet, amt);
            }
          } else {
            // Re-opening Utang (Unmarking Paid):
            if (item.type === 'income') {
              adjustWallet(secWallet, amt);
            } else {
              if (secWallet && secWallet !== 'none' && wallets[secWallet] !== undefined) {
                const updated = roundMoney((Number(wallets[secWallet]) || 0) - amt);
                wallets[secWallet] = secWallet === 'cash' ? Math.max(0, updated) : updated;
              }
            }
          }
        }

        item.isPaid = willBePaid;
        item.paidApplied = willBePaid;
        item.paidWallet = willBePaid ? secWallet : null;

        syncUtangWalletBalance();
        saveStorage(true, true);
        render();
        closeExpenseModal();

        if (typeof sendDiscordNotification === 'function') {
          const actionText = willBePaid ? "✅ Utang Settled / Paid" : "🔄 Utang Re-opened / Unpaid";
          const descText = willBePaid
            ? `**${item.title}** (${formatCurrency(amt)}) marked as **Paid**! Settled in **${(secWallet || 'utang').toUpperCase()}**.`
            : `**${item.title}** (${formatCurrency(amt)}) marked as **Unpaid**! Reopened in **${(secWallet || 'utang').toUpperCase()}**.`;
          sendDiscordNotification(
            actionText,
            descText,
            willBePaid ? 0x10b981 : 0xf59e0b,
            [
              { name: "Item", value: item.title, inline: true },
              ...(item.debtor ? [{ name: "Person", value: item.debtor, inline: true }] : []),
              { name: "Amount", value: formatCurrency(amt), inline: true },
              { name: "Account", value: (secWallet && secWallet !== 'none' ? `UTANG (${secWallet.toUpperCase()})` : "UTANG"), inline: true },
              { name: "Status", value: willBePaid ? "Paid" : "Unpaid", inline: true }
            ]
          );
        }

        showToast(item.isPaid ? 'Utang marked as Paid! Wallet balance updated.' : 'Utang marked as Unpaid! Wallet balance updated.', 'success');
        if (item.isPaid) {
          const heroCard = document.getElementById('hero-overview-card');
          hcTriggerLiquidSlosh(heroCard);
          if (secWallet && secWallet !== 'none') {
            hcTriggerLiquidSlosh(document.querySelector(`.wallet-card[data-wallet="${secWallet}"]`));
          }
          const verb = item.type === 'income' ? 'paid' : 'collected';
          const who = (item.debtor || '').trim();
          const subLabel = who
            ? (item.type === 'income' ? `to ${who}` : `from ${who}`)
            : (item.title || 'Utang settled');
          const walletPill = (secWallet && secWallet !== 'none') ? secWallet.toUpperCase() : 'UTANG';
          hcShowPeakEndSettlement({
            hero: `${formatCurrency(amt)} ${verb}`,
            sub: subLabel,
            pill: walletPill
          });
        }
      });
    }

    const btnDeleteExp = document.getElementById('btn-delete-expense');
    if (btnDeleteExp) {
      btnDeleteExp.addEventListener('click', async () => {
        if (!currentEditExpenseId) return;
        const item = expenses.find(e => e.id === currentEditExpenseId);
        if (!item) return;
        await promptAndDeleteExpense(item);
      });
    }

    // Unified Cross-Platform Date & Time Picker Controller (PC, Android & iPhone)
    window.syncDatetimeTriggerDisplay = function() {
      const hiddenInput = document.getElementById('expense-input-datetime');
      const displayEl = document.getElementById('expense-datetime-display');
      if (!hiddenInput || !displayEl) return;

      const raw = hiddenInput.value;
      if (!raw) {
        displayEl.textContent = '--/--/---- --:-- --';
        return;
      }
      const parsed = new Date(raw);
      if (isNaN(parsed.getTime())) {
        displayEl.textContent = raw;
        return;
      }
      const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
      const mon = SHORT_MONTHS[parsed.getMonth()];
      const dd = parsed.getDate();
      const yyyy = parsed.getFullYear();
      let h = parsed.getHours();
      const ampm = h >= 12 ? 'PM' : 'AM';
      h = h % 12 || 12;
      const min = String(parsed.getMinutes()).padStart(2, '0');
      displayEl.textContent = `${mon} ${dd}, ${yyyy} ${h}:${min} ${ampm}`;
    };

    (function initCustomDatetimePicker() {
      const hiddenInput = document.getElementById('expense-input-datetime');
      const triggerBtn = document.getElementById('expense-datetime-trigger');
      const modal = document.getElementById('modal-datetime-picker');
      if (!hiddenInput || !triggerBtn || !modal) return;

      const monthSelect = document.getElementById('dt-select-month');
      const yearSelect = document.getElementById('dt-select-year');
      const daysContainer = document.getElementById('dt-cal-days');
      const colHour = document.getElementById('dt-col-hour');
      const colMinute = document.getElementById('dt-col-minute');
      const colAmpm = document.getElementById('dt-col-ampm');
      const btnPrev = document.getElementById('dt-prev-month');
      const btnNext = document.getElementById('dt-next-month');
      const btnToday = document.getElementById('btn-dt-today');
      const btnCancel = document.getElementById('btn-dt-cancel');
      const btnClose = document.getElementById('btn-dt-close');
      const btnApply = document.getElementById('btn-dt-apply');

      const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
      monthSelect.innerHTML = MONTHS.map((m, i) => `<option value="${i}">${m}</option>`).join('');

      const curYear = new Date().getFullYear();

      let state = {
        viewYear: curYear,
        viewMonth: new Date().getMonth(),
        selYear: curYear,
        selMonth: new Date().getMonth(),
        selDay: new Date().getDate(),
        hour12: 12,
        minute: 0,
        ampm: 'AM'
      };

      const renderCalendar = () => {
        monthSelect.value = String(state.viewMonth);
        yearSelect.textContent = String(state.viewYear);

        const firstDay = new Date(state.viewYear, state.viewMonth, 1).getDay();
        const daysInMonth = new Date(state.viewYear, state.viewMonth + 1, 0).getDate();
        const daysInPrev = new Date(state.viewYear, state.viewMonth, 0).getDate();
        const today = new Date();

        let html = '';
        for (let i = firstDay - 1; i >= 0; i--) {
          const d = daysInPrev - i;
          const prevM = state.viewMonth === 0 ? 11 : state.viewMonth - 1;
          const prevY = state.viewMonth === 0 ? state.viewYear - 1 : state.viewYear;
          html += `<button type="button" class="dt-cal-day is-outside" data-y="${prevY}" data-m="${prevM}" data-d="${d}">${d}</button>`;
        }
        for (let d = 1; d <= daysInMonth; d++) {
          const isToday = d === today.getDate() && state.viewMonth === today.getMonth() && state.viewYear === today.getFullYear();
          const isSel = d === state.selDay && state.viewMonth === state.selMonth && state.viewYear === state.selYear;
          html += `<button type="button" class="dt-cal-day${isToday ? ' is-today' : ''}${isSel ? ' is-selected' : ''}" data-y="${state.viewYear}" data-m="${state.viewMonth}" data-d="${d}">${d}</button>`;
        }
        const totalCells = firstDay + daysInMonth;
        const remaining = (7 - (totalCells % 7)) % 7;
        for (let d = 1; d <= remaining; d++) {
          const nextM = state.viewMonth === 11 ? 0 : state.viewMonth + 1;
          const nextY = state.viewMonth === 11 ? state.viewYear + 1 : state.viewYear;
          html += `<button type="button" class="dt-cal-day is-outside" data-y="${nextY}" data-m="${nextM}" data-d="${d}">${d}</button>`;
        }
        daysContainer.innerHTML = html;
      };

      const renderTimeColumns = (scrollToSelected = false) => {
        let hHtml = '';
        for (let h = 1; h <= 12; h++) {
          const label = String(h).padStart(2, '0');
          hHtml += `<button type="button" class="dt-time-opt${state.hour12 === h ? ' is-selected' : ''}" data-hour="${h}">${label}</button>`;
        }
        colHour.innerHTML = hHtml;

        let mHtml = '';
        for (let m = 0; m < 60; m++) {
          const label = String(m).padStart(2, '0');
          mHtml += `<button type="button" class="dt-time-opt${state.minute === m ? ' is-selected' : ''}" data-min="${m}">${label}</button>`;
        }
        colMinute.innerHTML = mHtml;

        colAmpm.innerHTML = ['AM', 'PM'].map(p =>
          `<button type="button" class="dt-time-opt${state.ampm === p ? ' is-selected' : ''}" data-ampm="${p}">${p}</button>`
        ).join('');

        if (scrollToSelected) {
          requestAnimationFrame(() => {
            colHour.querySelector('.is-selected')?.scrollIntoView({ block: 'center', behavior: 'instant' });
            colMinute.querySelector('.is-selected')?.scrollIntoView({ block: 'center', behavior: 'instant' });
          });
        }
      };

      let activeTargetInput = hiddenInput;
      let activeOnApply = syncDatetimeTriggerDisplay;

      const openPicker = () => {
        const val = activeTargetInput ? activeTargetInput.value : '';
        const parsed = val ? new Date(val) : new Date();
        const d = isNaN(parsed.getTime()) ? new Date() : parsed;
        const h24 = d.getHours();
        state = {
          viewYear: d.getFullYear(),
          viewMonth: d.getMonth(),
          selYear: d.getFullYear(),
          selMonth: d.getMonth(),
          selDay: d.getDate(),
          hour12: h24 % 12 || 12,
          minute: d.getMinutes(),
          ampm: h24 >= 12 ? 'PM' : 'AM'
        };
        renderCalendar();
        renderTimeColumns(true);
        modal.classList.add('is-active');
      };

      const closePicker = () => {
        modal.classList.remove('is-active');
      };

      daysContainer.addEventListener('click', (e) => {
        const btn = e.target.closest('.dt-cal-day');
        if (!btn) return;
        state.selYear = parseInt(btn.dataset.y, 10);
        state.selMonth = parseInt(btn.dataset.m, 10);
        state.selDay = parseInt(btn.dataset.d, 10);
        state.viewYear = state.selYear;
        state.viewMonth = state.selMonth;
        renderCalendar();
      });

      // Scroll wheel / touchpad two-finger scroll over calendar pane to change month
      const calPane = daysContainer.closest('.dt-cal-pane') || daysContainer.parentElement || daysContainer;
      if (calPane) {
        let wheelAccum = 0;
        let wheelCooldownUntil = 0;
        const stepMonth = (dir) => {
          state.viewMonth += dir;
          if (state.viewMonth < 0) { state.viewMonth = 11; state.viewYear -= 1; }
          else if (state.viewMonth > 11) { state.viewMonth = 0; state.viewYear += 1; }
          renderCalendar();
        };
        calPane.addEventListener('wheel', (e) => {
          if (e.target.closest('.custom-select-menu')) return;
          e.preventDefault();
          e.stopPropagation();
          const now = Date.now();
          if (now < wheelCooldownUntil) return;
          const dy = Math.abs(e.deltaY) >= Math.abs(e.deltaX) ? e.deltaY : e.deltaX;
          if (!dy) return;
          wheelAccum += dy;
          if (Math.abs(wheelAccum) >= 28) {
            stepMonth(wheelAccum > 0 ? 1 : -1);
            wheelAccum = 0;
            wheelCooldownUntil = now + 180;
          }
        }, { passive: false });

        let touchStartY = 0;
        calPane.addEventListener('touchstart', (e) => {
          if (e.touches && e.touches.length === 1) touchStartY = e.touches[0].clientY;
        }, { passive: true });
        calPane.addEventListener('touchend', (e) => {
          if (!touchStartY || !e.changedTouches || !e.changedTouches.length) return;
          const dy = e.changedTouches[0].clientY - touchStartY;
          touchStartY = 0;
          if (Math.abs(dy) >= 36) {
            stepMonth(dy < 0 ? 1 : -1);
          }
        }, { passive: true });
      }

      colHour.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-hour]');
        if (!btn) return;
        state.hour12 = parseInt(btn.dataset.hour, 10);
        renderTimeColumns(false);
      });

      colMinute.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-min]');
        if (!btn) return;
        state.minute = parseInt(btn.dataset.min, 10);
        renderTimeColumns(false);
      });

      colAmpm.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-ampm]');
        if (!btn) return;
        state.ampm = btn.dataset.ampm;
        renderTimeColumns(false);
      });

      const attachInlineTimeEdit = (colEl, type) => {
        const startEdit = (btn) => {
          if (!btn || colEl.querySelector('.dt-time-input')) return;
          const initialVal = type === 'hour' ? btn.dataset.hour : btn.dataset.min;
          const input = document.createElement('input');
          input.type = 'text';
          input.inputMode = 'numeric';
          input.maxLength = 2;
          input.className = 'dt-time-input mono';
          input.value = String(initialVal).padStart(2, '0');
          input.setAttribute('aria-label', type === 'hour' ? 'Type hour' : 'Type minute');

          let finished = false;
          const commit = () => {
            if (finished) return;
            finished = true;
            const raw = input.value.trim();
            const n = parseInt(raw, 10);
            if (!isNaN(n)) {
              if (type === 'hour') {
                if (n === 0) {
                  state.hour12 = 12;
                  state.ampm = 'AM';
                } else if (n >= 13 && n <= 23) {
                  state.hour12 = n - 12;
                  state.ampm = 'PM';
                } else {
                  state.hour12 = Math.max(1, Math.min(12, n));
                }
              } else {
                state.minute = Math.max(0, Math.min(59, n));
              }
            }
            renderTimeColumns(true);
          };

          const cancel = () => {
            if (finished) return;
            finished = true;
            renderTimeColumns(false);
          };

          input.addEventListener('input', () => {
            input.value = input.value.replace(/\D/g, '').slice(0, 2);
          });
          input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              commit();
            } else if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              cancel();
            }
          });
          input.addEventListener('blur', commit);

          btn.replaceWith(input);
          input.focus();
          input.select();
        };

        colEl.addEventListener('dblclick', (e) => {
          const btn = e.target.closest('.dt-time-opt');
          if (btn) startEdit(btn);
        });

        // Mobile double-tap support
        let lastTapTime = 0;
        let lastTapVal = null;
        let touchMoved = false;
        colEl.addEventListener('touchstart', () => { touchMoved = false; }, { passive: true });
        colEl.addEventListener('touchmove', () => { touchMoved = true; }, { passive: true });
        colEl.addEventListener('touchend', (e) => {
          if (touchMoved) return;
          const btn = e.target.closest('.dt-time-opt');
          if (!btn) return;
          const val = type === 'hour' ? btn.dataset.hour : btn.dataset.min;
          const now = Date.now();
          if (lastTapVal === val && now - lastTapTime < 340) {
            e.preventDefault();
            lastTapTime = 0;
            lastTapVal = null;
            startEdit(btn);
          } else {
            lastTapTime = now;
            lastTapVal = val;
          }
        });
      };

      attachInlineTimeEdit(colHour, 'hour');
      attachInlineTimeEdit(colMinute, 'minute');

      monthSelect.addEventListener('change', () => {
        state.viewMonth = parseInt(monthSelect.value, 10);
        renderCalendar();
      });

      const startYearEdit = () => {
        if (!yearSelect.isConnected || yearSelect.parentNode.querySelector('.dt-cal-year-input')) return;
        const input = document.createElement('input');
        input.type = 'text';
        input.inputMode = 'numeric';
        input.maxLength = 4;
        input.className = 'dt-cal-year-input mono';
        input.value = String(state.viewYear);
        input.setAttribute('aria-label', 'Type year');

        let finished = false;
        const finish = (apply) => {
          if (finished) return;
          finished = true;
          if (apply) {
            const parsed = parseInt(input.value.trim(), 10);
            if (!isNaN(parsed) && parsed >= 1900 && parsed <= 2100) {
              state.viewYear = parsed;
            }
          }
          input.replaceWith(yearSelect);
          renderCalendar();
        };

        input.addEventListener('input', () => {
          input.value = input.value.replace(/\D/g, '').slice(0, 4);
        });
        input.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            finish(true);
          } else if (e.key === 'Escape') {
            e.preventDefault();
            e.stopPropagation();
            finish(false);
          }
        });
        input.addEventListener('blur', () => finish(true));

        yearSelect.replaceWith(input);
        input.focus();
        input.select();
      };

      yearSelect.addEventListener('dblclick', startYearEdit);
      let lastYearTap = 0;
      yearSelect.addEventListener('touchend', (e) => {
        const now = Date.now();
        if (now - lastYearTap < 340) {
          e.preventDefault();
          lastYearTap = 0;
          startYearEdit();
        } else {
          lastYearTap = now;
        }
      });

      btnPrev.addEventListener('click', () => {
        if (state.viewMonth === 0) {
          state.viewMonth = 11;
          state.viewYear--;
        } else {
          state.viewMonth--;
        }
        renderCalendar();
      });

      btnNext.addEventListener('click', () => {
        if (state.viewMonth === 11) {
          state.viewMonth = 0;
          state.viewYear++;
        } else {
          state.viewMonth++;
        }
        renderCalendar();
      });

      btnToday.addEventListener('click', () => {
        const now = new Date();
        const h24 = now.getHours();
        state = {
          viewYear: now.getFullYear(),
          viewMonth: now.getMonth(),
          selYear: now.getFullYear(),
          selMonth: now.getMonth(),
          selDay: now.getDate(),
          hour12: h24 % 12 || 12,
          minute: now.getMinutes(),
          ampm: h24 >= 12 ? 'PM' : 'AM'
        };
        renderCalendar();
        renderTimeColumns(true);
      });

      btnApply.addEventListener('click', () => {
        let h24 = state.hour12 % 12;
        if (state.ampm === 'PM') h24 += 12;
        const yyyy = String(state.selYear).padStart(4, '0');
        const mm = String(state.selMonth + 1).padStart(2, '0');
        const dd = String(state.selDay).padStart(2, '0');
        const hh = String(h24).padStart(2, '0');
        const min = String(state.minute).padStart(2, '0');
        if (activeTargetInput) {
          activeTargetInput.value = `${yyyy}-${mm}-${dd}T${hh}:${min}`;
        }
        if (typeof activeOnApply === 'function') activeOnApply();
        closePicker();
      });

      btnCancel.addEventListener('click', closePicker);
      btnClose.addEventListener('click', closePicker);
      triggerBtn.addEventListener('click', () => {
        activeTargetInput = hiddenInput;
        activeOnApply = syncDatetimeTriggerDisplay;
        openPicker();
      });
      window.openCustomDatetimePickerFor = function(targetInput, onApply) {
        activeTargetInput = targetInput || hiddenInput;
        activeOnApply = onApply || syncDatetimeTriggerDisplay;
        openPicker();
      };

      window.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && modal.classList.contains('is-active')) {
          closePicker();
        }
      });

      syncDatetimeTriggerDisplay();
    })();

    (function initCustomSelects() {
      const instances = [];

      const closeAll = (except = null) => {
        instances.forEach((inst) => {
          if (inst !== except) inst.close();
        });
      };

      document.querySelectorAll('select.form-select, select.dt-cal-select').forEach((selectEl) => {
        if (selectEl.dataset.customSelectInit === 'true') return;
        selectEl.dataset.customSelectInit = 'true';
        const isCompact = selectEl.classList.contains('dt-cal-select');

        const wrap = document.createElement('div');
        wrap.className = 'custom-select-wrap' + (isCompact ? ' is-compact' : '');
        selectEl.parentNode.insertBefore(wrap, selectEl);
        wrap.appendChild(selectEl);
        selectEl.classList.add('custom-select-native');
        selectEl.tabIndex = -1;
        selectEl.setAttribute('aria-hidden', 'true');

        const trigger = document.createElement('button');
        trigger.type = 'button';
        trigger.className = 'custom-select-trigger';
        trigger.setAttribute('aria-haspopup', 'listbox');
        trigger.setAttribute('aria-expanded', 'false');
        trigger.innerHTML = `<span class="custom-select-value"></span><i class="fa-solid fa-chevron-down custom-select-chevron" aria-hidden="true"></i>`;
        wrap.appendChild(trigger);

        const valueSpan = trigger.querySelector('.custom-select-value');
        const menu = document.createElement('div');
        menu.className = 'custom-select-menu' + (isCompact ? ' is-compact' : '');
        menu.setAttribute('role', 'listbox');
        document.body.appendChild(menu);

        const renderOptions = () => {
          const currentVal = selectEl.value;
          const opts = Array.from(selectEl.options);
          const selectedOpt = opts.find((o) => o.value === currentVal) || opts[0];
          valueSpan.textContent = selectedOpt ? selectedOpt.textContent : '';

          menu.innerHTML = '';
          opts.forEach((opt) => {
            const btn = document.createElement('button');
            btn.type = 'button';
            btn.className = 'custom-select-option' + (opt.value === currentVal ? ' is-selected' : '');
            btn.setAttribute('role', 'option');
            btn.setAttribute('aria-selected', opt.value === currentVal ? 'true' : 'false');
            btn.dataset.value = opt.value;

            const lbl = document.createElement('span');
            lbl.textContent = opt.textContent;
            const chk = document.createElement('i');
            chk.className = 'fa-solid fa-check custom-select-check';
            chk.setAttribute('aria-hidden', 'true');

            btn.appendChild(lbl);
            btn.appendChild(chk);
            btn.addEventListener('click', (e) => {
              e.stopPropagation();
              if (selectEl.value !== opt.value) {
                selectEl.value = opt.value;
                selectEl.dispatchEvent(new Event('change', { bubbles: true }));
              }
              close();
            });
            menu.appendChild(btn);
          });
        };

        const positionMenu = () => {
          const rect = trigger.getBoundingClientRect();
          const menuWidth = isCompact ? Math.max(rect.width, 108) : rect.width;
          const leftPos = Math.min(rect.left, window.innerWidth - menuWidth - 8);
          menu.style.left = `${Math.max(8, leftPos)}px`;
          menu.style.width = `${menuWidth}px`;

          const maxAllowed = Math.min(420, window.innerHeight - 24);
          const menuHeight = Math.min(menu.scrollHeight || maxAllowed, maxAllowed);
          const spaceBelow = window.innerHeight - rect.bottom - 10;
          const openAbove = spaceBelow < menuHeight && rect.top > spaceBelow;

          menu.classList.toggle('is-above', openAbove);
          if (openAbove) {
            menu.style.top = `${Math.max(8, rect.top - menuHeight - 6)}px`;
          } else {
            const topPos = Math.min(rect.bottom + 6, window.innerHeight - menuHeight - 8);
            menu.style.top = `${Math.max(8, topPos)}px`;
          }
        };

        const open = () => {
          closeAll(inst);
          renderOptions();
          menu.classList.add('is-open');
          positionMenu();
          menu.querySelector('.is-selected')?.scrollIntoView({ block: 'nearest' });
          trigger.classList.add('is-open');
          trigger.setAttribute('aria-expanded', 'true');
        };

        const close = () => {
          menu.classList.remove('is-open');
          trigger.classList.remove('is-open');
          trigger.setAttribute('aria-expanded', 'false');
        };

        const inst = { open, close, menu, trigger };
        instances.push(inst);

        trigger.addEventListener('click', (e) => {
          e.stopPropagation();
          if (menu.classList.contains('is-open')) {
            close();
          } else {
            open();
          }
        });

        selectEl.addEventListener('change', renderOptions);

        const nativeValueDesc = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value');
        if (nativeValueDesc && nativeValueDesc.set && nativeValueDesc.get) {
          Object.defineProperty(selectEl, 'value', {
            get() {
              return nativeValueDesc.get.call(this);
            },
            set(val) {
              nativeValueDesc.set.call(this, val);
              renderOptions();
            },
            configurable: true
          });
        }

        const mo = new MutationObserver(renderOptions);
        mo.observe(selectEl, { childList: true, subtree: true });

        renderOptions();
      });

      document.addEventListener('click', (e) => {
        if (!e.target.closest('.custom-select-wrap') && !e.target.closest('.custom-select-menu')) {
          closeAll();
        }
      });

      window.addEventListener('resize', () => closeAll());
      window.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && instances.some((i) => i.menu.classList.contains('is-open'))) {
          e.stopPropagation();
          closeAll();
        }
      }, true);
    })();

    // Amount Input Live Listener & Toggle Button
    function evalAmountExpression(rawStr, allowNegative = false) {
      let expr = String(rawStr || '').trim().replace(/,/g, '');
      if (!expr) return NaN;
      if (!/^[0-9+\-*/().\s]+$/.test(expr)) return NaN;
      let openCount = 0;
      for (const ch of expr) {
        if (ch === '(') openCount++;
        else if (ch === ')') openCount = Math.max(0, openCount - 1);
      }
      if (openCount > 0) expr += ')'.repeat(openCount);
      try {
        const res = Function('"use strict"; return (' + expr + ')')();
        if (typeof res === 'number' && isFinite(res)) {
          const val = allowNegative ? res : Math.abs(res);
          return Math.round((val + Number.EPSILON) * 100) / 100;
        }
      } catch (_) {}
      return NaN;
    }

    const btnToggleHideExp = document.getElementById('btn-toggle-hide-expense');
    if (btnToggleHideExp) {
      btnToggleHideExp.addEventListener('click', () => {
        currentExpenseHidden = !currentExpenseHidden;
        updateHideExpenseButtonUI();
      });
    }

    const btnToggleStrikeExpense = document.getElementById('btn-toggle-strike-expense');
    if (btnToggleStrikeExpense) {
      btnToggleStrikeExpense.addEventListener('click', () => {
        currentExpenseNoStrike = !currentExpenseNoStrike;
        updateStrikeExpenseButtonUI();
      });
    }

    const inputAmount = document.getElementById('expense-input-amount');
    if (inputAmount) {
      inputAmount.addEventListener('input', (e) => {
        const val = e.target.value.trim();
        const negPlusMatch = val.match(/^-(\d+(?:\.\d+)?)\+(.*)$/);
        if (negPlusMatch) {
          e.target.value = `-(${negPlusMatch[1]}+${negPlusMatch[2]}`;
          return;
        }
        const chk = document.getElementById('checkbox-toggle-income');
        if (val.startsWith('+')) {
          if (chk && !chk.checked) {
            chk.checked = true;
            updateIncomeModeUI(true);
          }
        } else if (val.startsWith('-')) {
          if (chk && chk.checked) {
            chk.checked = false;
            updateIncomeModeUI(false);
          }
        }
      });
    }

    const selectWallet = document.getElementById('expense-input-wallet');
    if (selectWallet) {
      selectWallet.addEventListener('change', () => {
        settings.lastUsedWallet = selectWallet.value;
        saveStorage(true);
        const chk = document.getElementById('checkbox-toggle-income');
        const rawAmount = (document.getElementById('expense-input-amount') ? document.getElementById('expense-input-amount').value : '').trim();
        const isInc = chk ? chk.checked : rawAmount.startsWith('+');
        updateIncomeModeUI(isInc);
        updateUtangWalletVisibility();
      });
    }

    const selectUtangWallet = document.getElementById('expense-input-utang-wallet');
    if (selectUtangWallet) {
      selectUtangWallet.addEventListener('change', () => {
        settings.lastUsedUtangWallet = selectUtangWallet.value;
        saveStorage(true);
      });
    }

    const inpUtangPerson = document.getElementById('expense-input-utang-person');
    if (inpUtangPerson) {
      inpUtangPerson.addEventListener('input', (e) => {
        renderUtangPersonSuggestions(e.target.value);
      });
      inpUtangPerson.addEventListener('focus', (e) => {
        renderUtangPersonSuggestions(e.target.value);
      });
      inpUtangPerson.addEventListener('blur', () => {
        setTimeout(() => {
          const dropdown = document.getElementById('utang-person-suggestions');
          if (dropdown) dropdown.style.display = 'none';
        }, 180);
      });
    }

    document.addEventListener('click', (e) => {
      const dropdown = document.getElementById('utang-person-suggestions');
      const input = document.getElementById('expense-input-utang-person');
      if (dropdown && input && !input.contains(e.target) && !dropdown.contains(e.target)) {
        dropdown.style.display = 'none';
      }
    });

    const chkToggleIncome = document.getElementById('checkbox-toggle-income');
    if (chkToggleIncome) {
      chkToggleIncome.addEventListener('change', (e) => {
        const input = document.getElementById('expense-input-amount');
        if (!input) return;
        let val = input.value.trim();
        if (e.target.checked) {
          val = '+' + val.replace(/^[+-]\s*/, '');
        } else {
          val = '-' + val.replace(/^[+-]\s*/, '');
        }
        input.value = val;
        input.focus();
        updateIncomeModeUI(e.target.checked);
      });
    }

    const btnToggleIncome = document.getElementById('btn-toggle-income');
    if (btnToggleIncome) {
      btnToggleIncome.addEventListener('click', () => {
        const input = document.getElementById('expense-input-amount');
        if (!input) return;
        let val = input.value.trim();
        if (val.startsWith('+')) {
          val = val.replace(/^\++\s*/, '');
        } else {
          val = '+' + val;
        }
        input.value = val;
        input.focus();
        updateIncomeModeUI(val.startsWith('+'));
      });
    }

    // Modal Triggers
    const btnOpenExpBottom = document.getElementById('btn-open-expense-bottom');
    if (btnOpenExpBottom) btnOpenExpBottom.addEventListener('click', openExpenseModal);
    const btnCloseExp = document.getElementById('btn-close-expense');
    if (btnCloseExp) btnCloseExp.addEventListener('click', closeExpenseModal);
    const btnCancelExp = document.getElementById('btn-cancel-expense');
    if (btnCancelExp) btnCancelExp.addEventListener('click', closeExpenseModal);

    const btnCloseSettings = document.getElementById('btn-close-settings');
    if (btnCloseSettings) btnCloseSettings.addEventListener('click', closeSettingsModal);

    document.getElementById('btn-save-settings').addEventListener('click', () => {
      settings.discordWebhookUrl = document.getElementById('setting-webhook-url').value.trim();

      const cashVal = parseFloat(document.getElementById('setting-wallet-cash').value);
      const mariVal = parseFloat(document.getElementById('setting-wallet-maribank').value);
      const bdoVal = parseFloat(document.getElementById('setting-wallet-bdo').value);
      const gcashVal = parseFloat(document.getElementById('setting-wallet-gcash').value);
      const utangVal = parseFloat(document.getElementById('setting-wallet-utang').value);

      wallets.cash = isNaN(cashVal) ? 0 : cashVal;
      wallets.maribank = isNaN(mariVal) ? 0 : mariVal;
      wallets.bdo = isNaN(bdoVal) ? 0 : bdoVal;
      wallets.gcash = isNaN(gcashVal) ? 0 : gcashVal;
      wallets.utang = isNaN(utangVal) ? 0 : utangVal;

      saveStorage();
      syncProjectedBaonToTarget();
      render();
      closeSettingsModal();
    });

    // Close on backdrop click
    document.querySelectorAll('.modal-overlay').forEach(overlay => {
      overlay.addEventListener('click', (e) => {
        if (e.target === overlay) {
          overlay.classList.remove('is-active');
        }
      });
    });

    // Close/cancel topmost active modal on Escape
    window.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return;
      // Sub-modals & confirm dialogs handle their own Escape
      if (
        document.getElementById('modal-datetime-picker')?.classList.contains('is-active') ||
        document.getElementById('modal-utang-paid-wallet')?.classList.contains('is-active') ||
        document.getElementById('modal-app-confirm')?.classList.contains('is-active')
      ) {
        return;
      }
      const expenseModal = document.getElementById('modal-expense');
      if (expenseModal && expenseModal.classList.contains('is-active')) {
        const cancelBtn = document.getElementById('btn-cancel-expense');
        if (cancelBtn) cancelBtn.click();
        else expenseModal.classList.remove('is-active');
        return;
      }
      const activeOverlays = Array.from(document.querySelectorAll('.modal-overlay.is-active'));
      if (activeOverlays.length > 0) {
        activeOverlays[activeOverlays.length - 1].classList.remove('is-active');
      }
    });

    // Search and Filter Listeners for Expenses (if present)
    const expenseSearchInput = document.getElementById('expense-search-input');
    if (expenseSearchInput) {
      expenseSearchInput.addEventListener('input', (e) => {
        currentExpenseSearch = e.target.value.trim();
        renderExpensesTimeline();
      });
    }

    document.querySelectorAll('[data-expense-filter]').forEach(btn => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('[data-expense-filter]').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        settings.expenseFilter = btn.getAttribute('data-expense-filter');
        saveStorage();
        renderExpensesTimeline();
      });
    });

    // Test Webhook
    document.getElementById('btn-test-webhook').addEventListener('click', async () => {
      const btn = document.getElementById('btn-test-webhook');
      const url = document.getElementById('setting-webhook-url').value.trim();
      if (!url) {
        hcTriggerInlineShake(btn);
        showToast('Please enter a Discord Webhook URL first.', 'error');
        return;
      }
      const origHtml = btn.innerHTML;
      btn.classList.add('is-sending');
      btn.disabled = true;
      try {
        await fetch(url, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            embeds: [{
              title: "🔔 Test Notification from JeyCub Finance Tracker",
              description: "Your Discord webhook is configured and working perfectly!",
              color: 0xea580c,
              timestamp: new Date().toISOString()
            }]
          })
        });
        btn.classList.remove('is-sending');
        btn.innerHTML = '<i class="fa-solid fa-check"></i> Sent';
        setTimeout(() => { btn.innerHTML = origHtml; }, 1200);
        showToast('Test notification sent to Discord!', 'success');
      } catch (e) {
        btn.classList.remove('is-sending');
        hcTriggerInlineShake(btn);
        showToast('Failed to send webhook: ' + e.message, 'error');
      } finally {
        btn.disabled = false;
      }
    });

    // Backup & Restore
    document.getElementById('btn-export-data').addEventListener('click', () => {
      const expBtn = document.getElementById('btn-export-data');
      if (expBtn && !hcReducedMotion()) {
        expBtn.classList.remove('is-downloading');
        void expBtn.offsetWidth;
        expBtn.classList.add('is-downloading');
        setTimeout(() => expBtn.classList.remove('is-downloading'), 550);
      }
      const exportPayload = {
        app: "JeyCub Finance Tracker",
        version: "3.0.0",
        exportDate: new Date().toISOString(),
        expenses: expenses,
        debts: debts,
        wallets: wallets,
        settings: settings
      };
      const dataStr = "data:text/json;charset=utf-8," + encodeURIComponent(JSON.stringify(exportPayload, null, 2));
      const downloadAnchor = document.createElement('a');
      downloadAnchor.setAttribute("href", dataStr);
      downloadAnchor.setAttribute("download", `jeycub_finance_backup_${new Date().toISOString().slice(0,10)}.json`);
      document.body.appendChild(downloadAnchor);
      downloadAnchor.click();
      downloadAnchor.remove();
      showToast('Backup file downloaded successfully!', 'success');
    });

    document.getElementById('input-import-file').addEventListener('change', (e) => {
      const file = e.target.files[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = (event) => {
        try {
          const imported = JSON.parse(event.target.result);
          if (Array.isArray(imported)) {
            debts = imported;
            saveStorage();
            render();
            showToast(`Imported ${imported.length} debt records!`, 'success');
          } else if (imported && typeof imported === 'object') {
            if (Array.isArray(imported.debts)) debts = imported.debts;
            if (Array.isArray(imported.expenses)) expenses = imported.expenses;
            if (imported.wallets) wallets = { ...wallets, ...imported.wallets };
            if (imported.settings) settings = { ...settings, ...imported.settings };
            saveStorage();
            render();
            showToast('Successfully restored backup data!', 'success');
          } else {
            showToast('Invalid backup file format.', 'error');
          }
        } catch (err) {
          showToast('Failed to parse JSON file.', 'error');
        }
      };
      reader.readAsText(file);
    });

    document.getElementById('btn-clear-all').addEventListener('click', async () => {
      const ok = await showAppConfirm({
        title: 'Reset All Data?',
        message: 'Are you sure you want to delete <strong>ALL expenses and records</strong>?<br><span style="color: var(--color-error); font-weight: 600;">This cannot be undone.</span>',
        confirmText: 'Reset Everything',
        cancelText: 'Cancel',
        isDanger: true,
        icon: 'fa-triangle-exclamation'
      });
      if (ok) {
        debts = [];
        expenses = [];
        wallets = { cash: 0, maribank: 0, bdo: 0, gcash: 0, utang: 0 };
        saveStorage();
        render();
        closeSettingsModal();
        showToast('All financial records have been reset.', 'info');
      }
    });

    // Brand Navigation Popup Controller (Tap: standard menu | Hold 450ms: reveal Games)
    function initBrandNavPopup() {
      const trigger = document.getElementById('brand-nav-trigger');
      const popup = document.getElementById('brand-nav-popup');
      if (!trigger || !popup) return;

      let backdrop = document.getElementById('brand-nav-backdrop');
      if (!backdrop) {
        backdrop = document.createElement('div');
        backdrop.id = 'brand-nav-backdrop';
        backdrop.className = 'brand-nav-backdrop';
        document.body.appendChild(backdrop);
      }
      if (popup.parentElement !== document.body) {
        document.body.appendChild(popup);
      }

      const HOLD_DELAY_MS = 450;
      let holdTimer = null;
      let longPressTriggered = false;
      let isPressed = false;
      let suppressNextClick = false;
      let startX = 0;
      let startY = 0;

      function clearHoldTimer() {
        if (holdTimer !== null) {
          clearTimeout(holdTimer);
          holdTimer = null;
        }
      }

      function resetPressState() {
        clearHoldTimer();
        isPressed = false;
      }

      function closePopup() {
        popup.classList.remove('is-open', 'show-games');
        backdrop.classList.remove('is-open');
        trigger.setAttribute('aria-expanded', 'false');
        popup.setAttribute('aria-hidden', 'true');
        trigger.classList.remove('active');
      }
      window.closeBrandNavPopup = closePopup;

      function openPopup(showGames = false) {
        popup.classList.toggle('show-games', !!showGames);
        popup.classList.add('is-open');
        backdrop.classList.add('is-open');
        trigger.setAttribute('aria-expanded', 'true');
        popup.setAttribute('aria-hidden', 'false');
        trigger.classList.add('active');
      }

      backdrop.addEventListener('click', () => closePopup());

      // Prevent native long-press text selection, magnifier, and callout
      trigger.addEventListener('touchstart', (e) => {
        if (e.cancelable) e.preventDefault();
      }, { passive: false });
      trigger.addEventListener('selectstart', (e) => e.preventDefault());
      trigger.addEventListener('dragstart', (e) => e.preventDefault());
      trigger.addEventListener('contextmenu', (e) => e.preventDefault());

      trigger.addEventListener('pointerdown', (e) => {
        if (e.pointerType === 'mouse' && e.button !== 0) return;
        if (e.pointerType === 'mouse') e.preventDefault();
        clearHoldTimer();
        isPressed = true;
        longPressTriggered = false;
        startX = e.clientX;
        startY = e.clientY;

        holdTimer = setTimeout(() => {
          holdTimer = null;
          isPressed = false;
          longPressTriggered = true;
          openPopup(true);
          if (navigator.vibrate) {
            try { navigator.vibrate(15); } catch (_) {}
          }
        }, HOLD_DELAY_MS);
      });

      trigger.addEventListener('pointermove', (e) => {
        if (!isPressed || holdTimer === null) return;
        if (Math.hypot(e.clientX - startX, e.clientY - startY) > 12) {
          resetPressState();
        }
      });

      trigger.addEventListener('pointerup', (e) => {
        if (!isPressed) return;
        const wasHold = longPressTriggered;
        resetPressState();
        if (!wasHold && e.pointerType !== 'mouse') {
          suppressNextClick = true;
          setTimeout(() => { suppressNextClick = false; }, 400);
          if (popup.classList.contains('is-open')) closePopup();
          else openPopup(false);
        }
      });

      trigger.addEventListener('pointercancel', resetPressState);
      trigger.addEventListener('pointerleave', (e) => {
        if (e.pointerType === 'mouse') resetPressState();
      });

      trigger.addEventListener('click', (e) => {
        e.stopPropagation();
        if (longPressTriggered || suppressNextClick) {
          longPressTriggered = false;
          suppressNextClick = false;
          return;
        }
        const isOpen = popup.classList.contains('is-open');
        if (isOpen) closePopup();
        else openPopup(false);
      });

      document.addEventListener('click', (e) => {
        if (!trigger.contains(e.target) && !popup.contains(e.target)) {
          closePopup();
        }
      });

      document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && popup.classList.contains('is-open')) {
          closePopup();
          trigger.focus();
        }
      });
    }

    // ==========================================================================
    // LED BOARD (HD Text Scroller + HD Freehand Drawing) — 🔆 view
    // ==========================================================================
    function initLedBoard() {
      const app = document.getElementById('led-app');
      const wrap = document.getElementById('led-board-wrap');
      const canvas = document.getElementById('led-canvas');
      if (!app || !wrap || !canvas) return;
      const ctx = canvas.getContext('2d');

      const SPEEDS = [0, 0.38, 1.18]; // 0 = paused/static, 1 = 1x, 2 = 3x
      const SPEED_LABELS = ['Paused', '1×', '3×'];
      const BASIC_COLORS = [
        '#ef4444','#f97316','#facc15','#84cc16','#22c55e','#22d3ee',
        '#3b82f6','#6366f1','#a855f7','#ec4899','#a1a1aa','#ffffff'
      ];
      const STORE_KEY = 'jeycub_led_hd_v2';
      let DRAW_W = 1920;
      const DRAW_H = 1080;

      const isValidHex = (c) => typeof c === 'string' && /^#[0-9a-fA-F]{6}$/.test(c);
      let state = { mode: 'text', text: 'JEYCUB', color: '#f97316', speed: 1, tool: 'pen', drawing: null };
      try {
        const saved = JSON.parse(localStorage.getItem(STORE_KEY) || localStorage.getItem('jeycub_led_state_v1') || 'null');
        if (saved && typeof saved === 'object') {
          state = {
            mode: saved.mode === 'draw' ? 'draw' : 'text',
            text: typeof saved.text === 'string' ? saved.text : 'JEYCUB',
            color: isValidHex(saved.color) ? saved.color : '#f97316',
            speed: Number.isInteger(saved.speed) && saved.speed >= 0 && saved.speed < SPEEDS.length ? saved.speed : 1,
            tool: saved.tool === 'eraser' ? 'eraser' : 'pen',
            drawing: typeof saved.drawing === 'string' ? saved.drawing : null
          };
        }
      } catch (_) {}

      // Offscreen full-HD drawing layer
      const drawLayer = document.createElement('canvas');
      drawLayer.width = DRAW_W;
      drawLayer.height = DRAW_H;
      const dctx = drawLayer.getContext('2d');

      const LED_CLOUD_PATH = 'tip_grade_calculator/jeycub_led_hd_v2';
      let ledCloudBound = false;
      let ledCloudDebounce = 0;

      const loadDrawingFromDataUrl = (dataUrl) => {
        if (!dataUrl) {
          dctx.clearRect(0, 0, DRAW_W, DRAW_H);
          return;
        }
        const img = new Image();
        img.onload = () => {
          dctx.clearRect(0, 0, DRAW_W, DRAW_H);
          dctx.drawImage(img, 0, 0, DRAW_W, DRAW_H);
        };
        img.src = dataUrl;
      };

      const persist = (saveDrawing = false, pushCloud = true) => {
        if (saveDrawing) {
          try { state.drawing = drawLayer.toDataURL('image/png'); } catch (_) {}
        }
        try { localStorage.setItem(STORE_KEY, JSON.stringify(state)); } catch (_) {}
        if (pushCloud && firebaseDb) {
          clearTimeout(ledCloudDebounce);
          ledCloudDebounce = setTimeout(() => {
            try {
              firebaseDb.ref(LED_CLOUD_PATH).set({
                mode: state.mode,
                text: state.text,
                color: state.color,
                speed: state.speed,
                drawing: state.drawing || '',
                updatedAt: Date.now(),
                clientId
              });
            } catch (_) {}
          }, 250);
        }
      };

      window.bindLedFirebaseSync = function() {
        if (!firebaseDb || ledCloudBound) return;
        ledCloudBound = true;
        firebaseDb.ref(LED_CLOUD_PATH).on('value', (snapshot) => {
          const remote = snapshot.val();
          if (remote && typeof remote === 'object') {
            if (remote.clientId === clientId) return;
            if (remote.mode === 'text' || remote.mode === 'draw') state.mode = remote.mode;
            if (typeof remote.text === 'string') state.text = remote.text;
            if (isValidHex(remote.color)) state.color = remote.color;
            if (Number.isInteger(remote.speed) && remote.speed >= 0 && remote.speed < SPEEDS.length) state.speed = remote.speed;
            if (typeof remote.drawing === 'string' && remote.drawing !== state.drawing) {
              state.drawing = remote.drawing || null;
              loadDrawingFromDataUrl(state.drawing);
            }
            syncToolbar();
            persist(false, false);
          } else if (state.drawing || state.text) {
            persist(false, true);
          }
        });
      };
      if (firebaseDb) window.bindLedFirebaseSync();

      if (state.drawing) loadDrawingFromDataUrl(state.drawing);

      let layout = { w: 1, h: 1, dpr: 1 };
      let undoStack = [];
      let scrollPx = 0, lastTs = 0, rafId = 0, paused = false;
      let playing = false;

      function relayout() {
        const rect = wrap.getBoundingClientRect();
        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const w = Math.max(1, rect.width);
        const h = Math.max(1, rect.height);
        layout = { w, h, dpr };
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
        if (!playing && w > 10 && h > 10) {
          const targetW = Math.max(1080, Math.round(DRAW_H * (w / h)));
          if (targetW > DRAW_W + 4) {
            const snap = snapshotDrawLayer();
            const oldW = DRAW_W;
            DRAW_W = targetW;
            drawLayer.width = DRAW_W;
            dctx.clearRect(0, 0, DRAW_W, DRAW_H);
            dctx.drawImage(snap, Math.round((DRAW_W - oldW) / 2), 0);
          }
        }
      }

      function snapshotDrawLayer() {
        const copy = document.createElement('canvas');
        copy.width = DRAW_W;
        copy.height = DRAW_H;
        copy.getContext('2d').drawImage(drawLayer, 0, 0);
        return copy;
      }

      function restoreDrawLayer(snap) {
        dctx.clearRect(0, 0, DRAW_W, DRAW_H);
        if (snap) dctx.drawImage(snap, 0, 0);
      }

      function pushUndo() {
        undoStack.push(snapshotDrawLayer());
        if (undoStack.length > 25) undoStack.shift();
      }

      // Compute aspect-fit rect for mapping the 16:9 HD drawLayer onto the board
      function getDrawFitRect() {
        const { w, h } = layout;
        const scale = Math.min(w / DRAW_W, h / DRAW_H);
        const dw = DRAW_W * scale;
        const dh = DRAW_H * scale;
        return { x: (w - dw) / 2, y: (h - dh) / 2, w: dw, h: dh, scale };
      }

      function draw() {
        const { w, h, dpr } = layout;
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        ctx.fillStyle = '#000000';
        ctx.fillRect(0, 0, w, h);

        if (state.mode === 'text') {
          const raw = (state.text || '').replace(/\r/g, '');
          const lines = raw.split('\n').map(l => l.trimEnd());
          const hasContent = lines.some(l => l.trim().length > 0);
          if (!hasContent) return;
          const isStatic = SPEEDS[state.speed] === 0;
          const lineCount = Math.max(1, lines.length);
          let fontSize = Math.max(20, Math.round((h * 0.68) / (lineCount > 1 ? lineCount * 0.95 : 1)));
          ctx.font = `900 ${fontSize}px Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
          ctx.textBaseline = 'middle';
          ctx.textAlign = 'left';
          let textW = Math.max(...lines.map(l => ctx.measureText(l).width), 1);
          if (isStatic && textW > w * 0.92) {
            fontSize = Math.max(14, Math.floor(fontSize * (w * 0.92) / textW));
            ctx.font = `900 ${fontSize}px Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
            textW = Math.max(...lines.map(l => ctx.measureText(l).width), 1);
          }
          const lineHeight = fontSize * 1.18;
          const totalH = lineCount * lineHeight;
          if (totalH > h * 0.9) {
            fontSize = Math.max(14, Math.floor(fontSize * (h * 0.9) / totalH));
            ctx.font = `900 ${fontSize}px Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
            textW = Math.max(...lines.map(l => ctx.measureText(l).width), 1);
          }
          const finalLineH = fontSize * 1.18;
          const startY = (h / 2) - ((lineCount - 1) * finalLineH) / 2;
          const total = textW + w;
          const baseX = isStatic ? (w - textW) / 2 : w - (scrollPx % total);

          ctx.save();
          lines.forEach((line, idx) => {
            if (!line) return;
            const lw = ctx.measureText(line).width;
            const lx = isStatic ? (w - lw) / 2 : baseX + (textW - lw) / 2;
            const ly = startY + idx * finalLineH;
            ctx.shadowColor = state.color;
            ctx.shadowBlur = Math.max(12, fontSize * 0.14);
            ctx.fillStyle = state.color;
            ctx.fillText(line, lx, ly);
            ctx.shadowBlur = Math.max(4, fontSize * 0.04);
            ctx.fillText(line, lx, ly);
          });
          ctx.restore();
        } else {
          const fit = getDrawFitRect();
          if (playing && SPEEDS[state.speed] > 0) {
            const total = fit.w + w;
            const x = w - (scrollPx % total);
            ctx.drawImage(drawLayer, 0, 0, DRAW_W, DRAW_H, x, fit.y, fit.w, fit.h);
          } else {
            ctx.drawImage(drawLayer, 0, 0, DRAW_W, DRAW_H, fit.x, fit.y, fit.w, fit.h);
          }
        }
      }

      function loop(ts) {
        rafId = requestAnimationFrame(loop);
        const dt = lastTs ? Math.min(0.1, (ts - lastTs) / 1000) : 0;
        lastTs = ts;
        if (!paused && (playing || state.mode === 'text')) {
          scrollPx += SPEEDS[state.speed] * layout.h * dt;
        }
        draw();
      }
      function startLoop() { if (!rafId) { lastTs = 0; rafId = requestAnimationFrame(loop); } }
      function stopLoop() { if (rafId) cancelAnimationFrame(rafId); rafId = 0; }

      // ---- Toolbar UI ----
      const toolbar = document.getElementById('led-toolbar');
      const segBtns = toolbar ? toolbar.querySelectorAll('[data-led-mode]') : [];
      const toolBtns = toolbar ? toolbar.querySelectorAll('[data-led-tool]') : [];
      const textTools = document.getElementById('led-text-tools');
      const drawTools = document.getElementById('led-draw-tools');
      const textInput = document.getElementById('led-text-input');
      const btnColor = document.getElementById('led-btn-color');
      const colorDot = document.getElementById('led-color-dot');
      const btnSpeed = document.getElementById('led-btn-speed');
      const btnPlay = document.getElementById('led-btn-play');
      const btnUndo = document.getElementById('led-btn-undo');
      const btnClear = document.getElementById('led-btn-clear');
      const hint = document.getElementById('led-play-hint');

      function syncToolbar() {
        segBtns.forEach(b => b.classList.toggle('is-active', b.dataset.ledMode === state.mode));
        toolBtns.forEach(b => b.classList.toggle('is-active', b.dataset.ledTool === state.tool));
        textTools.hidden = state.mode !== 'text';
        drawTools.hidden = state.mode !== 'draw';
        if (colorDot) colorDot.style.background = state.color;
        if (state.speed === 0) {
          btnSpeed.innerHTML = '<i class="fa-solid fa-pause"></i>';
          btnSpeed.classList.add('is-active');
          btnSpeed.title = 'Scroll speed: Paused (Static)';
        } else {
          const lbl = SPEED_LABELS[state.speed] || '1×';
          btnSpeed.textContent = lbl;
          btnSpeed.classList.remove('is-active');
          btnSpeed.title = `Scroll speed: ${lbl}`;
        }
        if (textInput.value !== state.text) textInput.value = state.text;
      }

      segBtns.forEach(b => b.addEventListener('click', () => { state.mode = b.dataset.ledMode; scrollPx = 0; syncToolbar(); persist(false); }));
      toolBtns.forEach(b => b.addEventListener('click', () => { state.tool = b.dataset.ledTool; syncToolbar(); persist(false); }));
      textInput.addEventListener('input', () => {
        state.text = textInput.value;
        textInput.style.height = 'auto';
        textInput.style.height = Math.min(84, textInput.scrollHeight) + 'px';
        persist(false);
      });
      textInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          const isTouch = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
          if (e.altKey || e.shiftKey || isTouch) {
            return; // allow newline / paragraph break
          }
          e.preventDefault();
          textInput.blur();
        }
      });
      btnSpeed.addEventListener('click', () => { state.speed = (state.speed + 1) % SPEEDS.length; syncToolbar(); persist(false); });
      btnUndo.addEventListener('click', () => { const prev = undoStack.pop(); if (prev) { restoreDrawLayer(prev); persist(true); } });
      btnClear.addEventListener('click', () => { pushUndo(); dctx.clearRect(0, 0, DRAW_W, DRAW_H); persist(true); });
      btnPlay.addEventListener('click', () => setPlaying(true));

      // ---- Full Color Palette Picker Modal (Paint-style HSV + RGB + Hex + Presets + Custom) ----
      const cpModal = document.getElementById('modal-led-color');
      const cpFieldWrap = document.getElementById('led-cp-field-wrap');
      const cpField = document.getElementById('led-cp-field');
      const cpCursor = document.getElementById('led-cp-cursor');
      const cpPreview = document.getElementById('led-cp-preview');
      const cpValWrap = document.getElementById('led-cp-val-wrap');
      const cpValThumb = document.getElementById('led-cp-val-thumb');
      const cpHex = document.getElementById('led-cp-hex');
      const cpR = document.getElementById('led-cp-r');
      const cpG = document.getElementById('led-cp-g');
      const cpB = document.getElementById('led-cp-b');
      const cpBasic = document.getElementById('led-cp-basic');
      const cpOk = document.getElementById('btn-led-cp-ok');
      const cpCancel = document.getElementById('btn-led-cp-cancel');
      const cpClose = document.getElementById('btn-led-cp-close');

      const hexToRgb = (hex) => {
        const h = hex.replace('#', '');
        return { r: parseInt(h.slice(0, 2), 16) || 0, g: parseInt(h.slice(2, 4), 16) || 0, b: parseInt(h.slice(4, 6), 16) || 0 };
      };
      const rgbToHex = (r, g, b) => '#' + [r, g, b].map(v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
      const rgbToHsv = (r, g, b) => {
        r /= 255; g /= 255; b /= 255;
        const max = Math.max(r, g, b), min = Math.min(r, g, b), d = max - min;
        let h = 0;
        if (d) {
          if (max === r) h = ((g - b) / d + (g < b ? 6 : 0)) / 6;
          else if (max === g) h = ((b - r) / d + 2) / 6;
          else h = ((r - g) / d + 4) / 6;
        }
        return { h: h * 360, s: max ? d / max : 0, v: max };
      };
      const hsvToRgb = (h, s, v) => {
        h = ((h % 360) + 360) % 360;
        const c = v * s, x = c * (1 - Math.abs((h / 60) % 2 - 1)), m = v - c;
        let r = 0, g = 0, b = 0;
        if (h < 60) { r = c; g = x; }
        else if (h < 120) { r = x; g = c; }
        else if (h < 180) { g = c; b = x; }
        else if (h < 240) { g = x; b = c; }
        else if (h < 300) { r = x; b = c; }
        else { r = c; b = x; }
        return { r: Math.round((r + m) * 255), g: Math.round((g + m) * 255), b: Math.round((b + m) * 255) };
      };

      let cpHsv = { h: 24, s: 0.9, v: 0.98 };
      let cpFieldRendered = false;
      function drawCpField() {
        if (!cpField || cpFieldRendered) return;
        cpFieldRendered = true;
        const fctx = cpField.getContext('2d');
        const fw = cpField.width, fh = cpField.height;
        const hueGrad = fctx.createLinearGradient(0, 0, fw, 0);
        hueGrad.addColorStop(0, '#ff0000');
        hueGrad.addColorStop(1 / 6, '#ffff00');
        hueGrad.addColorStop(2 / 6, '#00ff00');
        hueGrad.addColorStop(3 / 6, '#00ffff');
        hueGrad.addColorStop(4 / 6, '#0000ff');
        hueGrad.addColorStop(5 / 6, '#ff00ff');
        hueGrad.addColorStop(1, '#ff0000');
        fctx.fillStyle = hueGrad;
        fctx.fillRect(0, 0, fw, fh);
        const satGrad = fctx.createLinearGradient(0, 0, 0, fh);
        satGrad.addColorStop(0, 'rgba(255,255,255,0)');
        satGrad.addColorStop(1, 'rgba(255,255,255,1)');
        fctx.fillStyle = satGrad;
        fctx.fillRect(0, 0, fw, fh);
      }

      function renderCpSwatches(activeHex) {
        const norm = (activeHex || '').toLowerCase();
        if (cpBasic) {
          cpBasic.innerHTML = BASIC_COLORS.map(c =>
            `<button type="button" class="led-cp-swatch${c.toLowerCase() === norm ? ' is-active' : ''}" data-cp-color="${c}" style="background:${c};" title="${c}"></button>`
          ).join('');
        }
      }

      function syncCpUI(skipInputs = false) {
        const rgb = hsvToRgb(cpHsv.h, cpHsv.s, cpHsv.v);
        const hex = rgbToHex(rgb.r, rgb.g, rgb.b);
        const fullRgb = hsvToRgb(cpHsv.h, cpHsv.s, 1);
        const fullHex = rgbToHex(fullRgb.r, fullRgb.g, fullRgb.b);
        if (cpCursor) {
          cpCursor.style.left = `${(cpHsv.h / 360) * 100}%`;
          cpCursor.style.top = `${(1 - cpHsv.s) * 100}%`;
        }
        if (cpPreview) cpPreview.style.background = hex;
        if (cpValWrap) cpValWrap.style.background = `linear-gradient(to bottom, ${fullHex}, #000000)`;
        if (cpValThumb) cpValThumb.style.top = `${(1 - cpHsv.v) * 100}%`;
        if (!skipInputs) {
          if (cpHex) cpHex.value = hex.toUpperCase();
          if (cpR) cpR.value = rgb.r;
          if (cpG) cpG.value = rgb.g;
          if (cpB) cpB.value = rgb.b;
        }
        renderCpSwatches(hex);
      }

      function setCpFromHex(hex) {
        if (!isValidHex(hex)) return;
        const rgb = hexToRgb(hex);
        cpHsv = rgbToHsv(rgb.r, rgb.g, rgb.b);
        syncCpUI();
      }

      function openColorPicker() {
        if (!cpModal) return;
        drawCpField();
        setCpFromHex(state.color);
        cpModal.classList.add('is-active');
      }
      function closeColorPicker() {
        if (cpModal) cpModal.classList.remove('is-active');
      }

      if (btnColor) btnColor.addEventListener('click', openColorPicker);
      if (cpCancel) cpCancel.addEventListener('click', closeColorPicker);
      if (cpClose) cpClose.addEventListener('click', closeColorPicker);
      if (cpOk) {
        cpOk.addEventListener('click', () => {
          const rgb = hsvToRgb(cpHsv.h, cpHsv.s, cpHsv.v);
          state.color = rgbToHex(rgb.r, rgb.g, rgb.b);
          if (state.tool === 'eraser') state.tool = 'pen';
          syncToolbar();
          persist(false);
          closeColorPicker();
        });
      }

      const pickFieldAt = (e) => {
        const rect = cpFieldWrap.getBoundingClientRect();
        const x = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
        const y = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
        cpHsv.h = x * 360;
        cpHsv.s = 1 - y;
        if (cpHsv.v < 0.05) cpHsv.v = 1;
        syncCpUI();
      };
      if (cpFieldWrap) {
        let draggingField = false;
        cpFieldWrap.addEventListener('pointerdown', (e) => { draggingField = true; try { cpFieldWrap.setPointerCapture(e.pointerId); } catch (_) {} pickFieldAt(e); });
        cpFieldWrap.addEventListener('pointermove', (e) => { if (draggingField) pickFieldAt(e); });
        cpFieldWrap.addEventListener('pointerup', () => { draggingField = false; });
        cpFieldWrap.addEventListener('pointercancel', () => { draggingField = false; });
      }

      const pickValAt = (e) => {
        const rect = cpValWrap.getBoundingClientRect();
        const y = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
        cpHsv.v = 1 - y;
        syncCpUI();
      };
      if (cpValWrap) {
        let draggingVal = false;
        cpValWrap.addEventListener('pointerdown', (e) => { draggingVal = true; try { cpValWrap.setPointerCapture(e.pointerId); } catch (_) {} pickValAt(e); });
        cpValWrap.addEventListener('pointermove', (e) => { if (draggingVal) pickValAt(e); });
        cpValWrap.addEventListener('pointerup', () => { draggingVal = false; });
        cpValWrap.addEventListener('pointercancel', () => { draggingVal = false; });
      }

      if (cpHex) {
        cpHex.addEventListener('input', () => {
          let v = cpHex.value.trim();
          if (v && !v.startsWith('#')) v = '#' + v;
          if (isValidHex(v)) {
            const rgb = hexToRgb(v);
            cpHsv = rgbToHsv(rgb.r, rgb.g, rgb.b);
            syncCpUI(true);
            if (cpR) cpR.value = rgb.r;
            if (cpG) cpG.value = rgb.g;
            if (cpB) cpB.value = rgb.b;
          }
        });
      }
      const onRgbInput = () => {
        const r = Math.max(0, Math.min(255, parseInt(cpR.value, 10) || 0));
        const g = Math.max(0, Math.min(255, parseInt(cpG.value, 10) || 0));
        const b = Math.max(0, Math.min(255, parseInt(cpB.value, 10) || 0));
        cpHsv = rgbToHsv(r, g, b);
        syncCpUI(true);
        if (cpHex) cpHex.value = rgbToHex(r, g, b).toUpperCase();
      };
      [cpR, cpG, cpB].forEach(el => el && el.addEventListener('input', onRgbInput));

      if (cpBasic) {
        cpBasic.addEventListener('click', (e) => {
          const sw = e.target.closest('[data-cp-color]');
          if (sw) setCpFromHex(sw.dataset.cpColor);
        });
      }

      // ---- HD Smooth Freehand Drawing + iPhone-style Hold-to-Snap Shapes ----
      const activePointers = new Set();
      let stroke = null; // { id, lastX, lastY, snapshot, points, snapped, holdTimer }

      function pointOnDrawLayer(e) {
        const rect = canvas.getBoundingClientRect();
        const fit = getDrawFitRect();
        const x = (e.clientX - rect.left - fit.x) / fit.scale;
        const y = (e.clientY - rect.top - fit.y) / fit.scale;
        return { x, y };
      }

      function applyPenStyle() {
        dctx.lineCap = 'round';
        dctx.lineJoin = 'round';
        dctx.globalCompositeOperation = 'source-over';
        dctx.strokeStyle = state.color;
        dctx.shadowColor = state.color;
        dctx.shadowBlur = 18;
        dctx.lineWidth = 22;
      }

      function paintSegment(x0, y0, x1, y1) {
        dctx.save();
        if (state.tool === 'eraser') {
          dctx.lineCap = 'round';
          dctx.lineJoin = 'round';
          dctx.globalCompositeOperation = 'destination-out';
          dctx.strokeStyle = 'rgba(0,0,0,1)';
          dctx.lineWidth = 44;
        } else {
          applyPenStyle();
        }
        dctx.beginPath();
        dctx.moveTo(x0, y0);
        dctx.lineTo(x1, y1);
        dctx.stroke();
        dctx.restore();
      }

      function ptDist(a, b) { return Math.hypot(a.x - b.x, a.y - b.y); }
      function ptSegDist(p, a, b) {
        const dx = b.x - a.x, dy = b.y - a.y, l2 = dx * dx + dy * dy;
        if (l2 < 1e-6) return ptDist(p, a);
        const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2));
        return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
      }
      function rdpSimplify(pts, eps) {
        if (pts.length <= 2) return pts.slice();
        let maxD = 0, idx = 0;
        const first = pts[0], last = pts[pts.length - 1];
        for (let i = 1; i < pts.length - 1; i++) {
          const d = ptSegDist(pts[i], first, last);
          if (d > maxD) { maxD = d; idx = i; }
        }
        if (maxD > eps) {
          const left = rdpSimplify(pts.slice(0, idx + 1), eps);
          const right = rdpSimplify(pts.slice(idx), eps);
          return left.slice(0, -1).concat(right);
        }
        return [first, last];
      }
      function snapAnglePt(a, b) {
        const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy);
        if (len < 1) return b;
        const deg = Math.atan2(dy, dx) * 180 / Math.PI;
        const snappedDeg = Math.round(deg / 90) * 90;
        if (Math.abs(deg - snappedDeg) <= 5.5) {
          const rad = snappedDeg * Math.PI / 180;
          return { x: a.x + Math.cos(rad) * len, y: a.y + Math.sin(rad) * len };
        }
        return b;
      }

      function recognizeShape(pts) {
        if (!pts || pts.length < 6) return null;
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity, pathLen = 0;
        for (let i = 0; i < pts.length; i++) {
          const p = pts[i];
          if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x;
          if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y;
          if (i > 0) pathLen += ptDist(pts[i - 1], p);
        }
        const bw = maxX - minX, bh = maxY - minY, diag = Math.hypot(bw, bh);
        if (diag < 65 || pathLen < 70) return null;

        const p0 = pts[0], pEnd = pts[pts.length - 1];
        const directDist = ptDist(p0, pEnd);
        const isClosed = directDist < Math.max(90, diag * 0.30) && pathLen > diag * 1.9;

        // 1. Open shapes: Line, Arrow, Smooth Arc
        if (!isClosed) {
          // 1a. Straight Line
          if (directDist > 60 && pathLen / directDist < 1.15) {
            let maxPerp = 0;
            for (let i = 1; i < pts.length - 1; i++) maxPerp = Math.max(maxPerp, ptSegDist(pts[i], p0, pEnd));
            if (maxPerp < directDist * 0.085) {
              return { type: 'line', label: 'Line', a: p0, b: snapAnglePt(p0, pEnd) };
            }
          }

          // 1b. Arrow (shaft + V-head or closed-triangle head)
          let tipIdx = 0, shaftLen = 0;
          for (let i = 1; i < pts.length; i++) {
            const d = ptDist(p0, pts[i]);
            if (d > shaftLen) { shaftLen = d; tipIdx = i; }
          }
          const tip = pts[tipIdx];
          if (shaftLen > 85 && directDist > shaftLen * 0.45) {
            // Find end of shaft (first index entering head zone near tip)
            let shaftEnd = tipIdx;
            for (let i = 1; i <= tipIdx; i++) {
              if (ptDist(pts[i], tip) < shaftLen * 0.34) { shaftEnd = i; break; }
            }
            let maxShaftDev = 0;
            for (let i = 1; i <= shaftEnd; i++) {
              maxShaftDev = Math.max(maxShaftDev, ptSegDist(pts[i], p0, tip));
            }
            let headLen = 0, maxHeadRadius = 0, maxHeadSpread = 0;
            const ux = (tip.x - p0.x) / shaftLen, uy = (tip.y - p0.y) / shaftLen;
            for (let i = shaftEnd; i < pts.length; i++) {
              if (i > shaftEnd) headLen += ptDist(pts[i - 1], pts[i]);
              maxHeadRadius = Math.max(maxHeadRadius, ptDist(pts[i], tip));
              const perp = Math.abs((pts[i].x - p0.x) * (-uy) + (pts[i].y - p0.y) * ux);
              maxHeadSpread = Math.max(maxHeadSpread, perp);
            }
            if (
              maxShaftDev < shaftLen * 0.16 &&
              headLen >= shaftLen * 0.20 &&
              headLen <= shaftLen * 2.4 &&
              maxHeadRadius <= shaftLen * 0.50 &&
              maxHeadSpread >= shaftLen * 0.075
            ) {
              return { type: 'arrow', label: 'Arrow', a: p0, b: snapAnglePt(p0, tip) };
            }
          }

          // 1c. Smooth Curve / Arc
          if (directDist > 85 && pathLen / directDist < 1.50) {
            const ux = (pEnd.x - p0.x) / directDist, uy = (pEnd.y - p0.y) / directDist;
            let maxSigned = 0, peakPt = pts[Math.floor(pts.length / 2)], posCount = 0, negCount = 0;
            for (let i = 1; i < pts.length - 1; i++) {
              const s = (pts[i].x - p0.x) * (-uy) + (pts[i].y - p0.y) * ux;
              if (Math.abs(s) > Math.abs(maxSigned)) { maxSigned = s; peakPt = pts[i]; }
              if (s > directDist * 0.03) posCount++;
              else if (s < -directDist * 0.03) negCount++;
            }
            const oneSided = (posCount === 0 || negCount === 0 || Math.min(posCount, negCount) / Math.max(posCount, negCount) < 0.15);
            if (oneSided && Math.abs(maxSigned) >= directDist * 0.085 && Math.abs(maxSigned) <= directDist * 0.55) {
              const cp = { x: 2 * peakPt.x - 0.5 * (p0.x + pEnd.x), y: 2 * peakPt.y - 0.5 * (p0.y + pEnd.y) };
              return { type: 'arc', label: 'Curve', a: p0, cp, b: pEnd };
            }
          }
          return null;
        }

        // 2. Closed shapes: Circle/Ellipse, Star, Triangle, Rectangle/Square
        const cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
        const rx = Math.max(10, bw / 2), ry = Math.max(10, bh / 2);

        // 2a. Circle / Ellipse check
        let sqErr = 0;
        for (let i = 0; i < pts.length; i++) {
          const nx = (pts[i].x - cx) / rx, ny = (pts[i].y - cy) / ry;
          const e = Math.hypot(nx, ny) - 1;
          sqErr += e * e;
        }
        const rmsEllipse = Math.sqrt(sqErr / pts.length);
        if (rmsEllipse < 0.165) {
          const isCircle = Math.abs(rx - ry) / Math.max(rx, ry) < 0.18;
          const r = (rx + ry) / 2;
          return isCircle
            ? { type: 'ellipse', label: 'Circle', cx, cy, rx: r, ry: r }
            : { type: 'ellipse', label: 'Ellipse', cx, cy, rx, ry };
        }

        // Simplify closed polygon via RDP
        const closedPts = pts.concat([p0]);
        let verts = rdpSimplify(closedPts, diag * 0.075);
        if (verts.length > 1 && ptDist(verts[0], verts[verts.length - 1]) < diag * 0.14) verts.pop();

        // 2b. 5-Point Star
        if (verts.length >= 8 && verts.length <= 12) {
          const rOuter = (rx + ry) / 2;
          return { type: 'star', label: 'Star', cx, cy, rOuter, rInner: rOuter * 0.42 };
        }

        // 2c. Triangle
        if (verts.length === 3) {
          return { type: 'poly', label: 'Triangle', verts };
        }

        // 2d. Rectangle / Square
        if (verts.length === 4 || verts.length === 5) {
          let edgeErr = 0;
          for (let i = 0; i < pts.length; i++) {
            const p = pts[i];
            const dBox = Math.min(Math.abs(p.x - minX), Math.abs(p.x - maxX), Math.abs(p.y - minY), Math.abs(p.y - maxY));
            edgeErr += dBox;
          }
          if (edgeErr / pts.length < diag * 0.065) {
            const isSq = Math.abs(bw - bh) / Math.max(bw, bh) < 0.16;
            const side = (bw + bh) / 2;
            const x = isSq ? cx - side / 2 : minX;
            const y = isSq ? cy - side / 2 : minY;
            return { type: 'rect', label: isSq ? 'Square' : 'Rectangle', x, y, w: isSq ? side : bw, h: isSq ? side : bh };
          }
          if (verts.length === 4) {
            return { type: 'poly', label: 'Quad', verts };
          }
        }
        return null;
      }

      function drawSnappedShape(shape) {
        dctx.save();
        applyPenStyle();
        dctx.beginPath();
        if (shape.type === 'line') {
          dctx.moveTo(shape.a.x, shape.a.y);
          dctx.lineTo(shape.b.x, shape.b.y);
          dctx.stroke();
        } else if (shape.type === 'arrow') {
          const { a, b } = shape;
          const angle = Math.atan2(b.y - a.y, b.x - a.x);
          const len = ptDist(a, b);
          const headLen = Math.max(46, Math.min(135, len * 0.22));
          const spread = Math.PI / 6; // 30 deg
          dctx.moveTo(a.x, a.y);
          dctx.lineTo(b.x, b.y);
          dctx.moveTo(b.x - headLen * Math.cos(angle - spread), b.y - headLen * Math.sin(angle - spread));
          dctx.lineTo(b.x, b.y);
          dctx.lineTo(b.x - headLen * Math.cos(angle + spread), b.y - headLen * Math.sin(angle + spread));
          dctx.stroke();
        } else if (shape.type === 'arc') {
          dctx.moveTo(shape.a.x, shape.a.y);
          dctx.quadraticCurveTo(shape.cp.x, shape.cp.y, shape.b.x, shape.b.y);
          dctx.stroke();
        } else if (shape.type === 'ellipse') {
          dctx.ellipse(shape.cx, shape.cy, shape.rx, shape.ry, 0, 0, Math.PI * 2);
          dctx.stroke();
        } else if (shape.type === 'rect') {
          dctx.rect(shape.x, shape.y, shape.w, shape.h);
          dctx.stroke();
        } else if (shape.type === 'poly') {
          shape.verts.forEach((v, i) => i === 0 ? dctx.moveTo(v.x, v.y) : dctx.lineTo(v.x, v.y));
          dctx.closePath();
          dctx.stroke();
        } else if (shape.type === 'star') {
          for (let i = 0; i < 10; i++) {
            const rad = i % 2 === 0 ? shape.rOuter : shape.rInner;
            const a = -Math.PI / 2 + (i * Math.PI) / 5;
            const px = shape.cx + Math.cos(a) * rad, py = shape.cy + Math.sin(a) * rad;
            if (i === 0) dctx.moveTo(px, py); else dctx.lineTo(px, py);
          }
          dctx.closePath();
          dctx.stroke();
        }
        dctx.restore();
      }

      function flashShapeHint(text) {
        if (!hint) return;
        clearTimeout(hintTimer);
        hint.textContent = text;
        hint.classList.add('is-visible');
        hintTimer = setTimeout(() => {
          hint.classList.remove('is-visible');
          hint.textContent = 'Tap to pause · Double-tap or pinch in to exit';
        }, 1200);
      }

      function scheduleShapeSnap(s) {
        clearTimeout(s.holdTimer);
        if (state.tool !== 'pen' || s.snapped) return;
        s.holdTimer = setTimeout(() => {
          if (!stroke || stroke !== s || s.snapped || activePointers.size > 1) return;
          const shape = recognizeShape(s.points);
          if (!shape) return;
          restoreDrawLayer(s.snapshot);
          drawSnappedShape(shape);
          s.snapped = true;
          try { if (navigator.vibrate) navigator.vibrate(12); } catch (_) {}
          flashShapeHint(`Snapped: ${shape.label}`);
        }, 420);
      }

      canvas.addEventListener('pointerdown', (e) => {
        activePointers.add(e.pointerId);
        if (playing) return;
        if (activePointers.size > 1) { // second finger => cancel stroke (it's a pinch)
          if (stroke) { clearTimeout(stroke.holdTimer); restoreDrawLayer(stroke.snapshot); undoStack.pop(); stroke = null; }
          return;
        }
        if (state.mode !== 'draw') return;
        e.preventDefault();
        try { canvas.setPointerCapture(e.pointerId); } catch (_) {}
        const snapshot = snapshotDrawLayer();
        pushUndo();
        const { x, y } = pointOnDrawLayer(e);
        stroke = { id: e.pointerId, lastX: x, lastY: y, snapshot, points: [{ x, y }], snapped: false, holdTimer: 0 };
        paintSegment(x, y, x + 0.01, y + 0.01);
      });
      canvas.addEventListener('pointermove', (e) => {
        if (!stroke || e.pointerId !== stroke.id || activePointers.size > 1 || stroke.snapped) return;
        const { x, y } = pointOnDrawLayer(e);
        const moved = Math.hypot(x - stroke.lastX, y - stroke.lastY);
        if (moved < 2) return;
        paintSegment(stroke.lastX, stroke.lastY, x, y);
        stroke.lastX = x;
        stroke.lastY = y;
        stroke.points.push({ x, y });
        if (moved > 8) scheduleShapeSnap(stroke);
      });
      const endPointer = (e) => {
        activePointers.delete(e.pointerId);
        if (stroke && e.pointerId === stroke.id) {
          clearTimeout(stroke.holdTimer);
          stroke = null;
          persist(true);
        }
      };
      canvas.addEventListener('pointerup', endPointer);
      canvas.addEventListener('pointercancel', endPointer);
      canvas.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse') endPointer(e); });

      // ---- Pinch: out => Play, in => exit Play ----
      let pinchStart = 0, pinchDone = false;
      const dist = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
      app.addEventListener('touchstart', (e) => { if (e.touches.length === 2) { pinchStart = dist(e.touches); pinchDone = false; } }, { passive: true });
      app.addEventListener('touchmove', (e) => {
        if (e.touches.length !== 2 || !pinchStart) return;
        if (e.cancelable) e.preventDefault();
        if (pinchDone) return;
        const d = dist(e.touches) - pinchStart;
        if (d > 40 && !playing) { setPlaying(true); pinchDone = true; }
        else if (d < -40 && playing) { setPlaying(false); pinchDone = true; }
      }, { passive: false });
      const resetPinch = (e) => { if (e.touches.length < 2) { pinchStart = 0; pinchDone = false; } };
      app.addEventListener('touchend', resetPinch, { passive: true });
      app.addEventListener('touchcancel', resetPinch, { passive: true });

      // ---- Play mode: tap = pause/resume, double-tap/double-click = exit ----
      let tapTimer = 0, lastTapAt = 0;
      wrap.addEventListener('click', () => {
        if (!playing) return;
        const now = Date.now();
        if (now - lastTapAt < 300) { clearTimeout(tapTimer); lastTapAt = 0; setPlaying(false); return; }
        lastTapAt = now;
        tapTimer = setTimeout(() => { paused = !paused; }, 300);
      });

      let hintTimer = 0;
      function setPlaying(on) {
        playing = Boolean(on);
        paused = false;
        scrollPx = 0;
        document.body.classList.toggle('is-led-playing', playing);
        if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
        clearTimeout(hintTimer);
        hint.classList.toggle('is-visible', playing);
        if (playing) hintTimer = setTimeout(() => hint.classList.remove('is-visible'), 2200);
        try {
          const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
          if (playing && !fsEl) {
            const req = document.documentElement.requestFullscreen || document.documentElement.webkitRequestFullscreen;
            if (req) { const p = req.call(document.documentElement); if (p && p.catch) p.catch(() => {}); }
          } else if (!playing && fsEl) {
            const exit = document.exitFullscreen || document.webkitExitFullscreen;
            if (exit) { const p = exit.call(document); if (p && p.catch) p.catch(() => {}); }
          }
        } catch (_) {}
        requestAnimationFrame(relayout);
      }

      const onFsChange = () => {
        const fsEl = document.fullscreenElement || document.webkitFullscreenElement;
        if (!fsEl && playing) setPlaying(false);
        requestAnimationFrame(relayout);
      };
      document.addEventListener('fullscreenchange', onFsChange);
      document.addEventListener('webkitfullscreenchange', onFsChange);

      window.addEventListener('keydown', (e) => {
        if (!document.body.classList.contains('is-led-mode')) return;
        if (e.key === 'Escape' && playing) { e.preventDefault(); setPlaying(false); }
      });

      // ---- Mode switching (Finance <-> LED) ----
      const btnLed = document.getElementById('btn-header-led');
      const btnFinance = document.getElementById('btn-header-finance');
      const triggerEmoji = document.querySelector('#brand-nav-trigger .brand-emoji');
      const ro = ('ResizeObserver' in window) ? new ResizeObserver(() => relayout()) : null;

      function setLedMode(on) {
        on = Boolean(on);
        if (on && typeof window.setUsageMode === 'function') window.setUsageMode(false);
        if (on && typeof window.setFuelMode === 'function' && document.body.classList.contains('is-fuel-mode')) window.setFuelMode(false);
        if (!on && playing) setPlaying(false);
        document.body.classList.remove('is-mobile-zen');
        document.body.classList.toggle('is-led-mode', on);
        if (btnLed) btnLed.hidden = on;
        if (btnFinance) btnFinance.hidden = !on;
        if (triggerEmoji) triggerEmoji.textContent = on ? '🔆' : '💵';
        try { history.replaceState(null, '', on ? '#led' : location.pathname + location.search); } catch (_) {}
        if (typeof window.closeBrandNavPopup === 'function') window.closeBrandNavPopup();
        if (on) {
          requestAnimationFrame(() => { relayout(); startLoop(); });
          if (ro) ro.observe(wrap);
        } else {
          stopLoop();
          if (ro) ro.disconnect();
        }
      }
      window.setLedMode = setLedMode;
      window.isLedPlaying = () => playing;
      if (btnLed) btnLed.addEventListener('click', (e) => { e.stopPropagation(); setLedMode(true); });
      if (btnFinance) btnFinance.addEventListener('click', (e) => { e.stopPropagation(); setLedMode(false); });
      window.addEventListener('resize', () => { if (document.body.classList.contains('is-led-mode')) relayout(); });

      syncToolbar();
      if (location.hash === '#led') setLedMode(true);
    }

    // ==========================================================================
    // USAGE RESET COUNTDOWN — ⏱️ view
    // ==========================================================================
    function initUsageTracker() {
      const grid = document.getElementById('usage-grid');
      const btnUsage = document.getElementById('btn-header-usage');
      const btnFinance = document.getElementById('btn-header-finance');
      const btnLed = document.getElementById('btn-header-led');
      const triggerEmoji = document.querySelector('#brand-nav-trigger .brand-emoji');
      if (!grid) return;

      const USAGE_KEY = 'jeycub_usage_resets_v1';
      const ACCOUNTS = [
        { email: 'jacobiain123@gmail.com', label: '#1', badge: 'Pro' },
        { email: 'jacobiain456@gmail.com', label: '#2', badge: '' },
        { email: 'jacobiain789@gmail.com', label: '#3', badge: '' },
        { email: 'jacobiainfour@gmail.com', label: '#4', badge: '' },
        { email: 'jacobiainfive@gmail.com', label: '#5', badge: '' },
        { email: 'jacobiainsix@gmail.com', label: '#6', badge: '' },
        { email: 'jacobiainseven@gmail.com', label: '#7', badge: '' },
        { email: 'jacobiaineight@gmail.com', label: '#8', badge: '' },
        { email: 'jacobiainnine@gmail.com', label: '#9', badge: '' },
        { email: 'jacobiainten@gmail.com', label: '#10', badge: '' },
        { email: 'jacobiaineleven@gmail.com', label: '#11', badge: '' },
        { email: 'jacobiaintwelve@gmail.com', label: '#12', badge: '' }
      ];

      let resets = {};
      try { resets = JSON.parse(localStorage.getItem(USAGE_KEY) || '{}') || {}; } catch (_) { resets = {}; }
      const USAGE_CLOUD_PATH = 'tip_grade_calculator/jeycub_usage_resets_v1';
      let usageCloudBound = false;
      const saveResets = (pushCloud = true) => {
        try { localStorage.setItem(USAGE_KEY, JSON.stringify(resets)); } catch (_) {}
        if (pushCloud && firebaseDb) {
          try {
            firebaseDb.ref(USAGE_CLOUD_PATH).set({
              data: JSON.stringify(resets),
              updatedAt: Date.now(),
              clientId
            });
          } catch (_) {}
        }
      };

      window.bindUsageFirebaseSync = function() {
        if (!firebaseDb || usageCloudBound) return;
        usageCloudBound = true;
        firebaseDb.ref(USAGE_CLOUD_PATH).on('value', (snapshot) => {
          const remote = snapshot.val();
          if (remote && typeof remote.data === 'string') {
            if (remote.clientId === clientId) return;
            try {
              const parsed = JSON.parse(remote.data);
              if (parsed && typeof parsed === 'object') {
                resets = parsed;
                saveResets(false);
                renderUsage();
              }
            } catch (_) {}
          } else if (Object.keys(resets).length > 0) {
            saveResets(true);
          }
        });
      };
      if (firebaseDb) window.bindUsageFirebaseSync();

      const fmtLeft = (targetMs) => {
        if (!targetMs || targetMs <= Date.now()) return 'Ready';
        let s = Math.floor((targetMs - Date.now()) / 1000);
        const d = Math.floor(s / 86400); s %= 86400;
        const h = Math.floor(s / 3600); s %= 3600;
        const m = Math.floor(s / 60); s %= 60;
        if (d > 0) return `${d}d ${h}h ${m}m`;
        if (h > 0) return `${h}h ${m}m ${s}s`;
        return `${m}m ${s}s`;
      };

      const fmtElapsed = (startMs) => {
        if (!startMs || startMs <= 0) return '0m 0s';
        let s = Math.max(0, Math.floor((Date.now() - startMs) / 1000));
        const d = Math.floor(s / 86400); s %= 86400;
        const h = Math.floor(s / 3600); s %= 3600;
        const m = Math.floor(s / 60); s %= 60;
        if (d > 0) return `${d}d ${h}h ${m}m`;
        if (h > 0) return `${h}h ${m}m ${s}s`;
        return `${m}m ${s}s`;
      };

      const renderUsage = () => {
        grid.innerHTML = ACCOUNTS.map(acc => {
          const rec = resets[acc.email] || {};
          const isEmpty = Boolean(rec._empty);
          const isPro = acc.badge === 'Pro';
          const swStart = Number(rec.api_sw_start) || 0;
          const swRunning = swStart > 0;
          const slots = isPro
            ? [
                { group: 'Gemini Models', showApiSw: true, items: [{ key: 'g_5h', label: '5h limit' }, { key: 'g_wk', label: 'Weekly' }] },
                { group: 'Claude & GPT', showApiSw: false, items: [{ key: 'c_5h', label: '5h limit' }, { key: 'c_wk', label: 'Weekly' }] }
              ]
            : [
                { group: 'Gemini Models', showApiSw: true, items: [{ key: 'g_wk', label: 'Weekly' }] }
              ];
          return slots.map(g => `
            <div class="usage-card${isPro ? ' is-pro' : ''}">
              <div class="usage-card-head">
                <div style="min-width: 0;">
                  <div class="usage-email">${escapeHtml(acc.email)}</div>
                  <div class="usage-sub">${escapeHtml(acc.label)}</div>
                </div>
                ${acc.badge ? `<span class="usage-badge">${acc.badge}</span>` : ''}
              </div>
              <div class="usage-group">
                <div class="usage-group-title">${g.group}</div>
                ${g.items.map(it => {
                  const ts = rec[it.key] || 0;
                  const txt = fmtLeft(ts);
                  const ready = txt === 'Ready';
                  const gWkActiveEmpty = Boolean(rec['g_wk_empty']) && (rec['g_wk'] || 0) > Date.now();
                  const cWkActiveEmpty = Boolean(rec['c_wk_empty']) && (rec['c_wk'] || 0) > Date.now();
                  const wkEmpty = (it.key === 'g_5h' && gWkActiveEmpty) || (it.key === 'c_5h' && cWkActiveEmpty);
                  const slotEmpty = Boolean(rec[it.key + '_empty']) || wkEmpty;
                  const stateClass = (wkEmpty || (!ready && slotEmpty)) ? 'is-empty' : (ready ? 'is-ready' : '');
                  return `
                    <div class="usage-row">
                      <span>${it.label}</span>
                      <span class="usage-countdown mono ${stateClass}" data-usage-ts="${ts}" data-u-email="${acc.email}" data-u-key="${it.key}" title="Click to toggle yellow (not empty) / red (totally empty)">${txt}</span>
                      <div class="usage-btns">
                        <input type="text" class="usage-inline-input mono" data-u-email="${acc.email}" data-u-key="${it.key}" placeholder="e.g. 6d 1h" aria-label="Set reset time" autocomplete="off" />
                      </div>
                    </div>
                  `;
                }).join('')}
                ${g.showApiSw ? `
                  <div class="usage-row usage-stopwatch-row">
                    <span>API Key</span>
                    <span class="usage-stopwatch mono ${swRunning ? 'is-running' : ''}" data-usage-sw-start="${swStart}" title="${swRunning ? 'Time elapsed since Gemini API key limit hit' : 'Stopwatch idle — press Start when API key limit hits'}">${swRunning ? `<span class="usage-sw-dot" aria-hidden="true"></span><span class="usage-sw-text">${fmtElapsed(swStart)}</span>` : '<span class="usage-sw-text">Idle</span>'}</span>
                    <div class="usage-btns">
                      ${swRunning
                        ? `<button type="button" class="usage-mini-btn usage-sw-btn" data-sw-action="reset" data-u-email="${acc.email}" title="Restart stopwatch from 0" aria-label="Restart API stopwatch"><i class="fa-solid fa-rotate-right"></i></button><button type="button" class="usage-mini-btn usage-sw-btn is-stop" data-sw-action="stop" data-u-email="${acc.email}" title="Stop &amp; clear stopwatch" aria-label="Stop API stopwatch">Stop</button>`
                        : `<button type="button" class="usage-mini-btn usage-sw-btn is-start" data-sw-action="start" data-u-email="${acc.email}" title="Start stopwatch when Gemini API key hits limit" aria-label="Start API stopwatch">Start</button>`
                      }
                    </div>
                  </div>
                ` : ''}
              </div>
            </div>
          `).join('');
        }).join('');
      };

      grid.addEventListener('click', (e) => {
        const swBtn = e.target.closest('.usage-sw-btn[data-sw-action][data-u-email]');
        if (swBtn) {
          const email = swBtn.dataset.uEmail;
          const action = swBtn.dataset.swAction;
          if (!resets[email]) resets[email] = {};
          if (action === 'start' || action === 'reset') {
            resets[email].api_sw_start = Date.now();
          } else if (action === 'stop') {
            delete resets[email].api_sw_start;
          }
          saveResets();
          renderUsage();
          return;
        }
        const cd = e.target.closest('.usage-countdown[data-u-email][data-u-key]');
        if (!cd) return;
        const email = cd.dataset.uEmail;
        const key = cd.dataset.uKey;
        if (!resets[email]) resets[email] = {};
        const emptyKey = `${key}_empty`;
        const nextVal = !resets[email][emptyKey];
        resets[email][emptyKey] = nextVal;
        if (nextVal && key === 'g_wk') resets[email]['g_5h_empty'] = true;
        if (nextVal && key === 'c_wk') resets[email]['c_5h_empty'] = true;
        saveResets();
        renderUsage();
      });

      const customModal = document.getElementById('modal-usage-custom');
      const customInput = document.getElementById('usage-custom-input');
      const customSub = document.getElementById('usage-custom-sub');
      let pendingCustom = null;

      const openCustomModal = (email, key) => {
        if (!customModal) return;
        pendingCustom = { email, key };
        const keyNames = { g_5h: 'Gemini · 5h limit', g_wk: 'Gemini · Weekly', c_5h: 'Claude & GPT · 5h limit', c_wk: 'Claude & GPT · Weekly' };
        if (customSub) customSub.textContent = `${email} (${keyNames[key] || key})`;
        if (customInput) customInput.value = '1h 30m';
        customModal.classList.add('is-active');
        setTimeout(() => { customInput?.focus(); customInput?.select(); }, 40);
      };
      const closeCustomModal = () => {
        pendingCustom = null;
        customModal?.classList.remove('is-active');
      };
      const applyCustomDuration = (raw) => {
        if (!pendingCustom) return;
        const dMatch = raw.match(/(\d+)\s*d/i);
        const hMatch = raw.match(/(\d+)\s*h/i);
        const mMatch = raw.match(/(\d+)\s*m/i);
        const ms = ((dMatch ? parseInt(dMatch[1], 10) * 86400 : 0) + (hMatch ? parseInt(hMatch[1], 10) * 3600 : 0) + (mMatch ? parseInt(mMatch[1], 10) * 60 : 0)) * 1000;
        if (ms > 0) {
          if (!resets[pendingCustom.email]) resets[pendingCustom.email] = {};
          resets[pendingCustom.email][pendingCustom.key] = Date.now() + ms;
          resets[pendingCustom.email][pendingCustom.key + '_empty'] = false;
          saveResets();
          renderUsage();
          closeCustomModal();
        } else {
          showToast('Enter a valid duration like "6d 1h" or "1h 34m".', 'error');
          customInput?.focus();
        }
      };

      document.getElementById('btn-close-usage-custom')?.addEventListener('click', closeCustomModal);
      document.getElementById('btn-cancel-usage-custom')?.addEventListener('click', closeCustomModal);
      document.getElementById('btn-save-usage-custom')?.addEventListener('click', () => applyCustomDuration(customInput?.value || ''));
      document.getElementById('usage-custom-presets')?.addEventListener('click', (e) => {
        const p = e.target.closest('[data-u-preset]');
        if (p && customInput) { customInput.value = p.dataset.uPreset; customInput.focus(); }
      });
      customInput?.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') { e.preventDefault(); applyCustomDuration(customInput.value); }
        else if (e.key === 'Escape') { closeCustomModal(); }
      });

      const applyInlineUsageInput = (inp) => {
        const raw = (inp.value || '').trim();
        if (!raw) return; // blank -> keep current time as is
        const email = inp.dataset.uEmail;
        const key = inp.dataset.uKey;
        if (!resets[email]) resets[email] = {};
        if (raw.toLowerCase() === 'x') {
          delete resets[email][key];
          delete resets[email][key + '_empty'];
          saveResets();
          renderUsage();
          return;
        }
        const dMatch = raw.match(/(\d+)\s*d/i);
        const hMatch = raw.match(/(\d+)\s*h/i);
        const mMatch = raw.match(/(\d+)\s*m/i);
        const ms = ((dMatch ? parseInt(dMatch[1], 10) * 86400 : 0) + (hMatch ? parseInt(hMatch[1], 10) * 3600 : 0) + (mMatch ? parseInt(mMatch[1], 10) * 60 : 0)) * 1000;
        if (ms > 0) {
          resets[email][key] = Date.now() + ms;
          resets[email][key + '_empty'] = false;
          saveResets();
          renderUsage();
        } else {
          showToast('Use e.g. "6d 1h", "1h 34m", or "x" to clear.', 'error');
          inp.value = '';
        }
      };

      grid.addEventListener('keydown', (e) => {
        const inp = e.target.closest('.usage-inline-input');
        if (!inp) return;
        if (e.key === 'Enter') {
          e.preventDefault();
          applyInlineUsageInput(inp);
        } else if (e.key === 'Escape') {
          inp.value = '';
          inp.blur();
        }
      });

      grid.addEventListener('focusout', (e) => {
        const inp = e.target.closest('.usage-inline-input');
        if (inp) applyInlineUsageInput(inp);
      });

      let usageTimer = 0;
      function setUsageMode(on) {
        on = Boolean(on);
        if (on && typeof window.setLedMode === 'function' && document.body.classList.contains('is-led-mode')) {
          window.setLedMode(false);
        }
        if (on && typeof window.setFuelMode === 'function' && document.body.classList.contains('is-fuel-mode')) {
          window.setFuelMode(false);
        }
        document.body.classList.toggle('is-usage-mode', on);
        if (btnUsage) btnUsage.hidden = on;
        if (btnFinance) btnFinance.hidden = !on && !document.body.classList.contains('is-led-mode');
        if (btnLed) btnLed.hidden = document.body.classList.contains('is-led-mode');
        if (triggerEmoji && !document.body.classList.contains('is-led-mode')) {
          triggerEmoji.textContent = on ? '⏱️' : '💵';
        }
        try { history.replaceState(null, '', on ? '#usage' : (document.body.classList.contains('is-led-mode') ? '#led' : location.pathname + location.search)); } catch (_) {}
        if (typeof window.closeBrandNavPopup === 'function') window.closeBrandNavPopup();
        clearInterval(usageTimer);
        if (on) {
          renderUsage();
          usageTimer = setInterval(() => {
            grid.querySelectorAll('[data-usage-ts]').forEach(el => {
              const ts = Number(el.dataset.usageTs) || 0;
              const txt = fmtLeft(ts);
              el.textContent = txt;
              const isNowReady = txt === 'Ready';
              const email = el.dataset.uEmail;
              const key = el.dataset.uKey;
              const rec = resets[email] || {};
              const gWkActiveEmpty = Boolean(rec['g_wk_empty']) && (rec['g_wk'] || 0) > Date.now();
              const cWkActiveEmpty = Boolean(rec['c_wk_empty']) && (rec['c_wk'] || 0) > Date.now();
              const wkEmpty = (key === 'g_5h' && gWkActiveEmpty) || (key === 'c_5h' && cWkActiveEmpty);
              if (wkEmpty) {
                el.classList.remove('is-ready');
                el.classList.add('is-empty');
              } else {
                el.classList.toggle('is-ready', isNowReady);
                if (isNowReady) el.classList.remove('is-empty');
              }
            });
            grid.querySelectorAll('[data-usage-sw-start]').forEach(el => {
              const startMs = Number(el.dataset.usageSwStart) || 0;
              if (startMs > 0) {
                const txtEl = el.querySelector('.usage-sw-text');
                if (txtEl) txtEl.textContent = fmtElapsed(startMs);
              }
            });
          }, 1000);
        }
      }
      window.setUsageMode = setUsageMode;
      if (btnUsage) btnUsage.addEventListener('click', (e) => { e.stopPropagation(); setUsageMode(true); });
      if (btnFinance) btnFinance.addEventListener('click', () => { if (document.body.classList.contains('is-usage-mode')) setUsageMode(false); });

      if (location.hash === '#usage') setUsageMode(true);
    }

    function initFuelLog() {
      const grid = document.getElementById('fuel-cards-grid');
      const fuelCalContainer = document.getElementById('fuel-calendar-container');
      if (!grid) return;

      const FUEL_STORAGE_KEY = 'jeycub_fuel_log_v1';
      const FUEL_CLOUD_PATH = 'tip_grade_calculator/jeycub_fuel_log_v1';
      const TANK_CAPACITY_L = 45; // 2016 Toyota Avanza official tank capacity (45L, 8 bars = 5.625 L/bar)
      const TOTAL_BARS = 8;
      const DEFAULT_VEHICLES = [{ id: 'avanza_2016', name: 'Toyota Avanza 2016', icon: '🚗', tankL: TANK_CAPACITY_L, bars: TOTAL_BARS }];

      const btnFuel = document.getElementById('btn-header-fuel');
      const btnFinance = document.getElementById('btn-header-finance');
      const btnLed = document.getElementById('btn-header-led');
      const btnUsage = document.getElementById('btn-header-usage');
      const triggerEmoji = document.querySelector('#brand-nav-trigger .brand-emoji');

      const modal = document.getElementById('modal-fuel-entry');
      const form = document.getElementById('form-fuel-entry');
      const titleEl = document.getElementById('modal-fuel-title');
      const inpOdo = document.getElementById('fuel-input-odo');
      const inpDate = document.getElementById('fuel-input-date');
      const inpGrade = document.getElementById('fuel-input-grade');
      const inpLiters = document.getElementById('fuel-input-liters');
      const inpPrice = document.getElementById('fuel-input-price');
      const inpPpl = document.getElementById('fuel-input-ppl');
      const inpTrip = document.getElementById('fuel-input-trip');
      const inpNote = document.getElementById('fuel-input-note');
      const inpFull = document.getElementById('fuel-input-full');
      const inpReset = document.getElementById('fuel-input-reset');
      const inpIgnoreAuto = document.getElementById('fuel-input-ignore-auto');
      const gapAlertEl = document.getElementById('fuel-gap-alert');
      const gapAlertTextEl = document.getElementById('fuel-gap-alert-text');
      const btnDel = document.getElementById('btn-delete-fuel');

      let fuelData = { vehicles: [...DEFAULT_VEHICLES], activeVehicleId: 'avanza_2016', entries: [] };
      let editFuelId = null;
      let selectedBars = 0;
      let fuelCloudBound = false;
      let fuelCloudTimer = 0;

      const gaugeBarsEl = document.getElementById('fuel-gauge-bars');
      const gaugeMetaEl = document.getElementById('fuel-gauge-meta');
      const getActiveVehicle = () => {
        const activeId = fuelData.activeVehicleId || 'avanza_2016';
        return (fuelData.vehicles || DEFAULT_VEHICLES).find(v => v.id === activeId) || DEFAULT_VEHICLES[0];
      };
      const renderGaugeBars = (bars) => {
        const veh = getActiveVehicle();
        const tankL = Number(veh.tankL) || TANK_CAPACITY_L;
        const totalBars = Math.max(2, Math.min(16, Number(veh.bars) || TOTAL_BARS));
        selectedBars = Math.max(0, Math.min(totalBars, Number(bars) || 0));
        if (gaugeBarsEl) {
          if (gaugeBarsEl.children.length !== totalBars) {
            gaugeBarsEl.innerHTML = Array.from({ length: totalBars }, (_, i) =>
              `<button type="button" class="fuel-gauge-bar" data-bar="${i + 1}" aria-label="${i + 1} of ${totalBars} bars"></button>`
            ).join('');
          }
          gaugeBarsEl.querySelectorAll('.fuel-gauge-bar').forEach(btn => {
            const b = Number(btn.dataset.bar) || 0;
            const lit = b <= selectedBars;
            btn.classList.toggle('is-lit', lit);
            btn.classList.toggle('is-low', lit && selectedBars <= Math.max(1, Math.round(totalBars * 0.25)));
          });
        }
        if (gaugeMetaEl) {
          const estL = (selectedBars / totalBars) * tankL;
          gaugeMetaEl.textContent = `${selectedBars}/${totalBars} · ~${estL.toFixed(0)}L`;
        }
      };
      const gaugeWrapEl = gaugeBarsEl?.closest('.fuel-gauge-wrap');
      const setBarsFromClientY = (clientY) => {
        if (!gaugeBarsEl) return;
        const rect = gaugeBarsEl.getBoundingClientRect();
        if (!rect.height) return;
        const totalBars = Math.max(2, Math.min(16, Number(getActiveVehicle().bars) || TOTAL_BARS));
        const ratio = Math.max(0, Math.min(1, (rect.bottom - clientY) / rect.height));
        const next = ratio <= 0.04 ? 0 : Math.min(totalBars, Math.ceil(ratio * totalBars));
        if (next !== selectedBars) {
          renderGaugeBars(next);
          if (typeof updateFuelGapPreview === 'function') updateFuelGapPreview();
        }
      };
      let isDraggingGauge = false;
      let gaugeDraggedMoved = false;
      let gaugeStartY = 0;
      if (gaugeWrapEl) {
        gaugeWrapEl.style.touchAction = 'none';
        gaugeWrapEl.addEventListener('pointerdown', (e) => {
          if (e.button !== undefined && e.button !== 0) return;
          isDraggingGauge = true;
          gaugeDraggedMoved = false;
          gaugeStartY = e.clientY;
          try { gaugeWrapEl.setPointerCapture(e.pointerId); } catch (_) {}
          setBarsFromClientY(e.clientY);
        });
        gaugeWrapEl.addEventListener('pointermove', (e) => {
          if (!isDraggingGauge) return;
          if (Math.abs(e.clientY - gaugeStartY) > 4) gaugeDraggedMoved = true;
          setBarsFromClientY(e.clientY);
        });
        const stopGaugeDrag = () => { isDraggingGauge = false; };
        gaugeWrapEl.addEventListener('pointerup', stopGaugeDrag);
        gaugeWrapEl.addEventListener('pointercancel', stopGaugeDrag);
      }
      gaugeBarsEl?.addEventListener('click', (e) => {
        if (gaugeDraggedMoved) { gaugeDraggedMoved = false; return; }
        const btn = e.target.closest('.fuel-gauge-bar[data-bar]');
        if (!btn) return;
        const b = Number(btn.dataset.bar) || 0;
        renderGaugeBars(b === selectedBars ? b - 1 : b);
        if (typeof updateFuelGapPreview === 'function') updateFuelGapPreview();
      });

      try {
        const saved = JSON.parse(localStorage.getItem(FUEL_STORAGE_KEY) || 'null');
        if (saved && Array.isArray(saved.entries)) {
          fuelData = {
            vehicles: (Array.isArray(saved.vehicles) && saved.vehicles.length) ? saved.vehicles : [...DEFAULT_VEHICLES],
            activeVehicleId: saved.activeVehicleId || 'avanza_2016',
            entries: saved.entries
          };
        }
      } catch (_) {}

      const saveFuel = (pushCloud = true) => {
        try { localStorage.setItem(FUEL_STORAGE_KEY, JSON.stringify(fuelData)); } catch (_) {}
        if (pushCloud && firebaseDb) {
          clearTimeout(fuelCloudTimer);
          fuelCloudTimer = setTimeout(() => {
            try {
              firebaseDb.ref(FUEL_CLOUD_PATH).set({
                vehicles: fuelData.vehicles,
                activeVehicleId: fuelData.activeVehicleId,
                entries: fuelData.entries,
                updatedAt: Date.now(),
                clientId
              });
            } catch (_) {}
          }, 250);
        }
      };

      window.bindFuelFirebaseSync = function() {
        if (!firebaseDb || fuelCloudBound) return;
        fuelCloudBound = true;
        firebaseDb.ref(FUEL_CLOUD_PATH).on('value', (snapshot) => {
          const remote = snapshot.val();
          if (remote && typeof remote === 'object') {
            if (remote.clientId === clientId) return;
            fuelData = {
              vehicles: (Array.isArray(remote.vehicles) && remote.vehicles.length) ? remote.vehicles : [...DEFAULT_VEHICLES],
              activeVehicleId: remote.activeVehicleId || 'avanza_2016',
              entries: Array.isArray(remote.entries) ? remote.entries : []
            };
            saveFuel(false);
            if (document.body.classList.contains('is-fuel-mode')) renderFuel();
          } else if (fuelData.entries.length > 0) {
            saveFuel(true);
          }
        });
      };
      if (firebaseDb) window.bindFuelFirebaseSync();

      const fmtDotDate = (val) => {
        if (!val) return '--';
        const ymd = String(val).slice(0, 10);
        const parts = ymd.split('-');
        return parts.length === 3 ? `${parts[1]}.${parts[2]}.${parts[0]}` : ymd;
      };

      const getNowLocalDatetimeStr = (presetYmd = null) => {
        const now = new Date();
        const ymd = presetYmd ? String(presetYmd).slice(0, 10) : getLocalYMD(now);
        const hh = String(now.getHours()).padStart(2, '0');
        const mm = String(now.getMinutes()).padStart(2, '0');
        return `${ymd}T${hh}:${mm}`;
      };

      const syncFuelDatetimeDisplay = () => {
        const displayEl = document.getElementById('fuel-datetime-display');
        if (!inpDate || !displayEl) return;
        const raw = inpDate.value;
        if (!raw) { displayEl.textContent = '--/--/---- --:-- --'; return; }
        const parsed = new Date(raw.length === 10 ? `${raw}T00:00` : raw);
        if (isNaN(parsed.getTime())) { displayEl.textContent = raw; return; }
        const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
        let h = parsed.getHours();
        const ampm = h >= 12 ? 'PM' : 'AM';
        h = h % 12 || 12;
        const min = String(parsed.getMinutes()).padStart(2, '0');
        displayEl.textContent = `${SHORT_MONTHS[parsed.getMonth()]} ${parsed.getDate()}, ${parsed.getFullYear()} ${h}:${min} ${ampm}`;
      };

      document.getElementById('fuel-datetime-trigger')?.addEventListener('click', () => {
        if (typeof window.openCustomDatetimePickerFor === 'function') {
          window.openCustomDatetimePickerFor(inpDate, () => {
            syncFuelDatetimeDisplay();
            updateFuelGapPreview();
          });
        }
      });

      const FUEL_MAX_SINGLE_TANK_KM = 720; // 2016 Avanza 45L tank max realistic single-tank range
      const FUEL_MAX_KML = 21;             // Physical upper ceiling for 2016 Avanza (1.3/1.5)
      const FUEL_MIN_KML = 3.5;            // Physical lower floor
      const FUEL_MAX_GAP_DAYS = 45;        // >= 45 days since last fill -> auto baseline reset

      const evaluateFuelEntries = (rawEntries) => {
        const list = (rawEntries || [])
          .slice()
          .sort((a, b) => (Number(a.odometer) || 0) - (Number(b.odometer) || 0) || String(a.date || '').localeCompare(String(b.date || '')));

        let totalLiters = 0;
        let totalSpent = 0;
        let effDistSum = 0;
        let effLitSum = 0;
        let lastKml = null;
        const validKmls = [];

        let chainStartOdo = null;
        let chainStartDate = null;
        let chainStartFull = false;
        let chainLiters = 0;
        let chainFills = 0;

        const getMedian = (arr) => {
          const s = arr.slice().sort((a, b) => a - b);
          const m = Math.floor(s.length / 2);
          return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
        };

        const enriched = list.map((e, idx) => {
          const prev = idx > 0 ? list[idx - 1] : null;
          const odo = Number(e.odometer) || 0;
          const lit = Number(e.liters) || 0;
          const price = Number(e.totalPrice) || 0;
          const ppl = Number(e.pricePerLiter) || (lit > 0 ? price / lit : 0);
          const hasManualTrip = e.tripKm !== undefined && e.tripKm !== null && e.tripKm !== '' && Number(e.tripKm) > 0;
          const isFull = e.fullTank !== false;
          const manualReset = Boolean(e.resetBaseline);
          const ignoreAutoGap = Boolean(e.ignoreAutoGap);

          const prevOdo = prev ? (Number(prev.odometer) || 0) : null;
          const odoJump = prevOdo !== null ? (odo - prevOdo) : 0;
          const daysDiff = (prev && prev.date && e.date)
            ? Math.round((new Date(String(e.date).slice(0, 10) + 'T00:00:00') - new Date(String(prev.date).slice(0, 10) + 'T00:00:00')) / 86400000)
            : 0;

          const activeStartOdo = (chainStartOdo !== null) ? chainStartOdo : prevOdo;
          const spanTrip = hasManualTrip
            ? Number(e.tripKm)
            : (activeStartOdo !== null && odo > activeStartOdo ? (odo - activeStartOdo) : 0);
          const effectiveLiters = (chainStartOdo !== null && !hasManualTrip) ? (chainLiters + lit) : lit;
          const fillsInChain = (chainStartOdo !== null && !hasManualTrip) ? (chainFills + 1) : 1;

          let isBaseline = false;
          let isAutoBaseline = false;
          let baselineReason = '';

          if (manualReset) {
            isBaseline = true;
            baselineReason = 'Baseline reset';
          } else if (!prev && !hasManualTrip) {
            isBaseline = true;
            baselineReason = 'Initial baseline';
          } else if (prev && chainStartOdo === null && !hasManualTrip) {
            isBaseline = true;
            baselineReason = 'Prior fill was partial';
          } else if (!ignoreAutoGap) {
            if (!hasManualTrip && prevOdo !== null && odoJump <= 0) {
              isBaseline = true;
              isAutoBaseline = true;
              baselineReason = 'Odometer overlap';
            } else if (!hasManualTrip && daysDiff >= FUEL_MAX_GAP_DAYS && odoJump > 0) {
              isBaseline = true;
              isAutoBaseline = true;
              baselineReason = `Gap (${daysDiff}d)`;
            } else if (spanTrip > FUEL_MAX_SINGLE_TANK_KM * fillsInChain) {
              isBaseline = true;
              isAutoBaseline = true;
              baselineReason = `Over ${fillsInChain} tank${fillsInChain > 1 ? 's' : ''} (${Math.round(spanTrip).toLocaleString('en-US')} km)`;
            } else if (!hasManualTrip && chainStartFull && fillsInChain === 1 && e.barsBefore !== undefined && e.barsBefore !== null && spanTrip > 0) {
              const maxGaugeBurnL = Math.max(8, ((TOTAL_BARS - Number(e.barsBefore) + 1.5) / TOTAL_BARS) * TANK_CAPACITY_L);
              if ((spanTrip / maxGaugeBurnL) > FUEL_MAX_KML) {
                isBaseline = true;
                isAutoBaseline = true;
                baselineReason = `Gauge mismatch (${e.barsBefore}/${TOTAL_BARS} bars after ${Math.round(spanTrip)} km)`;
              }
            }

            if (!isBaseline && isFull && spanTrip > 0 && effectiveLiters > 0) {
              const rawKml = spanTrip / effectiveLiters;
              if (rawKml > FUEL_MAX_KML) {
                isBaseline = true;
                isAutoBaseline = true;
                baselineReason = `Missed fill (~${rawKml.toFixed(1)} km/L)`;
              } else if (rawKml < FUEL_MIN_KML) {
                isBaseline = true;
                isAutoBaseline = true;
                baselineReason = `Abnormal (~${rawKml.toFixed(1)} km/L)`;
              } else if (validKmls.length >= 2) {
                const med = getMedian(validKmls);
                const hiCap = Math.max(17.5, med * 1.55);
                const loCap = Math.min(5.0, med * 0.45);
                if (rawKml > hiCap || rawKml < loCap) {
                  isBaseline = true;
                  isAutoBaseline = true;
                  baselineReason = `Outlier (${rawKml.toFixed(1)} vs ${med.toFixed(1)} km/L)`;
                }
              }
            }
          }

          let softReasons = [];
          if (!isBaseline && prev && !hasManualTrip) {
            if (daysDiff >= 14) softReasons.push(`${daysDiff} days since last log`);
            if (odoJump >= 380) softReasons.push(`${Math.round(odoJump).toLocaleString('en-US')} km since last log`);
            if (chainStartFull && fillsInChain === 1 && e.barsBefore !== undefined && e.barsBefore !== null && Number(e.barsBefore) >= 5 && spanTrip >= 180) {
              softReasons.push(`still at ${e.barsBefore}/${TOTAL_BARS} bars after ${Math.round(spanTrip)} km`);
            }
            if (isFull && spanTrip > 0 && effectiveLiters > 0) {
              const rk = spanTrip / effectiveLiters;
              if (validKmls.length >= 2) {
                const med = getMedian(validKmls);
                if (rk > med * 1.25 || rk < med * 0.72) {
                  softReasons.push(`~${rk.toFixed(1)} km/L vs your ${med.toFixed(1)} km/L typical`);
                }
              } else if (rk > 15.5 || rk < 6.0) {
                softReasons.push(`unusual ~${rk.toFixed(1)} km/L`);
              }
            }
          }

          let kml = null;
          let displayTrip = 0;

          if (isBaseline) {
            displayTrip = hasManualTrip ? Number(e.tripKm) : 0;
            if (isFull) {
              chainStartOdo = odo;
              chainStartDate = e.date;
              chainStartFull = true;
              chainLiters = 0;
              chainFills = 0;
            } else {
              chainStartOdo = null;
              chainStartDate = null;
              chainStartFull = false;
              chainLiters = 0;
              chainFills = 0;
            }
          } else if (isFull) {
            displayTrip = spanTrip;
            if (spanTrip > 0 && effectiveLiters > 0) {
              kml = spanTrip / effectiveLiters;
              validKmls.push(kml);
              effDistSum += spanTrip;
              effLitSum += effectiveLiters;
              lastKml = kml;
            }
            chainStartOdo = odo;
            chainStartDate = e.date;
            chainStartFull = true;
            chainLiters = 0;
            chainFills = 0;
          } else {
            displayTrip = hasManualTrip ? Number(e.tripKm) : (odoJump > 0 ? odoJump : 0);
            if (chainStartOdo !== null) {
              chainLiters += lit;
              chainFills += 1;
            }
          }

          totalLiters += lit;
          totalSpent += price;
          return {
            ...e, odo, lit, price, ppl,
            trip: displayTrip,
            kml,
            isFull,
            isBaseline,
            isAutoBaseline,
            baselineReason,
            softReasons
          };
        });

        const avgKml = effLitSum > 0 ? (effDistSum / effLitSum) : null;
        return { enriched, totalLiters, totalSpent, avgKml, lastKml };
      };

      let fuelCalCenterWeekOffset = 0;
      let fuelCalSavedFracTop = null;
      let fuelCalResizeObserver = null;
      let fuelCalIdleTimer = 0;
      let fuelCalRevealTimer = 0;

      const renderFuelCalendar = (enriched, vehBars) => {
        if (!fuelCalContainer) return;
        const prevVp = fuelCalContainer.querySelector('#fuel-cal-weeks-viewport');
        if (prevVp && prevVp.dataset.firstWeekOffset !== undefined) {
          const prevRowH = parseFloat(prevVp.style.getPropertyValue('--cal-row-h')) || (prevVp.clientHeight / 5) || 120;
          if (prevRowH > 0) {
            fuelCalSavedFracTop = Number(prevVp.dataset.firstWeekOffset) + (prevVp.scrollTop / prevRowH);
          }
        }
        if (fuelCalResizeObserver) {
          try { fuelCalResizeObserver.disconnect(); } catch (_) {}
          fuelCalResizeObserver = null;
        }

        const itemsByYmd = new Map();
        enriched.forEach(item => {
          const ymd = item.date ? String(item.date).slice(0, 10) : '';
          if (!ymd) return;
          if (!itemsByYmd.has(ymd)) itemsByYmd.set(ymd, []);
          itemsByYmd.get(ymd).push(item);
        });

        const now = new Date();
        const todayYmd = getLocalYMD(now);
        const currentWeekSunday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - now.getDay());
        let minAllowedOffset = 0;
        if (enriched.length > 0) {
          let minTime = Infinity;
          enriched.forEach(item => {
            const t = item.date ? new Date(item.date + 'T00:00:00').getTime() : NaN;
            if (!isNaN(t) && t < minTime) minTime = t;
          });
          if (minTime !== Infinity) {
            const minD = new Date(minTime);
            const minSun = new Date(minD.getFullYear(), minD.getMonth(), minD.getDate() - minD.getDay());
            minAllowedOffset = Math.min(0, Math.round((minSun - currentWeekSunday) / (7 * 86400000)) + 2);
          }
        }

        minAllowedOffset = Math.max(-104, minAllowedOffset);
        const maxAllowedOffset = 0;
        fuelCalCenterWeekOffset = Math.max(minAllowedOffset, Math.min(maxAllowedOffset, fuelCalCenterWeekOffset));

        const firstWeekOffset = minAllowedOffset - 2;
        const lastWeekOffset = maxAllowedOffset + 2;
        const totalWeeks = (lastWeekOffset - firstWeekOffset) + 1;
        const todayTopIdx = Math.max(0, (-2) - firstWeekOffset);

        const weekdays = ['SUN', 'MON', 'TUE', 'WED', 'THU', 'FRI', 'SAT'];
        let weeksHtml = '';
        let prevWeekLastMonthKey = null;
        let initialMonthLabel = '';

        for (let idx = 0; idx < totalWeeks; idx++) {
          const weekOffset = firstWeekOffset + idx;
          const weekSun = new Date(
            currentWeekSunday.getFullYear(),
            currentWeekSunday.getMonth(),
            currentWeekSunday.getDate() + (weekOffset * 7)
          );
          const weekDates = [];
          for (let d = 0; d < 7; d++) {
            weekDates.push(new Date(weekSun.getFullYear(), weekSun.getMonth(), weekSun.getDate() + d));
          }

          const firstDayMatch = weekDates.find(dt => dt.getDate() === 1);
          const sunMonthKey = `${weekDates[0].getFullYear()}-${weekDates[0].getMonth()}`;
          const sunMonthLabel = weekDates[0].toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
          let monthHeaderText = '';
          let monthStartCol = 1;
          let isMidWeekSplit = false;
          let isSunMonthStart = false;

          if (firstDayMatch && firstDayMatch.getDay() > 0) {
            monthHeaderText = firstDayMatch.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
            monthStartCol = firstDayMatch.getDay() + 1;
            isMidWeekSplit = true;
          } else if (firstDayMatch && firstDayMatch.getDay() === 0) {
            monthHeaderText = firstDayMatch.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
            monthStartCol = 1;
            isSunMonthStart = idx > 0;
          } else if (prevWeekLastMonthKey && sunMonthKey !== prevWeekLastMonthKey) {
            monthHeaderText = sunMonthLabel;
            monthStartCol = 1;
            isSunMonthStart = idx > 0;
          }

          if (idx === todayTopIdx) initialMonthLabel = sunMonthLabel;

          const isCurrentWeek = weekDates.some(dt => getLocalYMD(dt) === todayYmd);
          prevWeekLastMonthKey = `${weekDates[6].getFullYear()}-${weekDates[6].getMonth()}`;

          let rowCellsHtml = '';
          for (let d = 0; d < 7; d++) {
            const cellDate = weekDates[d];
            const ymd = getLocalYMD(cellDate);
            const isToday = ymd === todayYmd;
            const dayItems = itemsByYmd.get(ymd) || [];

            const itemsHtml = dayItems.map(item => {
              const lbl = item.grade || (item.isBaseline ? 'Baseline' : 'Refuel');
              const rightVal = item.kml !== null ? `${item.kml.toFixed(1)} km/L` : formatCurrency(item.price);
              const tip = `${lbl} · ${item.kml !== null ? item.kml.toFixed(2) + ' km/L' : (item.baselineReason || 'Baseline')} · ${item.lit.toFixed(2)} L · ${formatCurrency(item.price)}${(item.barsBefore !== undefined && item.barsBefore !== null) ? ` · ${item.barsBefore}/${vehBars} bars` : ''}`;
              return `
                <div class="calendar-day-item ${item.isBaseline ? 'is-projected' : ''}" data-fuel-id="${escapeHtml(item.id)}" title="${escapeHtml(tip)}">
                  <div class="calendar-day-item-title">
                    <span>⛽ ${escapeHtml(lbl)}</span>
                  </div>
                  <span class="calendar-day-item-amt ${item.kml !== null ? 'is-income' : ''}">${rightVal}</span>
                </div>
              `;
            }).join('');

            const isEmpty = dayItems.length === 0;
            const cellHtml = `
              <div class="calendar-day-cell ${isCurrentWeek ? 'is-current-week' : ''} ${isToday ? 'is-today' : ''} ${isEmpty ? 'is-empty' : ''}" data-ymd="${ymd}">
                <div class="calendar-day-top">
                  <span class="calendar-day-num">${cellDate.getDate()}</span>
                </div>
                <div class="calendar-day-items">${itemsHtml}</div>
              </div>
            `;

            if (isMidWeekSplit) {
              const colIndex = d + 1;
              if (colIndex < monthStartCol) {
                rowCellsHtml += `<div class="calendar-split-col is-old-month">${cellHtml}<div class="calendar-split-bar"></div></div>`;
              } else {
                const isStart = colIndex === monthStartCol;
                rowCellsHtml += `<div class="calendar-split-col ${isStart ? 'is-new-month-first' : ''}"><div class="calendar-split-bar is-new-month ${isStart ? 'is-new-month-start' : ''}">${isStart ? monthHeaderText : ''}</div>${cellHtml}</div>`;
              }
            } else {
              rowCellsHtml += cellHtml;
            }
          }

          const dividerHtml = isSunMonthStart
            ? `<div class="calendar-week-month-divider"><span class="calendar-week-month-label" style="grid-column: 1 / -1;">${monthHeaderText}</span></div>`
            : '';

          weeksHtml += `
            <div class="calendar-week-row ${isSunMonthStart ? 'is-month-start-row' : ''}" data-week-offset="${weekOffset}" data-month-label="${escapeHtml(sunMonthLabel)}">
              ${dividerHtml}
              <div class="calendar-week-cells">${rowCellsHtml}</div>
            </div>
          `;
        }

        if (!initialMonthLabel) {
          initialMonthLabel = now.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
        }

        fuelCalContainer.innerHTML = `
          <div class="calendar-view-wrap">
            <div class="calendar-grid-scroll">
              <div class="calendar-grid-inner">
                <div class="calendar-weekdays">
                  ${weekdays.map(w => `<div class="calendar-weekday">${w}</div>`).join('')}
                </div>
                <div class="calendar-active-month-bar">
                  <span class="calendar-active-month-text" id="fuel-cal-active-month">${escapeHtml(initialMonthLabel)}</span>
                </div>
                <div class="calendar-weeks-viewport" id="fuel-cal-weeks-viewport" data-first-week-offset="${firstWeekOffset}" data-today-top-idx="${todayTopIdx}">
                  ${weeksHtml}
                </div>
              </div>
            </div>
            <button type="button" class="calendar-return-today-pill" id="btn-fuel-cal-today" title="Scroll back to Today">
              <i class="fa-solid fa-calendar-day"></i> Today
            </button>
          </div>
        `;

        const vp = fuelCalContainer.querySelector('#fuel-cal-weeks-viewport');
        const monthTextEl = fuelCalContainer.querySelector('#fuel-cal-active-month');
        const todayPillEl = fuelCalContainer.querySelector('#btn-fuel-cal-today');
        if (!vp) return;

        const weekRowEls = Array.from(vp.querySelectorAll('.calendar-week-row'));
        let currentRowH = 120;

        const syncRowHeight = (restorePos = false) => {
          const vpH = vp.clientHeight;
          if (!vpH) return;
          const isCompact = window.innerHeight <= 540 || window.innerWidth <= 680;
          const minH = isCompact ? 46 : 76;
          const nextRowH = Math.max(minH, vpH / 5);
          const prevRowH = currentRowH;
          const fracTop = restorePos && prevRowH > 0 ? (vp.scrollTop / prevRowH) : null;
          currentRowH = nextRowH;
          vp.style.setProperty('--cal-row-h', `${nextRowH.toFixed(2)}px`);
          if (fracTop !== null) vp.scrollTop = fracTop * nextRowH;
        };

        const syncScrollState = (markActiveScrolling = false) => {
          if (!currentRowH) return;
          const topIdxFloat = vp.scrollTop / currentRowH;
          const topIdx = Math.max(0, Math.min(weekRowEls.length - 1, Math.round(topIdxFloat)));
          fuelCalCenterWeekOffset = firstWeekOffset + topIdx + 2;
          fuelCalSavedFracTop = firstWeekOffset + topIdxFloat;

          const todayScrollTop = todayTopIdx * currentRowH;
          const distFromToday = Math.abs(vp.scrollTop - todayScrollTop);
          const isOffToday = distFromToday > currentRowH * 0.45;
          if (isOffToday) {
            clearTimeout(fuelCalRevealTimer);
            fuelCalRevealTimer = 0;
            document.body.classList.add('is-calendar-scrolled');
          } else if (!isProjectedMode || !markActiveScrolling || !document.body.classList.contains('is-calendar-scrolled')) {
            clearTimeout(fuelCalRevealTimer);
            fuelCalRevealTimer = 0;
            document.body.classList.remove('is-calendar-scrolled');
          } else {
            clearTimeout(fuelCalRevealTimer);
            fuelCalRevealTimer = setTimeout(() => {
              fuelCalRevealTimer = 0;
              if (Math.abs(vp.scrollTop - todayTopIdx * currentRowH) <= currentRowH * 0.45) {
                document.body.classList.remove('is-calendar-scrolled');
              }
            }, 1600);
          }

          if (todayPillEl) todayPillEl.classList.toggle('is-visible', distFromToday > currentRowH * 1.4);
          const activeRow = weekRowEls[topIdx];
          if (activeRow && monthTextEl) {
            const nextMonth = activeRow.getAttribute('data-month-label') || '';
            if (nextMonth && monthTextEl.textContent !== nextMonth) monthTextEl.textContent = nextMonth;
          }

          if (markActiveScrolling) {
            document.body.classList.add('is-calendar-scrolling');
            clearTimeout(fuelCalIdleTimer);
            fuelCalIdleTimer = setTimeout(() => document.body.classList.remove('is-calendar-scrolling'), 750);
          }
        };

        todayPillEl?.addEventListener('click', () => {
          fuelCalCenterWeekOffset = 0;
          fuelCalSavedFracTop = null;
          vp.scrollTo({ top: todayTopIdx * currentRowH, behavior: hcReducedMotion() ? 'auto' : 'smooth' });
        });

        // Click refuel chip to edit
        vp.addEventListener('click', (e) => {
          const itemEl = e.target.closest('.calendar-day-item[data-fuel-id]');
          if (itemEl) {
            e.stopPropagation();
            openFuelModal(itemEl.dataset.fuelId);
          }
        });

        // Double-click / double-tap empty cell to add refuel on that date
        vp.addEventListener('dblclick', (e) => {
          if (e.target.closest('.calendar-day-item')) return;
          const cell = e.target.closest('.calendar-day-cell[data-ymd]');
          if (cell && cell.dataset.ymd) openFuelModal(null, cell.dataset.ymd);
        });
        let fLastTapAt = 0, fLastTapYmd = '', fTouchY = 0, fTouchMoved = false;
        vp.addEventListener('touchstart', (e) => {
          if (e.touches && e.touches.length === 1) { fTouchY = e.touches[0].clientY; fTouchMoved = false; }
        }, { passive: true });
        vp.addEventListener('touchmove', (e) => {
          if (e.touches && e.touches.length === 1) {
            const dy = e.touches[0].clientY - fTouchY;
            if (Math.abs(dy) > 8) fTouchMoved = true;
            const atTop = vp.scrollTop <= 0;
            const atBottom = Math.ceil(vp.scrollTop + vp.clientHeight) >= vp.scrollHeight;
            if ((atTop && dy > 0) || (atBottom && dy < 0)) {
              if (e.cancelable) e.preventDefault();
            }
          }
        }, { passive: false });
        vp.addEventListener('touchend', (e) => {
          if (fTouchMoved || e.target.closest('.calendar-day-item')) return;
          const cell = e.target.closest('.calendar-day-cell[data-ymd]');
          if (!cell || !cell.dataset.ymd) return;
          const nowTap = Date.now();
          if (cell.dataset.ymd === fLastTapYmd && (nowTap - fLastTapAt) < 320) {
            fLastTapAt = 0; fLastTapYmd = '';
            e.preventDefault();
            openFuelModal(null, cell.dataset.ymd);
          } else {
            fLastTapAt = nowTap; fLastTapYmd = cell.dataset.ymd;
          }
        }, { passive: false });

        let fScrollRaf = 0;
        vp.addEventListener('scroll', () => {
          if (fScrollRaf) return;
          fScrollRaf = requestAnimationFrame(() => { fScrollRaf = 0; syncScrollState(true); });
        }, { passive: true });

        syncRowHeight(false);
        const targetTopIdxFloat = fuelCalSavedFracTop !== null
          ? (fuelCalSavedFracTop - firstWeekOffset)
          : (fuelCalCenterWeekOffset - 2 - firstWeekOffset);
        const clampedIdxFloat = Math.max(0, Math.min(Math.max(0, totalWeeks - 5), targetTopIdxFloat));
        vp.scrollTop = clampedIdxFloat * currentRowH;
        syncScrollState(false);

        requestAnimationFrame(() => {
          syncRowHeight(false);
          vp.scrollTop = clampedIdxFloat * currentRowH;
          syncScrollState(false);
        });

        if (typeof ResizeObserver !== 'undefined') {
          fuelCalResizeObserver = new ResizeObserver(() => {
            syncRowHeight(true);
            syncScrollState(false);
          });
          fuelCalResizeObserver.observe(vp);
        }
      };

      const renderFuel = () => {
        const veh = getActiveVehicle();
        const activeId = veh.id;
        const vehBars = Math.max(2, Number(veh.bars) || TOTAL_BARS);
        const vehNameEl = document.getElementById('fuel-vehicle-name');
        const vehIconEl = document.getElementById('fuel-vehicle-icon');
        if (vehNameEl) vehNameEl.textContent = veh.name;
        if (vehIconEl) vehIconEl.textContent = veh.icon || '🚗';

        const vehEntries = (fuelData.entries || []).filter(e => (e.vehicleId || 'avanza_2016') === activeId);
        const { enriched, totalLiters, totalSpent, avgKml, lastKml } = evaluateFuelEntries(vehEntries);
        const avgStr = avgKml !== null ? `${avgKml.toFixed(2)} km/L` : '-- km/L';
        const lastStr = lastKml !== null ? `${lastKml.toFixed(2)} km/L` : '-- km/L';

        const elAvg = document.getElementById('fuel-stat-avg');
        const elDockAvg = document.getElementById('fuel-dock-avg');
        const elLast = document.getElementById('fuel-stat-last');
        const elLit = document.getElementById('fuel-stat-liters');
        const elSpent = document.getElementById('fuel-stat-spent');
        if (elAvg) elAvg.textContent = avgStr;
        if (elDockAvg) {
          if (typeof hcSetOdometer === 'function') hcSetOdometer(elDockAvg, avgStr);
          else elDockAvg.textContent = avgStr;
        }
        if (elLast) elLast.textContent = lastStr;
        if (elLit) elLit.textContent = `${totalLiters.toFixed(2)} L`;
        if (elSpent) elSpent.textContent = formatCurrency(totalSpent);

        if (document.body.classList.contains('is-wide-mode')) {
          renderFuelCalendar(enriched, vehBars);
        }

        if (enriched.length === 0) {
          grid.innerHTML = `
            <div class="fuel-empty" style="grid-column: 1 / -1;">
              <div style="font-size: 1.8rem;">⛽</div>
              <div style="font-weight: 800; color: var(--text-primary);">No refuellings logged for ${escapeHtml(veh.name)}</div>
              <div style="font-size: 0.78rem; max-width: 46ch; line-height: 1.5;">Log your odometer, unleaded price/L, and amount gassed up to track your real km/L.</div>
              <button type="button" class="btn-primary" id="btn-fuel-empty-add" style="margin-top: 0.35rem; padding: 0.5rem 1rem; font-size: 0.82rem;">
                <i class="fa-solid fa-plus"></i> Log First Refuelling
              </button>
            </div>
          `;
          grid.querySelector('#btn-fuel-empty-add')?.addEventListener('click', () => openFuelModal(null));
          return;
        }

        const newestFirst = enriched.slice().reverse();
        grid.innerHTML = newestFirst.map(e => `
          <div class="fuel-card${e.isBaseline ? ' is-baseline' : ''}" data-fuel-id="${escapeHtml(e.id)}">
            <div class="fuel-card-head">
              <span class="fuel-pill">${e.isBaseline ? (e.isAutoBaseline ? 'Auto-Baseline' : 'Baseline') : (e.isFull ? 'Refuelling' : 'Partial Fill')}</span>
              <span>at <span class="fuel-head-strong mono">${Math.round(e.odo).toLocaleString('en-US')} km</span></span>
              <span>on <span class="fuel-head-strong mono">${fmtDotDate(e.date)}</span></span>
              ${(e.barsBefore !== undefined && e.barsBefore !== null) ? `<span class="fuel-bars-pill mono">${e.barsBefore}/${vehBars} bars</span>` : ''}
              ${e.baselineReason ? `<span class="fuel-baseline-pill">${escapeHtml(e.baselineReason)}</span>` : ''}
            </div>
            <div class="fuel-card-body">
              <div class="fuel-kml-block">
                <div class="fuel-kml-row">
                  <span class="fuel-kml-num mono">${e.kml !== null ? e.kml.toFixed(2) : '--'}</span>
                  <span class="fuel-kml-unit">km/L</span>
                </div>
                ${e.grade ? `<span class="fuel-grade-ribbon">${escapeHtml(e.grade)}</span>` : ''}
              </div>
              <div class="fuel-metrics mono">
                <div class="fuel-metric-row"><span class="fuel-dot is-km"></span><span>${e.trip > 0 ? `${Math.round(e.trip).toLocaleString('en-US')} km` : '-- km'}</span></div>
                <div class="fuel-metric-row"><span class="fuel-dot is-vol"></span><span>${e.lit.toFixed(2)} L</span></div>
                <div class="fuel-metric-row"><span class="fuel-dot is-php"></span><span>${e.price.toLocaleString('en-PH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} PHP</span></div>
                <div class="fuel-metric-row"><span class="fuel-dot is-rate"></span><span>${e.ppl.toFixed(2)} PHP/L</span></div>
              </div>
            </div>
            ${e.note ? `<div class="fuel-card-note">${escapeHtml(e.note)}</div>` : ''}
          </div>
        `).join('');
      };

      const updateFuelGapPreview = () => {
        if (!gapAlertEl || !gapAlertTextEl) return;
        const odo = parseFloat(inpOdo.value);
        if (isNaN(odo) || odo <= 0 || inpReset?.checked) {
          gapAlertEl.classList.remove('is-visible');
          return;
        }
        let lit = parseFloat(inpLiters.value);
        let price = parseFloat(inpPrice.value);
        let ppl = parseFloat(inpPpl.value);
        if (isNaN(lit) && !isNaN(price) && !isNaN(ppl) && ppl > 0) lit = price / ppl;
        const tripVal = inpTrip ? parseFloat(inpTrip.value) : NaN;
        const activeId = fuelData.activeVehicleId || 'avanza_2016';
        const tempId = editFuelId || '__fuel_preview__';
        const draft = {
          id: tempId,
          vehicleId: activeId,
          odometer: odo,
          date: inpDate.value || getLocalYMD(new Date()),
          liters: isNaN(lit) ? 0 : lit,
          totalPrice: isNaN(price) ? 0 : price,
          pricePerLiter: isNaN(ppl) ? 0 : ppl,
          tripKm: (!isNaN(tripVal) && tripVal > 0) ? tripVal : null,
          barsBefore: selectedBars,
          fullTank: Boolean(inpFull?.checked),
          resetBaseline: false,
          ignoreAutoGap: false
        };
        const others = (fuelData.entries || []).filter(x => (x.vehicleId || 'avanza_2016') === activeId && x.id !== editFuelId);
        const res = evaluateFuelEntries([...others, draft]).enriched.find(x => x.id === tempId);
        if (res && res.isAutoBaseline) {
          gapAlertTextEl.textContent = `Auto-guard flagged missed fill-up: ${res.baselineReason}. Will reset baseline so your Avg km/L stays accurate.`;
          gapAlertEl.classList.add('is-visible');
        } else {
          gapAlertEl.classList.remove('is-visible');
          if (inpIgnoreAuto) inpIgnoreAuto.checked = false;
        }
      };

      const openFuelModal = (id = null, presetDate = null) => {
        editFuelId = id;
        const entry = id ? (fuelData.entries || []).find(e => e.id === id) : null;
        if (titleEl) titleEl.textContent = entry ? 'Edit Refuelling' : 'Add Refuelling';
        if (btnDel) btnDel.style.display = entry ? 'inline-flex' : 'none';

        if (entry) {
          inpOdo.value = entry.odometer ?? '';
          const rawD = entry.date || '';
          inpDate.value = rawD.includes('T') ? rawD.slice(0, 16) : getNowLocalDatetimeStr(rawD || null);
          inpGrade.value = entry.grade || '';
          inpLiters.value = entry.liters ?? '';
          inpPrice.value = entry.totalPrice ?? '';
          inpPpl.value = entry.pricePerLiter ? Number(entry.pricePerLiter).toFixed(2) : '';
          if (inpTrip) inpTrip.value = entry.tripKm ?? '';
          if (inpNote) inpNote.value = entry.note || '';
          inpFull.checked = entry.fullTank !== false;
          if (inpReset) inpReset.checked = Boolean(entry.resetBaseline);
          if (inpIgnoreAuto) inpIgnoreAuto.checked = Boolean(entry.ignoreAutoGap);
          renderGaugeBars(entry.barsBefore ?? 0);
        } else {
          form.reset();
          inpDate.value = getNowLocalDatetimeStr(presetDate);
          inpFull.checked = true;
          if (inpReset) inpReset.checked = false;
          if (inpIgnoreAuto) inpIgnoreAuto.checked = false;
          renderGaugeBars(2);
          const activeId = fuelData.activeVehicleId || 'avanza_2016';
          const last = (fuelData.entries || [])
            .filter(e => (e.vehicleId || 'avanza_2016') === activeId)
            .sort((a, b) => (Number(b.odometer) || 0) - (Number(a.odometer) || 0))[0];
          inpOdo.placeholder = last ? `Last: ${Math.round(Number(last.odometer) || 0)} km` : 'e.g. 45120';
          if (last && Number(last.odometer) >= 1000) {
            const lastIntStr = String(Math.round(Number(last.odometer)));
            inpOdo.value = lastIntStr.slice(0, -3);
          }
          if (last && Number(last.pricePerLiter) >= 10) {
            inpPpl.value = String(Math.floor(Number(last.pricePerLiter))).slice(0, 1);
          }
          if (last && Number(last.totalPrice) > 0) {
            inpPrice.value = Number(last.totalPrice);
          }
          if (last && last.grade) inpGrade.value = last.grade;
          else if (fuelData.lastUsedGrade) inpGrade.value = fuelData.lastUsedGrade;
        }
        syncFuelDatetimeDisplay();
        syncFuelLitersDisplay();
        updateFuelGapPreview();
        modal?.classList.add('is-active');
        setTimeout(() => {
          if (inpOdo) {
            inpOdo.focus();
            try {
              const len = inpOdo.value.length;
              inpOdo.setSelectionRange(len, len);
            } catch (_) {}
          }
        }, 40);
      };

      const closeFuelModal = () => {
        editFuelId = null;
        modal?.classList.remove('is-active');
      };

      const litersDisplayEl = document.getElementById('fuel-liters-display');
      const syncFuelLitersDisplay = () => {
        const p = parseFloat(inpPrice?.value);
        const r = parseFloat(inpPpl?.value);
        if (!isNaN(p) && p > 0 && !isNaN(r) && r > 0) {
          const lit = p / r;
          if (inpLiters) inpLiters.value = lit.toFixed(2);
          if (litersDisplayEl) litersDisplayEl.textContent = `${lit.toFixed(2)} L`;
        } else {
          const cur = parseFloat(inpLiters?.value);
          if (litersDisplayEl) litersDisplayEl.textContent = (!isNaN(cur) && cur > 0) ? `${cur.toFixed(2)} L` : '-- L';
        }
      };

      // Smart 2-of-3 live calculator (Liters, Total Price, Price/L)
      let lastEditedFuelFields = [];
      const markFuelField = (name) => {
        lastEditedFuelFields = [name, ...lastEditedFuelFields.filter(x => x !== name)].slice(0, 2);
        syncFuelLitersDisplay();
      };
      inpLiters?.addEventListener('input', () => { markFuelField('liters'); updateFuelGapPreview(); });
      inpPrice?.addEventListener('input', () => { markFuelField('price'); updateFuelGapPreview(); });
      inpPpl?.addEventListener('input', () => { markFuelField('ppl'); updateFuelGapPreview(); });
      [inpOdo, inpDate, inpTrip, inpFull, inpReset].forEach(el => {
        el?.addEventListener('input', updateFuelGapPreview);
        el?.addEventListener('change', updateFuelGapPreview);
      });

      const gradeDropdown = document.getElementById('fuel-grade-suggestions');
      const getPreviousFuelGrades = () => {
        const seen = new Map();
        (fuelData.entries || []).slice().sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)).forEach(e => {
          const g = String(e.grade || '').trim();
          if (g && !seen.has(g.toLowerCase())) seen.set(g.toLowerCase(), g);
        });
        if (fuelData.lastUsedGrade) {
          const g = String(fuelData.lastUsedGrade).trim();
          if (g && !seen.has(g.toLowerCase())) seen.set(g.toLowerCase(), g);
        }
        return Array.from(seen.values());
      };
      const renderFuelGradeSuggestions = (filterText = '') => {
        if (!gradeDropdown || !inpGrade) return;
        const norm = (s) => String(s || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
        const tokens = norm(filterText).split(' ').filter(Boolean);
        const list = getPreviousFuelGrades().filter(g => {
          if (tokens.length === 0) return true;
          const ng = norm(g);
          const compact = ng.replace(/\s+/g, '');
          return tokens.every(t => ng.includes(t) || compact.includes(t));
        });
        if (list.length === 0) {
          gradeDropdown.style.display = 'none';
          gradeDropdown.innerHTML = '';
          return;
        }
        gradeDropdown.innerHTML = list.map(g => `
          <div class="autocomplete-item" data-value="${escapeHtml(g)}">
            <i class="fa-solid fa-gas-pump"></i>
            <span>${escapeHtml(g)}</span>
          </div>
        `).join('');
        gradeDropdown.style.display = 'flex';
        gradeDropdown.querySelectorAll('.autocomplete-item').forEach(el => {
          el.addEventListener('mousedown', (ev) => {
            ev.preventDefault();
            inpGrade.value = el.getAttribute('data-value') || '';
            gradeDropdown.style.display = 'none';
          });
        });
      };
      inpGrade?.addEventListener('input', (e) => renderFuelGradeSuggestions(e.target.value));
      inpGrade?.addEventListener('focus', (e) => renderFuelGradeSuggestions(e.target.value));
      inpGrade?.addEventListener('blur', () => setTimeout(() => { if (gradeDropdown) gradeDropdown.style.display = 'none'; }, 180));

      document.getElementById('fuel-grade-chips')?.addEventListener('click', (e) => {
        const chip = e.target.closest('[data-grade]');
        if (chip && inpGrade) inpGrade.value = chip.dataset.grade;
      });

      document.getElementById('btn-fuel-add')?.addEventListener('click', () => openFuelModal(null));
      document.getElementById('btn-close-fuel-modal')?.addEventListener('click', closeFuelModal);
      document.getElementById('btn-cancel-fuel')?.addEventListener('click', closeFuelModal);

      grid.addEventListener('click', (e) => {
        const card = e.target.closest('.fuel-card[data-fuel-id]');
        if (card) openFuelModal(card.dataset.fuelId);
      });

      form?.addEventListener('submit', async (e) => {
        e.preventDefault();
        const odo = parseFloat(inpOdo.value);
        let lit = parseFloat(inpLiters.value);
        let price = parseFloat(inpPrice.value);
        let ppl = parseFloat(inpPpl.value);
        if (isNaN(lit) && !isNaN(price) && !isNaN(ppl) && ppl > 0) lit = price / ppl;
        if (isNaN(price) && !isNaN(lit) && !isNaN(ppl)) price = lit * ppl;
        if (isNaN(ppl) && !isNaN(price) && !isNaN(lit) && lit > 0) ppl = price / lit;

        if (isNaN(odo) || odo < 0) {
          if (inpOdo) { inpOdo.classList.remove('hc-shake'); void inpOdo.offsetWidth; inpOdo.classList.add('hc-shake'); inpOdo.focus(); }
          showToast('Enter your current mileage in km (e.g. 45120).', 'error');
          return;
        }
        if (isNaN(lit) || lit <= 0 || isNaN(price) || price < 0) {
          const bad = (isNaN(ppl) || ppl <= 0) ? inpPpl : inpPrice;
          if (bad) { bad.classList.remove('hc-shake'); void bad.offsetWidth; bad.classList.add('hc-shake'); bad.focus(); }
          showToast('Enter Cost of Unleaded (₱/L) and Amount Gassed Up (₱) so liters can be calculated.', 'error');
          return;
        }
        const tripVal = inpTrip ? parseFloat(inpTrip.value) : NaN;
        const rec = {
          id: editFuelId || ('fuel_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6)),
          vehicleId: fuelData.activeVehicleId || 'avanza_2016',
          odometer: Math.round(odo * 100) / 100,
          date: inpDate.value || getLocalYMD(new Date()),
          grade: (inpGrade.value || '').trim(),
          liters: Math.round(lit * 100) / 100,
          totalPrice: Math.round(price * 100) / 100,
          pricePerLiter: Math.round((ppl || 0) * 100) / 100,
          tripKm: (!isNaN(tripVal) && tripVal > 0) ? Math.round(tripVal * 100) / 100 : null,
          barsBefore: selectedBars,
          note: (inpNote?.value || '').trim(),
          fullTank: Boolean(inpFull.checked),
          resetBaseline: Boolean(inpReset?.checked),
          ignoreAutoGap: Boolean(inpIgnoreAuto?.checked),
          updatedAt: Date.now()
        };

        // When logging a new fill-up, ask to confirm if there's any sign someone else used/refueled the car
        if (!editFuelId && !rec.resetBaseline && !rec.ignoreAutoGap) {
          const activeId = rec.vehicleId;
          const others = (fuelData.entries || []).filter(x => (x.vehicleId || 'avanza_2016') === activeId);
          if (others.length > 0) {
            const check = evaluateFuelEntries([...others, rec]).enriched.find(x => x.id === rec.id);
            const clues = [];
            if (check && check.isAutoBaseline && check.baselineReason) clues.push(check.baselineReason);
            if (check && Array.isArray(check.softReasons) && check.softReasons.length > 0) clues.push(...check.softReasons);
            if (clues.length > 0) {
              const shouldReset = await showAppConfirm({
                title: 'Possible Missing Fuel Log?',
                message: `Detected: <strong>${escapeHtml(clues.join(' · '))}</strong>.<br><span style="font-size: 0.78rem; color: var(--text-muted);">Could someone else have used or refueled the Avanza since your last log? Resetting baseline prevents skewing your Avg km/L.</span>`,
                confirmText: 'Yes, Reset Baseline',
                cancelText: 'No, Count Normally',
                isDanger: false,
                icon: 'fa-gas-pump'
              });
              if (shouldReset) {
                rec.resetBaseline = true;
                rec.ignoreAutoGap = false;
              } else {
                rec.resetBaseline = false;
                rec.ignoreAutoGap = true;
              }
            }
          }
        }

        if (editFuelId) {
          const idx = fuelData.entries.findIndex(x => x.id === editFuelId);
          if (idx >= 0) fuelData.entries[idx] = rec;
          else fuelData.entries.push(rec);
        } else {
          fuelData.entries.push(rec);
        }
        if (rec.grade) fuelData.lastUsedGrade = rec.grade;
        saveFuel(true);
        const saveBtn = document.getElementById('btn-save-fuel');
        if (saveBtn && typeof hcPulseConfirm === 'function') hcPulseConfirm(saveBtn);
        if (saveBtn && typeof hcBurst === 'function') hcBurst(saveBtn);
        renderFuel();
        closeFuelModal();
        showToast(editFuelId ? 'Refuelling updated!' : (rec.resetBaseline ? 'Logged as new baseline!' : 'Refuelling logged!'), 'success');
      });

      btnDel?.addEventListener('click', async () => {
        if (!editFuelId) return;
        const targetId = editFuelId;
        const ok = await showAppConfirm({
          title: 'Delete Refuelling?',
          message: 'Remove this fuel log entry?',
          confirmText: 'Yes, Delete',
          cancelText: 'Cancel',
          isDanger: true,
          icon: 'fa-trash-can'
        });
        if (!ok) return;
        const finalizeFuelDel = () => {
          fuelData.entries = fuelData.entries.filter(x => x.id !== targetId);
          saveFuel(true);
          renderFuel();
          showToast('Refuelling deleted.', 'info');
        };
        closeFuelModal();
        const cardEl = grid.querySelector(`.fuel-card[data-fuel-id="${CSS.escape(String(targetId))}"]`);
        if (cardEl && typeof hcReducedMotion === 'function' && !hcReducedMotion()) {
          cardEl.style.maxHeight = `${cardEl.offsetHeight}px`;
          cardEl.classList.add('hc-collapsing');
          setTimeout(finalizeFuelDel, 270);
        } else {
          finalizeFuelDel();
        }
      });

      // Horizontal touch swipe-to-delete with velocity tilt on Fuel Log cards
      let fSwCard = null, fSwStartX = 0, fSwStartY = 0, fSwDx = 0, fSwLocked = null;
      grid.addEventListener('touchstart', (e) => {
        if (!e.touches || e.touches.length !== 1) return;
        const card = e.target.closest('.fuel-card[data-fuel-id]');
        if (!card) return;
        fSwCard = card; fSwStartX = e.touches[0].clientX; fSwStartY = e.touches[0].clientY; fSwDx = 0; fSwLocked = null;
      }, { passive: true });
      grid.addEventListener('touchmove', (e) => {
        if (!fSwCard || !e.touches || e.touches.length !== 1) return;
        const dx = e.touches[0].clientX - fSwStartX;
        const dy = e.touches[0].clientY - fSwStartY;
        if (fSwLocked === null) {
          if (Math.abs(dy) > 10 && Math.abs(dy) >= Math.abs(dx)) { fSwLocked = 'v'; fSwCard = null; return; }
          if (dx < -14 && Math.abs(dx) > Math.abs(dy) * 1.4) { fSwLocked = 'h'; fSwCard.classList.add('hc-swiping'); }
        }
        if (fSwLocked === 'h') {
          fSwDx = Math.min(0, Math.max(-110, dx));
          const tilt = (fSwDx / 110) * -1.5;
          fSwCard.style.transform = `translate3d(${fSwDx}px, 0, 0) rotate(${tilt.toFixed(2)}deg)`;
          fSwCard.style.backgroundColor = `rgba(239, 68, 68, ${(Math.min(1, Math.abs(fSwDx) / 80) * 0.22).toFixed(3)})`;
        }
      }, { passive: true });
      const endFuelSwipe = async () => {
        if (!fSwCard) return;
        const card = fSwCard, finalDx = fSwDx;
        fSwCard = null; fSwDx = 0;
        if (fSwLocked === 'h') {
          card.classList.remove('hc-swiping');
          card.style.transform = '';
          card.style.backgroundColor = '';
          if (finalDx <= -78) {
            const delId = card.dataset.fuelId;
            const ok = await showAppConfirm({
              title: 'Delete Refuelling?',
              message: 'Remove this fuel log entry?',
              confirmText: 'Yes, Delete',
              cancelText: 'Cancel',
              isDanger: true,
              icon: 'fa-trash-can'
            });
            if (ok && delId) {
              card.style.maxHeight = `${card.offsetHeight}px`;
              card.classList.add('hc-collapsing');
              setTimeout(() => {
                fuelData.entries = fuelData.entries.filter(x => x.id !== delId);
                saveFuel(true);
                renderFuel();
                showToast('Refuelling deleted.', 'info');
              }, 260);
            }
          }
        }
        fSwLocked = null;
      };
      grid.addEventListener('touchend', endFuelSwipe, { passive: true });
      grid.addEventListener('touchcancel', endFuelSwipe, { passive: true });

      // Rightmost Fuel Theme Toggle (tap = dark/light, hold 500ms = switch/add vehicle)
      const vehModal = document.getElementById('modal-fuel-vehicles');
      const vehListEl = document.getElementById('fuel-veh-list');
      const vehAddForm = document.getElementById('form-fuel-add-veh');
      const vehNameInp = document.getElementById('fuel-veh-name-input');
      const vehTankInp = document.getElementById('fuel-veh-tank-input');
      const vehBarsInp = document.getElementById('fuel-veh-bars-input');
      let selectedVehIcon = '🚗';

      const renderFuelVehiclesList = () => {
        if (!vehListEl) return;
        const activeId = fuelData.activeVehicleId || 'avanza_2016';
        const list = (Array.isArray(fuelData.vehicles) && fuelData.vehicles.length) ? fuelData.vehicles : DEFAULT_VEHICLES;
        vehListEl.innerHTML = list.map(v => {
          const count = (fuelData.entries || []).filter(e => (e.vehicleId || 'avanza_2016') === v.id).length;
          const isAct = v.id === activeId;
          const tankL = Number(v.tankL) || TANK_CAPACITY_L;
          const bars = Number(v.bars) || TOTAL_BARS;
          return `
            <div class="fuel-veh-row${isAct ? ' is-active' : ''}" data-select-veh="${escapeHtml(v.id)}">
              <div class="fuel-veh-info">
                <span style="font-size: 1.25rem;">${escapeHtml(v.icon || '🚗')}</span>
                <div style="min-width: 0;">
                  <div class="fuel-veh-name">${escapeHtml(v.name)}</div>
                </div>
              </div>
              <div style="display: flex; align-items: center; gap: 0.35rem;">
                ${isAct ? '<span class="fuel-pill">Active</span>' : ''}
                ${v.id !== 'avanza_2016' ? `<button type="button" class="fuel-veh-del" data-del-veh="${escapeHtml(v.id)}" title="Delete vehicle"><i class="fa-solid fa-trash-can"></i></button>` : ''}
              </div>
            </div>
          `;
        }).join('');
      };

      const openFuelVehiclesModal = () => {
        renderFuelVehiclesList();
        vehModal?.classList.add('is-active');
      };
      const closeFuelVehiclesModal = () => {
        vehModal?.classList.remove('is-active');
      };

      document.getElementById('btn-close-fuel-veh-modal')?.addEventListener('click', closeFuelVehiclesModal);
      document.getElementById('fuel-veh-icon-chips')?.addEventListener('click', (e) => {
        const chip = e.target.closest('[data-vicon]');
        if (!chip) return;
        selectedVehIcon = chip.dataset.vicon;
        document.querySelectorAll('#fuel-veh-icon-chips .fuel-chip').forEach(c => {
          c.style.borderColor = c === chip ? 'var(--accent-primary)' : '';
          c.style.color = c === chip ? 'var(--accent-primary)' : '';
        });
      });

      vehListEl?.addEventListener('click', async (e) => {
        const delBtn = e.target.closest('[data-del-veh]');
        if (delBtn) {
          e.stopPropagation();
          const delId = delBtn.dataset.delVeh;
          const target = (fuelData.vehicles || []).find(v => v.id === delId);
          if (!target) return;
          const ok = await showAppConfirm({
            title: 'Delete Vehicle?',
            message: `Delete <strong>${escapeHtml(target.name)}</strong> and its fuel logs?`,
            confirmText: 'Yes, Delete',
            cancelText: 'Cancel',
            isDanger: true,
            icon: 'fa-trash-can'
          });
          if (!ok) return;
          fuelData.vehicles = (fuelData.vehicles || []).filter(v => v.id !== delId);
          fuelData.entries = (fuelData.entries || []).filter(x => x.vehicleId !== delId);
          if (fuelData.activeVehicleId === delId) fuelData.activeVehicleId = (fuelData.vehicles[0]?.id) || 'avanza_2016';
          saveFuel(true);
          renderFuelVehiclesList();
          renderFuel();
          showToast(`Deleted ${target.name}.`, 'info');
          return;
        }
        const row = e.target.closest('[data-select-veh]');
        if (!row) return;
        fuelData.activeVehicleId = row.dataset.selectVeh;
        saveFuel(true);
        renderFuel();
        closeFuelVehiclesModal();
        showToast(`Switched to ${getActiveVehicle().name}`, 'info');
      });

      vehAddForm?.addEventListener('submit', (e) => {
        e.preventDefault();
        const name = (vehNameInp?.value || '').trim();
        const tankL = parseFloat(vehTankInp?.value) || 45;
        const bars = Math.max(2, Math.min(16, parseInt(vehBarsInp?.value, 10) || 8));
        if (!name) return;
        const id = 'veh_' + Date.now() + '_' + Math.random().toString(36).slice(2, 5);
        if (!Array.isArray(fuelData.vehicles)) fuelData.vehicles = [...DEFAULT_VEHICLES];
        fuelData.vehicles.push({ id, name, icon: selectedVehIcon || '🚗', tankL, bars });
        fuelData.activeVehicleId = id;
        saveFuel(true);
        if (vehNameInp) vehNameInp.value = '';
        renderFuel();
        closeFuelVehiclesModal();
        showToast(`Added ${name}!`, 'success');
      });

      const fuelThemeBtn = document.getElementById('btn-fuel-theme');
      if (fuelThemeBtn) {
        let fHoldTimer = null;
        let fHoldTriggered = false;
        let fStartX = 0;
        let fStartY = 0;
        const cancelFuelHold = () => {
          if (fHoldTimer) { clearTimeout(fHoldTimer); fHoldTimer = null; }
          fuelThemeBtn.classList.remove('is-holding-theme');
        };
        fuelThemeBtn.addEventListener('pointerdown', (e) => {
          if (e.button !== undefined && e.button !== 0) return;
          fHoldTriggered = false;
          fStartX = e.clientX;
          fStartY = e.clientY;
          fuelThemeBtn.classList.add('is-holding-theme');
          fHoldTimer = setTimeout(() => {
            fHoldTriggered = true;
            cancelFuelHold();
            try { if (navigator.vibrate) navigator.vibrate(50); } catch (_) {}
            openFuelVehiclesModal();
          }, 500);
        });
        fuelThemeBtn.addEventListener('pointermove', (e) => {
          if (!fHoldTimer) return;
          if (Math.hypot(e.clientX - fStartX, e.clientY - fStartY) > 10) cancelFuelHold();
        });
        fuelThemeBtn.addEventListener('pointerup', cancelFuelHold);
        fuelThemeBtn.addEventListener('pointercancel', cancelFuelHold);
        fuelThemeBtn.addEventListener('pointerleave', cancelFuelHold);
        fuelThemeBtn.addEventListener('contextmenu', (e) => { if (fHoldTriggered) e.preventDefault(); });
        fuelThemeBtn.addEventListener('click', (e) => {
          if (fHoldTriggered) {
            fHoldTriggered = false;
            e.preventDefault();
            e.stopPropagation();
            return;
          }
          cancelFuelHold();
          const currentTheme = document.documentElement.getAttribute('data-theme') || getSystemTheme();
          const nextTheme = currentTheme === 'dark' ? 'light' : 'dark';
          hcRunDarkModeWipe(fuelThemeBtn, () => {
            updateThemeUI(nextTheme, true);
            hcCrossfadeIcon(document.getElementById('fuel-theme-icon'));
          });
        });
      }

      function setFuelMode(on) {
        on = Boolean(on);
        if (on && typeof window.setLedMode === 'function' && document.body.classList.contains('is-led-mode')) window.setLedMode(false);
        if (on && typeof window.setUsageMode === 'function' && document.body.classList.contains('is-usage-mode')) window.setUsageMode(false);
        document.body.classList.toggle('is-fuel-mode', on);
        if (btnFuel) btnFuel.hidden = on;
        const otherActive = document.body.classList.contains('is-led-mode') || document.body.classList.contains('is-usage-mode');
        if (btnFinance) btnFinance.hidden = !on && !otherActive;
        if (btnLed) btnLed.hidden = document.body.classList.contains('is-led-mode');
        if (btnUsage) btnUsage.hidden = document.body.classList.contains('is-usage-mode');
        if (triggerEmoji && !otherActive) {
          triggerEmoji.textContent = on ? '⛽' : '💵';
        }
        try {
          const hash = on ? '#fuel' : (document.body.classList.contains('is-led-mode') ? '#led' : (document.body.classList.contains('is-usage-mode') ? '#usage' : location.pathname + location.search));
          history.replaceState(null, '', hash);
        } catch (_) {}
        if (typeof window.closeBrandNavPopup === 'function') window.closeBrandNavPopup();
        if (on) renderFuel();
      }
      window.setFuelMode = setFuelMode;
      window.renderFuelView = renderFuel;
      if (btnFuel) btnFuel.addEventListener('click', (e) => { e.stopPropagation(); setFuelMode(true); });
      if (btnFinance) btnFinance.addEventListener('click', () => { if (document.body.classList.contains('is-fuel-mode')) setFuelMode(false); });

      if (location.hash === '#fuel') setFuelMode(true);
    }

    // ==========================================================================
    // ==========================================================================
    // FIREBASE REALTIME CLOUD SYNC & MULTI-PROFILE REALTIME BINDING
    // ==========================================================================
    function syncProfilesToCloud() {
      if (!firebaseDb) return;
      try {
        firebaseDb.ref('tip_grade_calculator/jeycub_finance_profiles_list').set(userProfiles);
      } catch (e) {}
    }

    function bindFirebaseListener() {
      if (!firebaseDb) return;

      // Reset cloud-sync state for the new profile before binding
      hasReceivedInitialCloudData = false;
      isCloudUpdating = false;
      lastKnownCloudUpdatedAt = 0;
      loadLastSyncedCloudBase();

      if (currentFirebaseRef) {
        try { currentFirebaseRef.off(); } catch (_) {}
      }

      const path = getFirebaseProfilePath(activeUser);
      currentFirebaseRef = firebaseDb.ref(path);
      currentFirebaseRef.on('value', snapshot => {
        const remote = snapshot.val();
        const wasInitial = !hasReceivedInitialCloudData;
        hasReceivedInitialCloudData = true;

        if (pendingLocalSaveBeforeCloudInit) {
          pendingLocalSaveBeforeCloudInit = false;
          saveToCloud(true);
          return;
        }

        if (!remote) {
          // Seed cloud if local already has data
          if (expenses.length > 0 || Object.values(wallets).some(v => Number(v) > 0)) {
            saveToCloud();
          }
          return;
        }

        const remoteVersion = Number(remote.syncVersion) || 0;
        const remoteUpdatedAt = Number(remote.updatedAt) || 0;
        if (remoteVersion >= SYNC_VERSION) {
          cloudHasSeenV3 = true;
        }

        // Ignore echoes from own client
        if (remote.lastSender === clientId) {
          if (remoteUpdatedAt > lastKnownCloudUpdatedAt) {
            lastKnownCloudUpdatedAt = remoteUpdatedAt;
          }
          return;
        }

        // Block outdated cached tabs/devices (pre-v3) from reverting v3 cloud state (e.g. legacy Benedict heals)
        if (!wasInitial && cloudHasSeenV3 && remoteVersion < SYNC_VERSION) {
          console.warn('[JeyCub Sync] Blocked legacy overwrite from outdated client:', remote.lastSender);
          jeycubDebugLog('cloud_blocked_legacy', { sender: remote.lastSender, ver: remoteVersion }, true);
          const nowTs = Date.now();
          if (!hasPendingLocalSave && nowTs - lastLegacyHealBackAt > 1500) {
            lastLegacyHealBackAt = nowTs;
            saveToCloud(true);
          }
          if (nowTs - lastLegacyBlockToastAt > 15000 && typeof showToast === 'function') {
            lastLegacyBlockToastAt = nowTs;
            showToast('Blocked an outdated tab/device from reverting changes — please refresh your other open tabs.', 'info');
          }
          return;
        }

        // Never let a delayed remote snapshot clobber an in-flight or just-completed local save
        if (hasPendingLocalSave || (Date.now() - lastLocalSaveAt < 3000)) {
          return;
        }

        // Reject out-of-order older v3 snapshots
        if (!wasInitial && remoteVersion >= SYNC_VERSION && remoteUpdatedAt > 0 && remoteUpdatedAt < lastKnownCloudUpdatedAt) {
          return;
        }

        if (remoteUpdatedAt > lastKnownCloudUpdatedAt) {
          lastKnownCloudUpdatedAt = remoteUpdatedAt;
        }

        isCloudUpdating = true;
        try {
          if (remoteVersion >= SYNC_VERSION) {
            setLastSyncedCloudBase(remote);
          }
          if (Array.isArray(remote.expenses)) {
            expenses = remote.expenses;
            expenses.forEach(item => {
              if (item.isProjected) {
                item.wasProjected = true;
              }
            });
          }
          if (remote.wallets && typeof remote.wallets === 'object') {
            wallets = { ...DEFAULT_WALLETS, ...remote.wallets };
          }
          if (remote.settings && typeof remote.settings === 'object') {
            settings = { ...DEFAULT_SETTINGS, ...remote.settings };
          }

          // Heals for JeyCub default profile
          let needsCloudHeal = false;
          if (activeUser === 'JeyCub') {

            expenses.forEach(e => {
              if (!e.isProjected && e.type === 'income' && ((e.title || '').trim().toLowerCase() === 'baon') && e.wallet === 'cash' && e.date && e.date.startsWith('2026-11-22')) {
                e.date = '2026-12-01T08:00:00+08:00';
                e.wasProjected = true;
                e.wasProjectedBaon = true;
                e.convertedFromProjected = true;
                needsCloudHeal = true;
              }
            });

            const seenBaonDaysCloud = new Set();
            const duplicatesToRemoveCloud = [];
            expenses.forEach(e => {
              if (!e.isProjected && e.type === 'income' && ((e.title || '').trim().toLowerCase() === 'baon') && e.wallet === 'cash' && e.date) {
                const dayKey = e.date.slice(0, 10);
                if (seenBaonDaysCloud.has(dayKey)) {
                  duplicatesToRemoveCloud.push(e);
                } else {
                  seenBaonDaysCloud.add(dayKey);
                }
              }
            });
            if (duplicatesToRemoveCloud.length > 0) {
              const dupIds = new Set(duplicatesToRemoveCloud.map(d => d.id));
              expenses = expenses.filter(e => !dupIds.has(e.id));
              const refundAmt = 1000 * duplicatesToRemoveCloud.length;
              wallets.cash = Math.max(0, (Number(wallets.cash) || 0) - refundAmt);
              needsCloudHeal = true;
            }

            if ((Number(wallets.cash) || 0) < 0) {
              wallets.cash = 0;
              needsCloudHeal = true;
            }
          }

          syncUtangWalletBalance();
          jeycubDebugLog('cloud_recv', {
            init: wasInitial,
            sender: remote.lastSender || null,
            ver: remoteVersion,
            ts: remoteUpdatedAt,
            nExp: expenses.length,
            utang: wallets.utang,
            gcash: wallets.gcash
          });
          saveStorage(false);
          render();

          if (needsCloudHeal) {
            saveToCloud();
          }
        } catch (err) {
          console.error('Error applying cloud sync:', err);
        } finally {
          isCloudUpdating = false;
        }
      }, err => {
        console.warn('Firebase sync listener error:', err);
      });
    }

    function initFirebase() {
      if (typeof firebase === 'undefined') {
        if (firebaseInitAttempts++ < 30) {
          setTimeout(initFirebase, 250);
        }
        return;
      }
      try {
        const config = {
          databaseURL: "https://jeycub-stardew-farm-calendar-default-rtdb.firebaseio.com/"
        };
        if (!firebase.apps.length) {
          firebase.initializeApp(config);
        }
        firebaseDb = firebase.database();
        if (typeof window.bindUsageFirebaseSync === 'function') window.bindUsageFirebaseSync();
        if (typeof window.bindLedFirebaseSync === 'function') window.bindLedFirebaseSync();
        if (typeof window.bindFuelFirebaseSync === 'function') window.bindFuelFirebaseSync();
        jeycubDebugLog('app_init', { user: activeUser, ver: SYNC_VERSION, utang: wallets.utang }, true);

        // Listen for profiles list in cloud
        firebaseDb.ref('tip_grade_calculator/jeycub_finance_profiles_list').on('value', snapshot => {
          const cloudProfiles = snapshot.val();
          if (Array.isArray(cloudProfiles) && cloudProfiles.length > 0) {
            const set = new Set([...userProfiles, ...cloudProfiles]);
            userProfiles = Array.from(set);
            localStorage.setItem(STORAGE_KEY_PROFILES, JSON.stringify(userProfiles));
            renderProfileModalList();
          }
        });

        // Listen for passwords in cloud
        firebaseDb.ref('tip_grade_calculator/jeycub_passwords__global').on('value', snapshot => {
          const cloudPasswords = snapshot.val();
          if (cloudPasswords && typeof cloudPasswords === 'object') {
            profilePasswords = { ...profilePasswords, ...cloudPasswords };
            localStorage.setItem(STORAGE_KEY_PASSWORDS, JSON.stringify(profilePasswords));
            renderProfileModalList();
          }
        });

        bindFirebaseListener();
      } catch (err) {
        console.warn('Firebase init error:', err);
      }
    }


    // ==========================================================================
    // PROFILE SWITCHER & LOCK SYSTEM CONTROLLERS (Grades Calcu Replica)
    // ==========================================================================
    function renderProfileModalList() {
      const listEl = document.getElementById('profile-modal-list');
      if (!listEl) return;

      listEl.innerHTML = '';
      const selectableProfiles = [...userProfiles];

      if (selectableProfiles.length === 0) {
        selectableProfiles.push('JeyCub');
      }

      // Sort profiles:
      // 1. Most recently accessed timestamp descending
      // 2. Alphabetical fallback
      selectableProfiles.sort((a, b) => {
        const aTime = getProfileLastAccessed(a) || 0;
        const bTime = getProfileLastAccessed(b) || 0;
        if (aTime !== bTime) {
          return bTime - aTime;
        }
        return a.localeCompare(b);
      });

      selectableProfiles.forEach(p => {
        const isLocked = Boolean(getProfilePassword(p));
        const isActive = (p === activeUser);
        const lastAccessedTs = getProfileLastAccessed(p);
        const lastAccessedHtml = formatLastAccessed(lastAccessedTs);

        const row = document.createElement('div');
        row.className = `profile-modal-row ${isActive ? 'is-active' : ''}`;
        row.title = isActive ? `Profile '${p}' is currently active (Hold to rename)` : `Click to load profile '${p}' (Hold to rename)`;
        row.innerHTML = `
          <div class="col-name" style="cursor: pointer;">
            <div class="profile-name-text" title="${isLocked ? `Profile '${p}' is locked. Click to load.` : `Click to load. Hold to rename profile '${p}'.`}">
              <span class="profile-name-val">${p}</span>
              ${isActive ? '<span class="profile-badge-active">ACTIVE</span>' : ''}
              ${!isLocked ? `
              <span class="profile-name-edit-icon" title="Hold to rename">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                  <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/>
                  <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>
                </svg>
              </span>` : ''}
            </div>
          </div>
          <div class="col-accessed" style="cursor: pointer;">
            ${lastAccessedHtml}
          </div>
          <div class="col-actions">
            <button type="button" class="profile-modal-item-lock ${isLocked ? 'is-locked' : 'is-unlocked'}" style="width: 26px; height: 26px; min-width: 26px; min-height: 26px; padding: 0;" title="${isLocked ? `Profile '${p}' is locked. Click to manage/unlock.` : `Profile '${p}' is not locked. Click to lock with password.`}">
              ${isLocked ? `
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                <rect x="3" y="11" width="18" height="11" rx="2" ry="2"/>
                <path d="M7 11V7a5 5 0 0 1 10 0v4"/>
              </svg>` : `
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                <rect x="3" y="11" width="18" height="11" rx="2" ry="2"/>
                <path d="M7 11V7a5 5 0 0 1 10 0"/>
              </svg>`}
            </button>
            <button type="button" class="profile-modal-item-delete" style="width: 26px; height: 26px; min-width: 26px; min-height: 26px; padding: 0;" title="Delete profile '${p}'">
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="var(--color-error)" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M3 6h18"/><path d="M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6"/><path d="M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/>
              </svg>
            </button>
          </div>
        `;

        const lockItemBtn = row.querySelector('.profile-modal-item-lock');
        if (lockItemBtn) {
          lockItemBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            if (isLocked) {
              if (p === activeUser) {
                closeProfilePromptModal();
                openLockModal();
              } else {
                selectProfileFromModal(p);
              }
            } else {
              if (p === activeUser) {
                closeProfilePromptModal();
                openLockModal();
              } else {
                closeProfilePromptModal();
                switchProfileWithAuth(p);
                setTimeout(() => {
                  openLockModal();
                }, 150);
              }
            }
          });
        }

        // Hold to rename profile row (~500ms)
        let holdTimer = null;
        let isHoldTriggered = false;
        let startX = 0;
        let startY = 0;

        function cancelHold() {
          if (holdTimer) {
            clearTimeout(holdTimer);
            holdTimer = null;
          }
          row.classList.remove('is-holding');
        }

        function onPointerDown(e) {
          if (e.button !== undefined && e.button !== 0) return;
          if (e.target.closest('.profile-modal-item-lock') || e.target.closest('.profile-modal-item-delete')) {
            return;
          }
          isHoldTriggered = false;
          startX = e.clientX;
          startY = e.clientY;
          row.classList.add('is-holding');

          holdTimer = setTimeout(() => {
            isHoldTriggered = true;
            cancelHold();
            try {
              if (navigator.vibrate) navigator.vibrate(50);
            } catch (_) {}
            handleRenameProfile(p);
          }, 500);
        }

        function onPointerMove(e) {
          if (!holdTimer) return;
          const dist = Math.hypot(e.clientX - startX, e.clientY - startY);
          if (dist > 8) {
            cancelHold();
          }
        }

        row.addEventListener('pointerdown', onPointerDown);
        row.addEventListener('pointermove', onPointerMove);
        row.addEventListener('pointerup', cancelHold);
        row.addEventListener('pointercancel', cancelHold);
        row.addEventListener('pointerleave', cancelHold);
        row.addEventListener('contextmenu', (e) => {
          if (isHoldTriggered) e.preventDefault();
        });

        row.addEventListener('click', (e) => {
          if (isHoldTriggered) {
            isHoldTriggered = false;
            e.preventDefault();
            e.stopPropagation();
            return;
          }
          selectProfileFromModal(p);
        });

        const deleteBtn = row.querySelector('.profile-modal-item-delete');
        if (deleteBtn) {
          deleteBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            handleDeleteProfile(p);
          });
        }

        listEl.appendChild(row);
      });
    }

    function openProfilePromptModal() {
      const modal = document.getElementById('profile-prompt-modal');
      if (!modal) return;

      renderProfileModalList();
      modal.style.display = 'flex';
      setTimeout(() => {
        modal.classList.add('open');
        const isTouchMobile = window.innerWidth <= 768 || ('ontouchstart' in window) || /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
        if (!isTouchMobile) {
          const input = document.getElementById('modal-new-profile-input');
          if (input) {
            input.focus();
            input.select();
          }
        }
      }, 60);
    }

    function closeProfilePromptModal() {
      const modal = document.getElementById('profile-prompt-modal');
      if (!modal) return;
      modal.classList.remove('open');
      setTimeout(() => {
        modal.style.display = 'none';
      }, 250);
    }

    function selectProfileFromModal(username) {
      if (!username) return;
      closeProfilePromptModal();
      switchProfileWithAuth(username);
    }

    function switchProfileWithAuth(targetUser) {
      if (!targetUser) return;
      const cleanTarget = targetUser.trim();
      if (!cleanTarget) return;

      if (cleanTarget === activeUser) {
        return;
      }

      if (isProfileAuthenticated(cleanTarget)) {
        if (activeUser && getProfilePassword(activeUser)) {
          revokeProfileAuth(activeUser);
        }
        executeProfileSwitch(cleanTarget);
      } else {
        promptProfilePassword(cleanTarget, () => {
          if (activeUser && getProfilePassword(activeUser)) {
            revokeProfileAuth(activeUser);
          }
          executeProfileSwitch(cleanTarget);
        });
      }
    }

    function executeProfileSwitch(targetUser) {
      saveStorage();

      const isNewProfile = !userProfiles.includes(targetUser);
      activeUser = targetUser;
      if (isNewProfile) {
        userProfiles.push(targetUser);
        localStorage.setItem(STORAGE_KEY_PROFILES, JSON.stringify(userProfiles));
        syncProfilesToCloud();
      }
      localStorage.setItem(STORAGE_KEY_ACTIVE_USER, activeUser);
      recordProfileAccess(activeUser);
      updateProfileUrl();

      pendingLocalSaveBeforeCloudInit = false;
      cloudHasSeenV3 = false;
      loadStorage(activeUser);
      syncProjectedBaonToTarget();
      render();
      bindFirebaseListener();
      renderProfileModalList();
      showToast(`Switched to profile: ${targetUser}`, 'info');
    }

    async function handleRenameProfile(p) {
      if (!p) return;
      if (getProfilePassword(p) && !isProfileAuthenticated(p)) {
        showCustomAlert({
          title: 'Profile Locked',
          subtitle: 'Password protection active',
          iconBg: 'rgba(245, 158, 11, 0.15)',
          iconColor: 'var(--color-warning)',
          iconSvg: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>',
          htmlContent: `<p style="margin:0; font-size:0.85rem; color:var(--text-secondary);">Profile <strong style="color:var(--text-primary);">&quot;${p}&quot;</strong> is locked. Unlock the profile before renaming.</p>`
        });
        return;
      }

      doPromptRename(p);
    }

    async function doPromptRename(oldName) {
      const newName = await showCustomPrompt({
        title: 'Rename Profile',
        subtitle: `Enter a new username for "${oldName}"`,
        defaultValue: oldName,
        placeholder: 'Enter new username',
        confirmText: 'Save New Name',
        cancelText: 'Cancel',
        validate: (val) => {
          if (!val || !val.trim()) return 'Profile name cannot be blank.';
          const clean = val.trim();
          if (clean.toLowerCase() !== oldName.toLowerCase() && userProfiles.some(u => u.toLowerCase() === clean.toLowerCase())) {
            return `A profile named "${clean}" already exists.`;
          }
          return '';
        }
      });

      if (!newName || newName.trim() === oldName) return;
      const cleanNewName = newName.trim();
      executeRename(oldName, cleanNewName);
    }

    function executeRename(oldName, cleanNewName) {
      // 1. Local Storage Migration
      const oldExpKey = getExpensesKey(oldName);
      const newExpKey = getExpensesKey(cleanNewName);
      const oldExpData = localStorage.getItem(oldExpKey);
      if (oldExpData !== null) {
        localStorage.setItem(newExpKey, oldExpData);
        if (oldExpKey !== 'jeycub_expenses_data_v1') localStorage.removeItem(oldExpKey);
      }

      const oldWalletsKey = getWalletsKey(oldName);
      const newWalletsKey = getWalletsKey(cleanNewName);
      const oldWalletsData = localStorage.getItem(oldWalletsKey);
      if (oldWalletsData !== null) {
        localStorage.setItem(newWalletsKey, oldWalletsData);
        if (oldWalletsKey !== 'utang_tracker_wallets_v1') localStorage.removeItem(oldWalletsKey);
      }

      const oldDebtsKey = getDebtsKey(oldName);
      const newDebtsKey = getDebtsKey(cleanNewName);
      const oldDebtsData = localStorage.getItem(oldDebtsKey);
      if (oldDebtsData !== null) {
        localStorage.setItem(newDebtsKey, oldDebtsData);
        if (oldDebtsKey !== 'utang_tracker_data_v1') localStorage.removeItem(oldDebtsKey);
      }

      const oldSettingsKey = getSettingsKey(oldName);
      const newSettingsKey = getSettingsKey(cleanNewName);
      const oldSettingsData = localStorage.getItem(oldSettingsKey);
      if (oldSettingsData !== null) {
        localStorage.setItem(newSettingsKey, oldSettingsData);
        if (oldSettingsKey !== 'utang_tracker_settings_v1') localStorage.removeItem(oldSettingsKey);
      }

      const oldProjKey = getProjectedModeKey(oldName);
      const newProjKey = getProjectedModeKey(cleanNewName);
      const oldProjData = localStorage.getItem(oldProjKey);
      if (oldProjData !== null) {
        localStorage.setItem(newProjKey, oldProjData);
        if (oldProjKey !== 'jeycub_projected_mode') localStorage.removeItem(oldProjKey);
      }

      // Password migration
      if (profilePasswords[oldName]) {
        profilePasswords[cleanNewName] = profilePasswords[oldName];
        delete profilePasswords[oldName];
        localStorage.setItem(STORAGE_KEY_PASSWORDS, JSON.stringify(profilePasswords));
        if (firebaseDb) {
          const oldSafe = oldName.replace(/[.#$\[\]]/g, '_');
          const newSafe = cleanNewName.replace(/[.#$\[\]]/g, '_');
          firebaseDb.ref(`tip_grade_calculator/jeycub_passwords__global/${newSafe}`).set(profilePasswords[cleanNewName]);
          firebaseDb.ref(`tip_grade_calculator/jeycub_passwords__global/${oldSafe}`).remove();
        }
      }

      // Update userProfiles list
      userProfiles = userProfiles.map(u => u === oldName ? cleanNewName : u);
      localStorage.setItem(STORAGE_KEY_PROFILES, JSON.stringify(userProfiles));
      syncProfilesToCloud();

      // If active profile was renamed
      if (activeUser === oldName) {
        activeUser = cleanNewName;
        localStorage.setItem(STORAGE_KEY_ACTIVE_USER, activeUser);
        updateProfileUrl();
        saveStorage(true);
      }

      renderProfileModalList();
      showToast(`Profile renamed to "${cleanNewName}"`, 'success');
    }

    async function handleDeleteProfile(p) {
      if (!p) return;
      if (userProfiles.length <= 1) {
        showCustomAlert({
          title: 'Cannot Delete',
          subtitle: 'Only remaining profile',
          iconBg: 'rgba(245, 158, 11, 0.15)',
          iconColor: 'var(--color-warning)',
          htmlContent: '<p style="margin:0; font-size:0.85rem; color:var(--text-secondary);">Cannot delete the only remaining profile in the list.</p>'
        });
        return;
      }

      if (getProfilePassword(p) && !isProfileAuthenticated(p)) {
        showCustomAlert({
          title: 'Profile Locked',
          subtitle: 'Password protection active',
          iconBg: 'rgba(245, 158, 11, 0.15)',
          iconColor: 'var(--color-warning)',
          iconSvg: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="11" width="18" height="11" rx="2" ry="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>',
          htmlContent: `<p style="margin:0; font-size:0.85rem; color:var(--text-secondary);">Profile <strong style="color:var(--text-primary);">&quot;${p}&quot;</strong> is locked. Click the padlock icon to unlock before deleting.</p>`
        });
        return;
      }

      const shouldDelete = await showCustomConfirm({
        title: 'Delete Profile?',
        subtitle: 'This action cannot be undone',
        iconBg: 'rgba(239, 68, 68, 0.15)',
        iconColor: 'var(--color-error)',
        iconSvg: '<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18m-2 0v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6m3 0V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"></path></svg>',
        htmlContent: `<p style="margin:0; font-size:0.85rem; color:var(--text-secondary);">Delete profile <strong style="color:var(--text-primary);">&quot;${p}&quot;</strong> and all of its transactions, wallets, and settings?</p>`,
        confirmText: 'Delete Profile',
        cancelText: 'Cancel',
        confirmClass: 'btn-confirm-danger'
      });

      if (!shouldDelete) return;

      // Clean storage keys
      localStorage.removeItem(getExpensesKey(p));
      localStorage.removeItem(getWalletsKey(p));
      localStorage.removeItem(getDebtsKey(p));
      localStorage.removeItem(getSettingsKey(p));
      localStorage.removeItem(getProjectedModeKey(p));

      delete profilePasswords[p];
      localStorage.setItem(STORAGE_KEY_PASSWORDS, JSON.stringify(profilePasswords));
      if (firebaseDb) {
        const safeP = p.replace(/[.#$\[\]]/g, '_');
        firebaseDb.ref(`tip_grade_calculator/jeycub_passwords__global/${safeP}`).remove();
        if (p !== 'JeyCub') {
          firebaseDb.ref(`tip_grade_calculator/jeycub_finance_profiles/${safeP}`).remove();
        }
      }

      userProfiles = userProfiles.filter(u => u !== p);
      localStorage.setItem(STORAGE_KEY_PROFILES, JSON.stringify(userProfiles));
      syncProfilesToCloud();

      if (activeUser === p) {
        activeUser = userProfiles[0] || 'JeyCub';
        localStorage.setItem(STORAGE_KEY_ACTIVE_USER, activeUser);
        updateProfileUrl();
        pendingLocalSaveBeforeCloudInit = false;
        cloudHasSeenV3 = false;
        loadStorage(activeUser);
        syncProjectedBaonToTarget();
        render();
        bindFirebaseListener();
      }

      renderProfileModalList();
      showToast(`Profile "${p}" deleted.`, 'info');
    }

    // Lock Modal Controllers
    let standardLockPrimaryHandler = null;
    let standardLockSecondaryHandler = null;

    function attachStandardLockModalHandlers() {
      const primaryBtn = document.getElementById('btn-lock-modal-primary');
      const secondaryBtn = document.getElementById('btn-lock-modal-secondary');
      const input = document.getElementById('lock-password-input');
      const errorEl = document.getElementById('lock-modal-error');

      standardLockPrimaryHandler = () => {
        const val = input ? input.value.trim() : '';
        if (!val) {
          if (errorEl) {
            errorEl.textContent = 'Password cannot be blank.';
            errorEl.style.display = 'block';
          }
          return;
        }

        profilePasswords[activeUser] = val;
        localStorage.setItem(STORAGE_KEY_PASSWORDS, JSON.stringify(profilePasswords));
        markProfileUnlocked(activeUser);

        if (firebaseDb) {
          const safeUser = activeUser.replace(/[.#$\[\]]/g, '_');
          firebaseDb.ref(`tip_grade_calculator/jeycub_passwords__global/${safeUser}`).set(val);
        }

        closeLockModal();
        renderProfileModalList();
        showToast(`Profile "${activeUser}" locked with password.`, 'success');
      };

      standardLockSecondaryHandler = () => {
        delete profilePasswords[activeUser];
        localStorage.setItem(STORAGE_KEY_PASSWORDS, JSON.stringify(profilePasswords));

        if (firebaseDb) {
          const safeUser = activeUser.replace(/[.#$\[\]]/g, '_');
          firebaseDb.ref(`tip_grade_calculator/jeycub_passwords__global/${safeUser}`).remove();
        }

        closeLockModal();
        renderProfileModalList();
        showToast(`Password lock removed from "${activeUser}".`, 'info');
      };

      if (primaryBtn) primaryBtn.addEventListener('click', standardLockPrimaryHandler);
      if (secondaryBtn) secondaryBtn.addEventListener('click', standardLockSecondaryHandler);
    }

    function detachStandardLockModalHandlers() {
      const primaryBtn = document.getElementById('btn-lock-modal-primary');
      const secondaryBtn = document.getElementById('btn-lock-modal-secondary');
      if (primaryBtn && standardLockPrimaryHandler) {
        primaryBtn.removeEventListener('click', standardLockPrimaryHandler);
      }
      if (secondaryBtn && standardLockSecondaryHandler) {
        secondaryBtn.removeEventListener('click', standardLockSecondaryHandler);
      }
    }

    function openLockModal() {
      const modal = document.getElementById('profile-lock-modal');
      if (!modal || !activeUser) return;

      detachStandardLockModalHandlers();
      attachStandardLockModalHandlers();

      const currentPassword = getProfilePassword(activeUser);
      const errorEl = document.getElementById('lock-modal-error');
      const titleEl = document.getElementById('lock-modal-title');
      const subtitleEl = document.getElementById('lock-modal-subtitle');
      const input = document.getElementById('lock-password-input');
      const primaryBtn = document.getElementById('btn-lock-modal-primary');
      const secondaryBtn = document.getElementById('btn-lock-modal-secondary');

      if (errorEl) {
        errorEl.style.display = 'none';
        errorEl.textContent = '';
      }

      if (currentPassword) {
        if (titleEl) titleEl.textContent = `Password Lock (${activeUser})`;
        if (subtitleEl) {
          subtitleEl.textContent = 'Change password or remove lock.';
          subtitleEl.style.display = 'block';
        }
        if (input) {
          input.value = currentPassword;
          input.placeholder = 'Enter new password';
        }
        if (primaryBtn) {
          primaryBtn.textContent = 'Save Password';
        }
        if (secondaryBtn) {
          secondaryBtn.style.display = 'inline-flex';
          secondaryBtn.textContent = 'Remove Lock';
          secondaryBtn.style.color = 'var(--color-error)';
          secondaryBtn.style.borderColor = 'rgba(239, 68, 68, 0.4)';
        }
      } else {
        if (titleEl) titleEl.textContent = `Lock Profile (${activeUser})`;
        if (subtitleEl) {
          subtitleEl.textContent = 'Set a password to protect this profile.';
          subtitleEl.style.display = 'block';
        }
        if (input) {
          input.value = '';
          input.placeholder = 'Enter password to lock (e.g. 1234)';
        }
        if (primaryBtn) {
          primaryBtn.textContent = 'Save & Lock';
        }
        if (secondaryBtn) {
          secondaryBtn.style.display = 'none';
        }
      }

      modal.style.display = 'flex';
      setTimeout(() => {
        modal.classList.add('open');
        if (input) {
          input.focus();
          input.select();
        }
      }, 10);
    }

    function closeLockModal() {
      const modal = document.getElementById('profile-lock-modal');
      if (!modal) return;
      modal.classList.remove('open');
      setTimeout(() => {
        modal.style.display = 'none';
      }, 250);
    }

    function promptProfilePassword(targetUser, onSuccess, onCancel) {
      const modal = document.getElementById('profile-lock-modal');
      if (!modal) return;

      detachStandardLockModalHandlers();

      const errorEl = document.getElementById('lock-modal-error');
      const titleEl = document.getElementById('lock-modal-title');
      const subtitleEl = document.getElementById('lock-modal-subtitle');
      const input = document.getElementById('lock-password-input');
      const primaryBtn = document.getElementById('btn-lock-modal-primary');
      const secondaryBtn = document.getElementById('btn-lock-modal-secondary');
      const closeBtn = document.getElementById('btn-close-lock-modal');

      if (errorEl) {
        errorEl.style.display = 'none';
        errorEl.textContent = '';
      }

      if (titleEl) titleEl.textContent = `Profile Locked (${targetUser})`;
      if (subtitleEl) {
        subtitleEl.textContent = 'Enter the password to access this profile.';
        subtitleEl.style.display = 'block';
      }
      if (input) {
        input.value = '';
        input.placeholder = 'Enter password';
      }
      if (primaryBtn) {
        primaryBtn.textContent = 'Unlock & Enter';
      }
      if (secondaryBtn) {
        secondaryBtn.style.display = 'inline-flex';
        secondaryBtn.textContent = 'Cancel';
        secondaryBtn.style.color = 'var(--text-muted)';
        secondaryBtn.style.borderColor = 'var(--border-color)';
      }

      const normalizePass = (p) => (p ? String(p).trim() : '');

      const submitHandler = () => {
        const entered = normalizePass(input ? input.value : '');
        const actual = normalizePass(getProfilePassword(targetUser));

        const isMatch = (candidate) => {
          if (!entered || !candidate) return false;
          return entered === candidate || entered.toLowerCase() === candidate.toLowerCase();
        };

        if (isMatch(actual)) {
          markProfileUnlocked(targetUser);
          cleanup();
          closeLockModal();
          if (typeof onSuccess === 'function') onSuccess();
          return;
        }

        // Realtime check from Firebase
        if (firebaseDb) {
          if (primaryBtn) {
            primaryBtn.disabled = true;
            primaryBtn.textContent = 'Checking...';
          }
          const safeTarget = targetUser.replace(/[.#$\[\]]/g, '_');
          firebaseDb.ref(`tip_grade_calculator/jeycub_passwords__global/${safeTarget}`).once('value')
            .then(snapshot => {
              const cloudPass = normalizePass(snapshot.val());
              if (cloudPass) {
                profilePasswords[targetUser] = cloudPass;
                localStorage.setItem(STORAGE_KEY_PASSWORDS, JSON.stringify(profilePasswords));
              }
              if (isMatch(cloudPass)) {
                markProfileUnlocked(targetUser);
                cleanup();
                closeLockModal();
                if (typeof onSuccess === 'function') onSuccess();
                return;
              }
              showPasswordError();
            })
            .catch(() => {
              showPasswordError();
            })
            .finally(() => {
              if (primaryBtn) {
                primaryBtn.disabled = false;
                primaryBtn.textContent = 'Unlock & Enter';
              }
            });
          return;
        }

        showPasswordError();
      };

      const showPasswordError = () => {
        if (errorEl) {
          errorEl.textContent = 'Incorrect password. Please try again.';
          errorEl.style.display = 'block';
        }
        if (input) {
          input.select();
          input.focus();
        }
      };

      const cancelHandler = () => {
        cleanup();
        closeLockModal();
        if (typeof onCancel === 'function') onCancel();
      };

      const keyHandler = (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          submitHandler();
        } else if (e.key === 'Escape') {
          e.preventDefault();
          cancelHandler();
        }
      };

      function cleanup() {
        primaryBtn?.removeEventListener('click', submitHandler);
        secondaryBtn?.removeEventListener('click', cancelHandler);
        closeBtn?.removeEventListener('click', cancelHandler);
        input?.removeEventListener('keydown', keyHandler);
        attachStandardLockModalHandlers();
      }

      primaryBtn?.addEventListener('click', submitHandler);
      secondaryBtn?.addEventListener('click', cancelHandler);
      closeBtn?.addEventListener('click', cancelHandler);
      input?.addEventListener('keydown', keyHandler);

      modal.style.display = 'flex';
      setTimeout(() => {
        modal.classList.add('open');
        if (input) input.focus();
      }, 10);
    }

    // Custom Dialogs: showCustomConfirm, showCustomAlert, showCustomPrompt
    function showCustomConfirm({
      title = 'Confirm',
      subtitle = '',
      iconSvg = '',
      iconBg = 'rgba(249, 115, 22, 0.15)',
      iconColor = 'var(--accent-primary)',
      htmlContent = '',
      confirmText = 'Confirm',
      cancelText = 'Cancel',
      confirmClass = 'btn-confirm-primary',
      showCancel = true
    } = {}) {
      return new Promise((resolve) => {
        const modal = document.getElementById('app-confirm-modal');
        if (!modal) {
          resolve(confirm(title + (subtitle ? '\n\n' + subtitle : '')));
          return;
        }

        const iconEl = document.getElementById('app-confirm-modal-icon');
        const titleEl = document.getElementById('app-confirm-modal-title');
        const subtitleEl = document.getElementById('app-confirm-modal-subtitle');
        const contentEl = document.getElementById('app-confirm-modal-content');
        const confirmBtn = document.getElementById('app-confirm-modal-confirm');
        const cancelBtn = document.getElementById('app-confirm-modal-cancel');
        const closeBtn = document.getElementById('app-confirm-modal-close');

        if (iconEl) {
          iconEl.style.background = iconBg;
          iconEl.style.color = iconColor;
          iconEl.innerHTML = iconSvg || `
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="12" cy="12" r="10"/>
              <line x1="12" y1="8" x2="12" y2="12"/>
              <line x1="12" y1="16" x2="12.01" y2="16"/>
            </svg>
          `;
        }

        if (titleEl) titleEl.textContent = title;
        if (subtitleEl) {
          subtitleEl.textContent = subtitle;
          subtitleEl.style.display = subtitle ? 'block' : 'none';
        }
        if (contentEl) {
          contentEl.innerHTML = htmlContent;
        }

        if (confirmBtn) {
          confirmBtn.textContent = confirmText;
          confirmBtn.className = `btn btn-sm ${confirmClass}`;
        }

        if (cancelBtn) {
          cancelBtn.textContent = cancelText;
          cancelBtn.style.display = showCancel ? 'inline-flex' : 'none';
        }

        let isDone = false;
        function finish(result) {
          if (isDone) return;
          isDone = true;
          modal.classList.remove('open');
          setTimeout(() => {
            modal.style.display = 'none';
          }, 220);
          cleanup();
          resolve(result);
        }

        function onConfirm() { finish(true); }
        function onCancel() { finish(false); }
        function onKeyDown(e) {
          if (e.key === 'Escape') {
            e.stopPropagation();
            finish(false);
          }
          if (e.key === 'Enter' && e.target.tagName !== 'TEXTAREA') {
            e.stopPropagation();
            finish(true);
          }
        }
        function onOverlayClick(e) {
          if (e.target === modal) finish(false);
        }

        function cleanup() {
          confirmBtn?.removeEventListener('click', onConfirm);
          cancelBtn?.removeEventListener('click', onCancel);
          closeBtn?.removeEventListener('click', onCancel);
          modal?.removeEventListener('click', onOverlayClick);
          document.removeEventListener('keydown', onKeyDown);
        }

        confirmBtn?.addEventListener('click', onConfirm);
        cancelBtn?.addEventListener('click', onCancel);
        closeBtn?.addEventListener('click', onCancel);
        modal?.addEventListener('click', onOverlayClick);
        document.addEventListener('keydown', onKeyDown);

        modal.style.display = 'flex';
        requestAnimationFrame(() => {
          modal.classList.add('open');
          confirmBtn?.focus();
        });
      });
    }

    function showCustomAlert({ title, subtitle, iconSvg, iconBg = 'rgba(249, 115, 22, 0.15)', iconColor = 'var(--accent-primary)', htmlContent, okText = 'OK' } = {}) {
      return showCustomConfirm({
        title,
        subtitle,
        iconSvg,
        iconBg,
        iconColor,
        htmlContent,
        confirmText: okText,
        showCancel: false
      });
    }

    function showCustomPrompt({
      title = 'Rename Profile',
      subtitle = '',
      defaultValue = '',
      placeholder = 'Enter new username',
      confirmText = 'Rename',
      cancelText = 'Cancel',
      validate = null
    } = {}) {
      return new Promise((resolve) => {
        const modal = document.getElementById('app-confirm-modal');
        if (!modal) {
          resolve(prompt(title, defaultValue));
          return;
        }

        const iconEl = document.getElementById('app-confirm-modal-icon');
        const titleEl = document.getElementById('app-confirm-modal-title');
        const subtitleEl = document.getElementById('app-confirm-modal-subtitle');
        const contentEl = document.getElementById('app-confirm-modal-content');
        const confirmBtn = document.getElementById('app-confirm-modal-confirm');
        const cancelBtn = document.getElementById('app-confirm-modal-cancel');
        const closeBtn = document.getElementById('app-confirm-modal-close');

        if (iconEl) {
          iconEl.style.background = 'rgba(249, 115, 22, 0.15)';
          iconEl.style.color = 'var(--accent-primary)';
          iconEl.innerHTML = `
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round">
              <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/>
              <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"/>
            </svg>
          `;
        }

        if (titleEl) titleEl.textContent = title;
        if (subtitleEl) {
          subtitleEl.textContent = subtitle;
          subtitleEl.style.display = subtitle ? 'block' : 'none';
        }

        if (contentEl) {
          contentEl.innerHTML = `
            <div style="display:flex; flex-direction:column; gap:0.4rem; margin-top:0.35rem;">
              <input type="text" id="custom-prompt-input" value="${defaultValue}" placeholder="${placeholder}" maxlength="25"
                style="width:100%; box-sizing:border-box; padding:0.45rem 0.65rem; font-size:0.85rem; font-family:inherit; background:var(--bg-input); border:1.5px solid var(--border-color); border-radius:var(--radius-md); color:var(--text-primary); outline:none; transition:var(--transition);" />
              <div id="custom-prompt-error" style="color:var(--color-error); font-size:0.75rem; font-weight:600; display:none;"></div>
            </div>
          `;
        }

        const input = document.getElementById('custom-prompt-input');
        const errorEl = document.getElementById('custom-prompt-error');

        if (confirmBtn) {
          confirmBtn.textContent = confirmText;
          confirmBtn.className = 'btn btn-sm btn-confirm-primary';
        }
        if (cancelBtn) {
          cancelBtn.textContent = cancelText;
          cancelBtn.style.display = 'inline-flex';
        }

        let isDone = false;
        function finish(result) {
          if (isDone) return;
          isDone = true;
          modal.classList.remove('open');
          setTimeout(() => {
            modal.style.display = 'none';
          }, 220);
          cleanup();
          resolve(result);
        }

        function onConfirm() {
          const val = input ? input.value.trim() : '';
          if (typeof validate === 'function') {
            const err = validate(val);
            if (err) {
              if (errorEl) {
                errorEl.textContent = err;
                errorEl.style.display = 'block';
              }
              input?.focus();
              return;
            }
          }
          finish(val);
        }

        function onCancel() { finish(null); }
        function onKeyDown(e) {
          if (e.key === 'Escape') {
            e.stopPropagation();
            finish(null);
          }
          if (e.key === 'Enter') {
            e.preventDefault();
            e.stopPropagation();
            onConfirm();
          }
        }
        function onOverlayClick(e) {
          if (e.target === modal) finish(null);
        }

        function cleanup() {
          confirmBtn?.removeEventListener('click', onConfirm);
          cancelBtn?.removeEventListener('click', onCancel);
          closeBtn?.removeEventListener('click', onCancel);
          modal?.removeEventListener('click', onOverlayClick);
          document.removeEventListener('keydown', onKeyDown);
        }

        confirmBtn?.addEventListener('click', onConfirm);
        cancelBtn?.addEventListener('click', onCancel);
        closeBtn?.addEventListener('click', onCancel);
        modal?.addEventListener('click', onOverlayClick);
        document.addEventListener('keydown', onKeyDown);

        modal.style.display = 'flex';
        requestAnimationFrame(() => {
          modal.classList.add('open');
          if (input) {
            input.focus();
            input.select();
          }
        });
      });
    }

    function initProfileModalHandlers() {
      const btnCloseProfileModal = document.getElementById('btn-close-profile-modal');
      if (btnCloseProfileModal) {
        btnCloseProfileModal.addEventListener('click', closeProfilePromptModal);
      }

      const btnProfileModalGuest = document.getElementById('btn-profile-modal-guest');
      if (btnProfileModalGuest) {
        btnProfileModalGuest.addEventListener('click', closeProfilePromptModal);
      }

      const profilePromptModal = document.getElementById('profile-prompt-modal');
      if (profilePromptModal) {
        profilePromptModal.addEventListener('click', (e) => {
          if (e.target === profilePromptModal) {
            closeProfilePromptModal();
          }
        });
      }

      const btnModalAddProfile = document.getElementById('btn-modal-add-profile');
      const modalNewProfileInput = document.getElementById('modal-new-profile-input');
      function handleModalAddProfile() {
        if (!modalNewProfileInput) return;
        const name = modalNewProfileInput.value.trim();
        if (name) {
          modalNewProfileInput.value = '';
          selectProfileFromModal(name);
        }
      }
      if (btnModalAddProfile) {
        btnModalAddProfile.addEventListener('click', handleModalAddProfile);
      }
      if (modalNewProfileInput) {
        modalNewProfileInput.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            handleModalAddProfile();
          }
        });
      }

      const btnCloseLockModal = document.getElementById('btn-close-lock-modal');
      if (btnCloseLockModal) {
        btnCloseLockModal.addEventListener('click', closeLockModal);
      }

      const profileLockModal = document.getElementById('profile-lock-modal');
      if (profileLockModal) {
        profileLockModal.addEventListener('click', (e) => {
          if (e.target === profileLockModal) {
            closeLockModal();
          }
        });
      }
    }

    // First Run Initialization (Never resets or overwrites existing user data)
    function checkFirstRun() {
      if (localStorage.getItem('jeycub_initialized') === 'true' || localStorage.getItem(EXPENSES_KEY) !== null) {
        return;
      }

      localStorage.setItem('jeycub_initialized', 'true');
      expenses = [];
      saveStorage(false);
    }

    // Initialize Application
    document.addEventListener('DOMContentLoaded', () => {
      initProfiles();
      initTheme();
      loadStorage();
      checkFirstRun();
      initBrandNavPopup();
      initLedBoard();
      initUsageTracker();
      initFuelLog();
      initProfileModalHandlers();

      const btnToggleProjected = document.getElementById('btn-toggle-projected-mode');
      if (btnToggleProjected) {
        btnToggleProjected.addEventListener('click', toggleProjectedMode);
      }

      // Projected Overall Money Click & Wheel / Key Listeners
      const heroTotalLiquid = document.getElementById('hero-total-liquid');
      if (heroTotalLiquid) {
        heroTotalLiquid.addEventListener('click', () => {
          if (isProjectedMode) {
            editProjectedOverallMoney();
          }
        });

        heroTotalLiquid.addEventListener('wheel', (e) => {
          if (!isProjectedMode) return;
          e.preventDefault();
          if (e.deltaY < 0) {
            stepProjectedBaon(1); // add
          } else if (e.deltaY > 0) {
            stepProjectedBaon(-1); // lower
          }
        }, { passive: false });

        heroTotalLiquid.addEventListener('keydown', (e) => {
          if (!isProjectedMode) return;
          if (e.key === 'ArrowUp' || e.key === '+') {
            e.preventDefault();
            stepProjectedBaon(1); // add
          } else if (e.key === 'ArrowDown' || e.key === '-') {
            e.preventDefault();
            stepProjectedBaon(-1); // lower
          } else if (e.key === 'Enter') {
            e.preventDefault();
            editProjectedOverallMoney();
          }
        });
      }

      // Projected Target Modal Event Handlers
      const targetInput = document.getElementById('proj-target-input');
      if (targetInput) {
        targetInput.addEventListener('input', (e) => {
          updateProjectedTargetPreview(parseFloat(e.target.value) || 0);
        });
        targetInput.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            document.getElementById('btn-save-proj-target').click();
          } else if (e.key === 'Escape') {
            closeProjectedTargetModal();
          }
        });
      }

      const baonInput = document.getElementById('proj-baon-input');
      if (baonInput) {
        baonInput.addEventListener('input', () => {
          const curTarget = parseFloat(document.getElementById('proj-target-input')?.value) || 0;
          updateProjectedTargetPreview(curTarget);
        });
        baonInput.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            document.getElementById('btn-save-proj-target').click();
          } else if (e.key === 'Escape') {
            closeProjectedTargetModal();
          }
        });
      }

      document.querySelectorAll('[data-target-add]').forEach(btn => {
        btn.addEventListener('click', () => {
          const add = parseFloat(btn.getAttribute('data-target-add')) || 0;
          const input = document.getElementById('proj-target-input');
          const cur = parseFloat(input.value) || 0;
          input.value = Math.max(0, cur + add);
          updateProjectedTargetPreview(parseFloat(input.value) || 0);
        });
      });

      document.querySelectorAll('[data-target-set]').forEach(btn => {
        btn.addEventListener('click', () => {
          const setVal = parseFloat(btn.getAttribute('data-target-set')) || 0;
          const input = document.getElementById('proj-target-input');
          input.value = setVal;
          updateProjectedTargetPreview(setVal);
        });
      });

      const btnSaveProjTarget = document.getElementById('btn-save-proj-target');
      if (btnSaveProjTarget) {
        btnSaveProjTarget.addEventListener('click', () => {
          const input = document.getElementById('proj-target-input');
          const baonInp = document.getElementById('proj-baon-input');
          const parsed = parseFloat(input.value);
          const parsedBaon = parseFloat(baonInp ? baonInp.value : '1000');
          if (!isNaN(parsed) && parsed >= 0) {
            settings.projectedTarget = parsed;
            if (!isNaN(parsedBaon) && parsedBaon > 0) {
              settings.projectedBaon = parsedBaon;
            }
            saveStorage(true);
            syncProjectedBaonToTarget();
            render();
            closeProjectedTargetModal();
            const plan = calculateTargetPlan(parsed);
            if (parsed > 0 && plan.finalDateFormatted) {
              showToast(`Target goal updated to ${formatCurrency(parsed)} (${plan.finalDateFormatted})`, 'success');
            } else {
              showToast(`Target goal updated to ${formatCurrency(parsed)}`, 'success');
            }
          } else {
            showToast('Please enter a valid numeric target amount.', 'error');
          }
        });
      }

      const btnCloseProjTarget = document.getElementById('btn-close-proj-target');
      if (btnCloseProjTarget) btnCloseProjTarget.addEventListener('click', closeProjectedTargetModal);
      const btnCancelProjTarget = document.getElementById('btn-cancel-proj-target');
      if (btnCancelProjTarget) btnCancelProjTarget.addEventListener('click', closeProjectedTargetModal);

      // Edit Wallet Balance Modal Event Handlers
      const walletInput = document.getElementById('wallet-modal-input');
      const walletTransferAmount = document.getElementById('wallet-transfer-amount');
      const walletTransferTo = document.getElementById('wallet-transfer-to');
      [walletInput, walletTransferAmount, walletTransferTo].forEach((el) => {
        if (!el) return;
        el.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') {
            e.preventDefault();
            document.getElementById('btn-save-wallet-modal').click();
          } else if (e.key === 'Escape') {
            closeWalletModal();
          }
        });
      });

      document.querySelectorAll('[data-wallet-delta]').forEach(btn => {
        btn.addEventListener('click', () => {
          const delta = parseFloat(btn.getAttribute('data-wallet-delta')) || 0;
          const input = document.getElementById('wallet-modal-input');
          const cur = parseFloat(input.value) || 0;
          input.value = Math.round(cur + delta);
        });
      });

      document.querySelectorAll('[data-wallet-set]').forEach(btn => {
        btn.addEventListener('click', () => {
          const setVal = parseFloat(btn.getAttribute('data-wallet-set')) || 0;
          const input = document.getElementById('wallet-modal-input');
          input.value = Math.round(setVal);
        });
      });

      const btnSaveWalletModal = document.getElementById('btn-save-wallet-modal');
      if (btnSaveWalletModal) {
        btnSaveWalletModal.addEventListener('click', () => {
          if (!currentEditWalletKey) return;
          const input = document.getElementById('wallet-modal-input');
          const rawParsed = evalAmountExpression(input.value, true);
          if (!isNaN(rawParsed)) {
            const parsed = roundMoney(rawParsed);
            const key = currentEditWalletKey;
            const names = { cash: 'Cash', maribank: 'MariBank', bdo: 'BDO', gcash: 'GCash', utang: 'Utang' };
            if (key === 'utang') {
              const derived = computeUtangFromItems(expenses);
              if (roundMoney(parsed) !== derived) {
                hcTriggerInlineShake(input);
                const hiddenSum = computeUtangFromItems(expenses, true);
                showToast(`Utang is auto-calculated from unpaid utang entries (${formatCurrency(derived)}${hiddenSum !== 0 ? `, incl. ${formatCurrency(hiddenSum)} from hidden entries` : ''}). Edit or mark entries as paid to change it.`, 'error');
                return;
              }
              closeWalletModal();
              return;
            }
            wallets[key] = parsed;

            const transferAmtEl = document.getElementById('wallet-transfer-amount');
            const transferToEl = document.getElementById('wallet-transfer-to');
            const rawTransfer = transferAmtEl ? evalAmountExpression(transferAmtEl.value, false) : 0;
            const transferAmt = (!isNaN(rawTransfer) && rawTransfer > 0) ? roundMoney(rawTransfer) : 0;
            const targetKey = transferToEl ? transferToEl.value : '';

            if (transferAmt > 0 && targetKey && targetKey !== key) {
              wallets[key] = roundMoney(wallets[key] - transferAmt);
              wallets[targetKey] = roundMoney((Number(wallets[targetKey]) || 0) + transferAmt);
            }

            syncProjectedBaonToTarget();
            saveStorage(true, true);
            render();
            closeWalletModal();
            if (transferAmt > 0 && targetKey && targetKey !== key) {
              showToast(`Transferred ${formatCurrency(transferAmt)} from ${names[key] || key} to ${names[targetKey] || targetKey}`, 'success');
            } else {
              showToast(`${names[key] || key} balance updated to ${formatCurrency(parsed)}`, 'success');
            }
          } else {
            showToast('Please enter a valid numeric amount.', 'error');
          }
        });
      }

      const btnCloseWalletModal = document.getElementById('btn-close-wallet-modal');
      if (btnCloseWalletModal) btnCloseWalletModal.addEventListener('click', closeWalletModal);
      const btnCancelWalletModal = document.getElementById('btn-cancel-wallet-modal');
      if (btnCancelWalletModal) btnCancelWalletModal.addEventListener('click', closeWalletModal);

      // Hold anywhere in .wallets-section (not on a .wallet-card) -> Add Wallet modal
      // Plus: Drag right from left edge to force-show hidden wallets in landscape calendar mode,
      // and drag left on wallets to hide again.
      (function initLeftEdgeWalletsDrag() {
        let startX = 0, startY = 0, tracking = false, mode = null;
        const onStart = (x, y, target) => {
          if (!document.body.classList.contains('is-wide-mode') || document.body.classList.contains('is-fuel-mode')) return;
          if (!document.body.classList.contains('is-calendar-scrolled')) return;
          const isForceShown = document.body.classList.contains('is-wallets-force-shown');
          if (!isForceShown && x <= 48) {
            tracking = true;
            mode = 'show';
            startX = x;
            startY = y;
          } else if (isForceShown && (target?.closest?.('.wallets-section') || x <= 220)) {
            tracking = true;
            mode = 'hide';
            startX = x;
            startY = y;
          }
        };
        const onMove = (x, y) => {
          if (!tracking) return;
          const dx = x - startX;
          const dy = y - startY;
          if (Math.abs(dy) > 40 && Math.abs(dy) > Math.abs(dx)) {
            tracking = false;
            return;
          }
          if (mode === 'show' && dx >= 36 && Math.abs(dx) > Math.abs(dy) * 1.15) {
            document.body.classList.add('is-wallets-force-shown');
            tracking = false;
          } else if (mode === 'hide' && dx <= -36 && Math.abs(dx) > Math.abs(dy) * 1.15) {
            document.body.classList.remove('is-wallets-force-shown');
            tracking = false;
          }
        };
        const onEnd = () => { tracking = false; mode = null; };

        window.addEventListener('touchstart', (e) => {
          if (e.touches && e.touches.length === 1) onStart(e.touches[0].clientX, e.touches[0].clientY, e.target);
        }, { passive: true });
        window.addEventListener('touchmove', (e) => {
          if (tracking && e.touches && e.touches.length === 1) onMove(e.touches[0].clientX, e.touches[0].clientY);
        }, { passive: true });
        window.addEventListener('touchend', onEnd, { passive: true });
        window.addEventListener('touchcancel', onEnd, { passive: true });

        window.addEventListener('pointerdown', (e) => {
          if (e.pointerType === 'mouse' && e.button === 0) onStart(e.clientX, e.clientY, e.target);
        }, { passive: true });
        window.addEventListener('pointermove', (e) => {
          if (tracking && e.pointerType === 'mouse') onMove(e.clientX, e.clientY);
        }, { passive: true });
        window.addEventListener('pointerup', onEnd, { passive: true });
        window.addEventListener('pointercancel', onEnd, { passive: true });
      })();
      const addWalletModal = document.getElementById('modal-add-wallet');
      const addWalletName = document.getElementById('add-wallet-name');
      const addWalletBal = document.getElementById('add-wallet-balance');
      const addWalletIcons = document.getElementById('add-wallet-icons');
      let selectedAddWalletIcon = '💳';

      const openAddWalletModal = () => {
        if (!addWalletModal) return;
        if (addWalletName) addWalletName.value = '';
        if (addWalletBal) addWalletBal.value = '';
        addWalletModal.classList.add('is-active');
        setTimeout(() => { addWalletName?.focus(); }, 40);
      };
      const closeAddWalletModal = () => {
        addWalletModal?.classList.remove('is-active');
      };

      if (addWalletIcons) {
        addWalletIcons.addEventListener('click', (e) => {
          const btn = e.target.closest('[data-w-icon]');
          if (!btn) return;
          selectedAddWalletIcon = btn.dataset.wIcon;
          addWalletIcons.querySelectorAll('[data-w-icon]').forEach(b => b.classList.toggle('is-active', b === btn));
        });
      }
      document.getElementById('btn-close-add-wallet')?.addEventListener('click', closeAddWalletModal);
      document.getElementById('btn-cancel-add-wallet')?.addEventListener('click', closeAddWalletModal);

      const saveNewWallet = () => {
        const name = (addWalletName?.value || '').trim();
        if (!name) {
          showToast('Please enter a wallet name.', 'error');
          addWalletName?.focus();
          return;
        }
        const baseKey = name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || 'wallet';
        let key = baseKey;
        let idx = 2;
        while (wallets[key] !== undefined) {
          key = `${baseKey}_${idx++}`;
        }
        const bal = roundMoney(parseFloat(addWalletBal?.value) || 0);
        if (!Array.isArray(settings.customWallets)) settings.customWallets = [];
        settings.customWallets.push({ key, name, icon: selectedAddWalletIcon });
        wallets[key] = bal;
        saveStorage();
        render();
        closeAddWalletModal();
        showToast(`${name} wallet added!`, 'success');
      };
      document.getElementById('btn-save-add-wallet')?.addEventListener('click', saveNewWallet);
      [addWalletName, addWalletBal].forEach(el => {
        el?.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') { e.preventDefault(); saveNewWallet(); }
          else if (e.key === 'Escape') { closeAddWalletModal(); }
        });
      });

      const walletsSection = document.querySelector('.wallets-section');
      if (walletsSection) {
        let holdTimer = 0;
        let holdStartX = 0;
        let holdStartY = 0;
        const cancelHold = () => { if (holdTimer) { clearTimeout(holdTimer); holdTimer = 0; } };
        walletsSection.addEventListener('pointerdown', (e) => {
          if (e.target.closest('.wallet-card')) return;
          if (e.button && e.button !== 0) return;
          holdStartX = e.clientX;
          holdStartY = e.clientY;
          cancelHold();
          holdTimer = setTimeout(() => {
            holdTimer = 0;
            try { if (navigator.vibrate) navigator.vibrate(15); } catch (_) {}
            openAddWalletModal();
          }, 480);
        });
        walletsSection.addEventListener('pointermove', (e) => {
          if (!holdTimer) return;
          if (Math.hypot(e.clientX - holdStartX, e.clientY - holdStartY) > 10) cancelHold();
        });
        walletsSection.addEventListener('pointerup', cancelHold);
        walletsSection.addEventListener('pointercancel', cancelHold);
        walletsSection.addEventListener('pointerleave', cancelHold);
      }

      // Mobile Zen Mode via 2-finger pinch (pinch out to enter, pinch in to exit)
      let pinchStartDist = 0;
      let pinchHandled = false;
      const getTouchDist = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);

      document.addEventListener('touchstart', (e) => {
        if (document.body.classList.contains('is-led-mode')) return;
        if (window.innerWidth > 680 || e.touches.length !== 2) return;
        if (document.querySelector('.modal-overlay.is-active, .modal.is-active')) return;
        pinchStartDist = getTouchDist(e.touches);
        pinchHandled = false;
      }, { passive: true });

      document.addEventListener('touchmove', (e) => {
        if (document.body.classList.contains('is-led-mode')) return;
        if (window.innerWidth > 680 || e.touches.length !== 2 || !pinchStartDist) return;
        const delta = getTouchDist(e.touches) - pinchStartDist;
        if (Math.abs(delta) > 10 && e.cancelable) {
          e.preventDefault();
        }
        if (pinchHandled) return;
        if (delta > 35) {
          document.body.classList.add('is-mobile-zen');
          pinchHandled = true;
        } else if (delta < -35) {
          document.body.classList.remove('is-mobile-zen');
          pinchHandled = true;
        }
      }, { passive: false });

      const resetPinch = (e) => {
        if (e.touches.length < 2) {
          pinchStartDist = 0;
          pinchHandled = false;
        }
      };
      document.addEventListener('touchend', resetPinch, { passive: true });
      document.addEventListener('touchcancel', resetPinch, { passive: true });

      const btnToggleWide = document.getElementById('btn-toggle-wide-mode');
      const btnFuelWide = document.getElementById('btn-fuel-wide-mode');
      const applyWideMode = (enabled) => {
        document.body.classList.toggle('is-wide-mode', enabled);
        if (!enabled) document.body.classList.remove('is-calendar-scrolled', 'is-calendar-scrolling');
        [btnToggleWide, btnFuelWide].forEach(b => {
          if (!b) return;
          b.classList.toggle('is-active', enabled);
          b.setAttribute('aria-pressed', enabled ? 'true' : 'false');
          b.title = enabled ? 'Calendar View: On (Click for List)' : 'Calendar View: Off (Click for Calendar)';
        });
      };

      let lastIsLandscape = window.innerWidth > window.innerHeight;
      applyWideMode(lastIsLandscape);
      if (document.body.classList.contains('is-fuel-mode') && typeof window.renderFuelView === 'function') {
        window.renderFuelView();
      }

      const syncCalendarOrientation = () => {
        if (window.innerWidth > 680) {
          document.body.classList.remove('is-mobile-zen');
        }
        const isLandscape = window.innerWidth > window.innerHeight;
        if (isLandscape !== lastIsLandscape) {
          lastIsLandscape = isLandscape;
          applyWideMode(isLandscape);
          renderExpensesTimeline();
          if (document.body.classList.contains('is-fuel-mode') && typeof window.renderFuelView === 'function') {
            window.renderFuelView();
          }
        }
      };
      window.addEventListener('resize', syncCalendarOrientation);
      window.addEventListener('orientationchange', () => setTimeout(syncCalendarOrientation, 120));

      if (btnToggleWide) {
        btnToggleWide.addEventListener('click', () => {
          const next = !document.body.classList.contains('is-wide-mode');
          applyWideMode(next);
          hcTriggerSquash(btnToggleWide);
          hcCrossfadeIcon(document.getElementById('wide-mode-icon'));
          renderExpensesTimeline();
        });
      }
      if (btnFuelWide) {
        btnFuelWide.addEventListener('click', () => {
          const next = !document.body.classList.contains('is-wide-mode');
          applyWideMode(next);
          hcTriggerSquash(btnFuelWide);
          hcCrossfadeIcon(document.getElementById('fuel-wide-mode-icon'));
          if (typeof window.renderFuelView === 'function') window.renderFuelView();
        });
      }

      if (isProjectedMode) {
        syncProjectedBaonToTarget();
      }
      render();
      initFirebase();
      initJeyCubHighCraft();
    });

    // ==========================================================================
    // HIGH-CRAFT MICRO-INTERACTIONS & TRANSITIONS ENGINE
    // ==========================================================================
    function hcReducedMotion() {
      return !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    }

    function hcRunDarkModeWipe(originEl, applyChange) {
      if (hcReducedMotion() || typeof document.startViewTransition !== 'function') {
        applyChange();
        return;
      }
      const rect = originEl ? originEl.getBoundingClientRect() : null;
      const x = rect ? rect.left + rect.width / 2 : window.innerWidth - 28;
      const y = rect ? rect.top + rect.height / 2 : window.innerHeight - 28;
      const maxR = Math.hypot(Math.max(x, window.innerWidth - x), Math.max(y, window.innerHeight - y));
      try {
        const transition = document.startViewTransition(() => applyChange());
        transition.ready.then(() => {
          document.documentElement.animate(
            { clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${maxR}px at ${x}px ${y}px)`] },
            { duration: 420, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', pseudoElement: '::view-transition-new(root)' }
          );
        }).catch(() => {});
      } catch (_) {
        applyChange();
      }
    }

    function hcCrossfadeIcon(iconEl) {
      if (!iconEl || hcReducedMotion()) return;
      iconEl.classList.remove('hc-icon-crossfade');
      void iconEl.offsetWidth;
      iconEl.classList.add('hc-icon-crossfade');
    }

    function hcTriggerSquash(el) {
      if (!el || hcReducedMotion()) return;
      el.classList.remove('hc-squash');
      void el.offsetWidth;
      el.classList.add('hc-squash');
      setTimeout(() => el.classList.remove('hc-squash'), 340);
    }

    function hcTriggerPulseConfirm(el) {
      if (!el || hcReducedMotion()) return;
      el.classList.remove('hc-pulse-confirm');
      void el.offsetWidth;
      el.classList.add('hc-pulse-confirm');
      setTimeout(() => el.classList.remove('hc-pulse-confirm'), 520);
    }

    function hcTriggerLiquidSlosh(el) {
      if (!el || hcReducedMotion()) return;
      el.classList.remove('hc-liquid-slosh');
      void el.offsetWidth;
      el.classList.add('hc-liquid-slosh');
      setTimeout(() => el.classList.remove('hc-liquid-slosh'), 640);
    }

    var _hcPeakEndOverlay = null;
    function hcShowPeakEndSettlement({ hero = 'Settled', sub = '', pill = '' } = {}) {
      const esc = (s) => String(s || '').replace(/[&<>'"]/g, (t) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[t] || t));
      if (!_hcPeakEndOverlay) {
        _hcPeakEndOverlay = document.createElement('div');
        _hcPeakEndOverlay.className = 'hc-peak-end-overlay';
        _hcPeakEndOverlay.setAttribute('role', 'dialog');
        _hcPeakEndOverlay.setAttribute('aria-modal', 'true');
        document.body.appendChild(_hcPeakEndOverlay);
      }
      const close = () => {
        if (!_hcPeakEndOverlay) return;
        _hcPeakEndOverlay.classList.remove('is-open');
        document.removeEventListener('keydown', onKey);
      };
      const onKey = (e) => { if (e.key === 'Escape') close(); };
      _hcPeakEndOverlay.innerHTML = `
        <div class="hc-peak-end-card">
          <div class="hc-peak-end-badge">
            <svg width="32" height="32" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
              <polyline class="hc-check-path" points="20 6 9 17 4 12"></polyline>
            </svg>
          </div>
          <h3 class="hc-peak-end-hero">${esc(hero)}</h3>
          ${sub ? `<p class="hc-peak-end-sub">${esc(sub)}</p>` : ''}
          ${pill ? `<div class="hc-peak-end-pill">${esc(pill)}</div>` : ''}
          <button type="button" class="hc-peak-end-done">Done</button>
        </div>
      `;
      _hcPeakEndOverlay.onclick = (e) => { if (e.target === _hcPeakEndOverlay) close(); };
      const doneBtn = _hcPeakEndOverlay.querySelector('.hc-peak-end-done');
      if (doneBtn) doneBtn.onclick = close;
      document.addEventListener('keydown', onKey);
      requestAnimationFrame(() => {
        _hcPeakEndOverlay.classList.add('is-open');
        const badge = _hcPeakEndOverlay.querySelector('.hc-peak-end-badge');
        if (badge) hcConfettiBurst(badge);
        if (doneBtn) doneBtn.focus();
      });
    }

    function hcTriggerInlineShake(el) {
      if (!el || hcReducedMotion()) return;
      el.classList.remove('hc-shake');
      void el.offsetWidth;
      el.classList.add('hc-shake');
      setTimeout(() => el.classList.remove('hc-shake'), 420);
    }

    function hcSetOdometer(el, nextVal) {
      if (!el) return;
      const str = String(nextVal);
      if (el.dataset.odoVal === str) return;
      const hadPrior = el.dataset.odoVal !== undefined;
      el.dataset.odoVal = str;
      el.setAttribute('aria-label', str);

      if (hcReducedMotion() || !hadPrior || !/\d/.test(str)) {
        el.textContent = str;
        return;
      }

      const chars = [...str];
      const existingWrap = el.querySelector(':scope > .hc-odo');
      const existingNodes = existingWrap ? [...existingWrap.children] : [];
      const canReuse = existingWrap && existingNodes.length === chars.length &&
        chars.every((ch, i) => (/\d/.test(ch)) === existingNodes[i].classList.contains('hc-odo-col'));

      if (canReuse) {
        chars.forEach((ch, i) => {
          if (/\d/.test(ch)) {
            const strip = existingNodes[i].firstElementChild;
            if (strip) strip.style.transform = `translate3d(0, -${Number(ch) * 10}%, 0)`;
          } else {
            existingNodes[i].textContent = ch;
          }
        });
        return;
      }

      const wrap = document.createElement('span');
      wrap.className = 'hc-odo';
      wrap.setAttribute('aria-hidden', 'true');
      const strips = [];
      chars.forEach((ch) => {
        if (/\d/.test(ch)) {
          const col = document.createElement('span');
          col.className = 'hc-odo-col';
          const strip = document.createElement('span');
          strip.className = 'hc-odo-strip';
          strip.innerHTML = '<span>0</span><span>1</span><span>2</span><span>3</span><span>4</span><span>5</span><span>6</span><span>7</span><span>8</span><span>9</span>';
          const d = Number(ch);
          strip.style.transform = `translate3d(0, -${((d + 9) % 10) * 10}%, 0)`;
          col.appendChild(strip);
          wrap.appendChild(col);
          strips.push({ strip, d });
        } else {
          const st = document.createElement('span');
          st.className = 'hc-odo-static';
          st.textContent = ch;
          wrap.appendChild(st);
        }
      });
      el.innerHTML = '';
      el.appendChild(wrap);
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          strips.forEach(({ strip, d }) => {
            strip.style.transform = `translate3d(0, -${d * 10}%, 0)`;
          });
        });
      });
    }

    function hcSparkleBurst(anchorEl) {
      if (!anchorEl || hcReducedMotion()) return;
      const r = anchorEl.getBoundingClientRect();
      if (!r.width || !r.height) return;
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      const colors = ['#10b981', '#34d399', '#f97316', '#fbbf24', '#38bdf8'];
      for (let i = 0; i < 10; i++) {
        const p = document.createElement('span');
        p.className = 'hc-burst-particle';
        const angle = (Math.PI * 2 * i) / 10 + (Math.random() - 0.5) * 0.3;
        const dist = 26 + Math.random() * 22;
        p.style.left = `${cx}px`;
        p.style.top = `${cy}px`;
        p.style.background = colors[i % colors.length];
        p.style.setProperty('--bx', `${Math.cos(angle) * dist}px`);
        p.style.setProperty('--by', `${Math.sin(angle) * dist}px`);
        document.body.appendChild(p);
        setTimeout(() => p.remove(), 560);
      }
    }

    function hcForgivingMatch(hayRaw, queryRaw) {
      const norm = (s) => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
      const q = norm(queryRaw);
      if (!q) return true;
      const h = norm(hayRaw);
      if (h.includes(q)) return true;
      const words = h.split(' ');
      return q.split(' ').every((tok) => {
        if (h.includes(tok)) return true;
        if (tok.length < 3) return false;
        return words.some((w) => {
          if (Math.abs(w.length - tok.length) > 1 && !w.startsWith(tok.slice(0, -1))) return false;
          const target = w.slice(0, tok.length + 1);
          let i = 0, j = 0, edits = 0;
          while (i < tok.length && j < target.length) {
            if (tok[i] === target[j]) { i++; j++; }
            else {
              if (++edits > 1) return false;
              if (tok.length > target.length) i++;
              else if (target.length > tok.length) j++;
              else { i++; j++; }
            }
          }
          if (i < tok.length || j < target.length) edits++;
          return edits <= 1;
        });
      });
    }

    function hcConfettiBurst(anchorEl) {
      if (!anchorEl || hcReducedMotion()) return;
      const r = anchorEl.getBoundingClientRect();
      if (!r.width || !r.height) return;
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      const colors = ['#10b981', '#34d399', '#f97316', '#fbbf24', '#38bdf8', '#f472b6', '#a78bfa'];
      for (let i = 0; i < 16; i++) {
        const piece = document.createElement('span');
        piece.className = 'hc-confetti-piece';
        const angle = -Math.PI / 2 + (Math.random() - 0.5) * 1.9;
        const speed = 38 + Math.random() * 58;
        const dx = Math.cos(angle) * speed;
        const dy = Math.sin(angle) * speed + 28 + Math.random() * 24;
        const rot = (Math.random() > 0.5 ? 1 : -1) * (180 + Math.random() * 280);
        piece.style.left = `${cx}px`;
        piece.style.top = `${cy}px`;
        piece.style.background = colors[i % colors.length];
        piece.style.setProperty('--cx', `${dx.toFixed(1)}px`);
        piece.style.setProperty('--cy', `${dy.toFixed(1)}px`);
        piece.style.setProperty('--cr', `${rot.toFixed(0)}deg`);
        document.body.appendChild(piece);
        setTimeout(() => piece.remove(), 800);
      }
    }

    function initJeyCubHighCraft() {
      // 1. Magnetic buttons on fine-pointer desktop
      const finePointer = window.matchMedia && window.matchMedia('(hover: hover) and (pointer: fine)').matches;
      if (finePointer && !hcReducedMotion()) {
        document.querySelectorAll('#brand-nav-trigger, #btn-open-expense-bottom, #btn-toggle-projected-mode, #btn-toggle-wide-mode, #theme-toggle, #btn-fuel-add, #btn-fuel-wide-mode, #btn-fuel-theme').forEach((btn) => {
          btn.addEventListener('pointermove', (e) => {
            if (e.pointerType !== 'mouse') return;
            const r = btn.getBoundingClientRect();
            const dx = Math.max(-3.5, Math.min(3.5, ((e.clientX - (r.left + r.width / 2)) / (r.width / 2)) * 3));
            const dy = Math.max(-3, Math.min(3, ((e.clientY - (r.top + r.height / 2)) / (r.height / 2)) * 2.5));
            btn.style.transform = `translate3d(${dx.toFixed(1)}px, ${dy.toFixed(1)}px, 0)`;
          });
          btn.addEventListener('pointerleave', () => {
            btn.style.transform = '';
          });
        });

        // #11 Spotlight (--mx / --my) & #05 3D Tilt
        document.addEventListener('pointermove', (e) => {
          if (e.pointerType !== 'mouse') return;
          const spot = e.target && e.target.closest ? e.target.closest('.wallet-card, .dock-mode-pill-btn, .btn-modal-cancel') : null;
          if (spot) {
            const r = spot.getBoundingClientRect();
            spot.style.setProperty('--mx', `${(e.clientX - r.left).toFixed(1)}px`);
            spot.style.setProperty('--my', `${(e.clientY - r.top).toFixed(1)}px`);
            spot.classList.add('is-spotlight');
          }
          const tiltBtn = e.target && e.target.closest ? e.target.closest('.brand-nav-popup .brand-nav-btn') : null;
          if (tiltBtn) {
            const r = tiltBtn.getBoundingClientRect();
            const px = (e.clientX - r.left) / (r.width || 1) - 0.5;
            const py = (e.clientY - r.top) / (r.height || 1) - 0.5;
            const rx = Math.max(-6, Math.min(6, -py * 12));
            const ry = Math.max(-6, Math.min(6, px * 12));
            tiltBtn.style.transform = `perspective(420px) rotateX(${rx.toFixed(1)}deg) rotateY(${ry.toFixed(1)}deg) translateY(-2px) scale(1.06)`;
          }
        });
        document.addEventListener('pointerout', (e) => {
          const spot = e.target && e.target.closest ? e.target.closest('.wallet-card, .dock-mode-pill-btn, .btn-modal-cancel') : null;
          if (spot && (!e.relatedTarget || !spot.contains(e.relatedTarget))) {
            spot.classList.remove('is-spotlight');
          }
          const tiltBtn = e.target && e.target.closest ? e.target.closest('.brand-nav-popup .brand-nav-btn') : null;
          if (tiltBtn && (!e.relatedTarget || !tiltBtn.contains(e.relatedTarget))) {
            tiltBtn.style.transform = '';
          }
        });
      }

      // #02 Ripple (delegated; explicitly excludes #theme-toggle and #brand-nav-trigger)
      if (!hcReducedMotion()) {
        document.addEventListener('pointerdown', (e) => {
          const target = e.target && e.target.closest ? e.target.closest('.btn-primary, .btn-save-actual, .btn-modal-paid, .btn-modal-cancel, .btn-modal-delete, .calendar-return-today-pill, #btn-open-expense-bottom, #btn-toggle-projected-mode, #btn-toggle-wide-mode') : null;
          if (!target || target.id === 'theme-toggle' || target.id === 'brand-nav-trigger') return;
          const r = target.getBoundingClientRect();
          if (!r.width || !r.height) return;
          target.classList.add('hc-btn-ripple-host');
          const size = Math.max(r.width, r.height);
          const wave = document.createElement('span');
          wave.className = 'hc-btn-ripple-wave';
          wave.style.width = `${size}px`;
          wave.style.height = `${size}px`;
          wave.style.left = `${e.clientX - r.left - size / 2}px`;
          wave.style.top = `${e.clientY - r.top - size / 2}px`;
          target.appendChild(wave);
          setTimeout(() => wave.remove(), 520);
        });
      }

      // Suppress Android/iOS/iPadOS long-press contextmenu & selection on buttons/dock/modals
      const isEditable = (el) => !!(el && el.closest && el.closest('input, textarea, [contenteditable="true"], [contenteditable=""]'));
      document.addEventListener('contextmenu', (e) => {
        if (!isEditable(e.target) && e.target && e.target.closest && e.target.closest('button, #theme-toggle, .dock-btn, .dock-mode-pill-btn, .brand-nav-btn, .modal-overlay, .modal-dialog, .wallet-card, .calendar-day-cell')) {
          e.preventDefault();
        }
      });
      document.addEventListener('selectstart', (e) => {
        if (!isEditable(e.target)) e.preventDefault();
      });

      // 2. Touch Swipe-Left to Delete with Rubber-Band Snap-Back on Expense Rows
      let swRow = null, swStartX = 0, swStartY = 0, swDx = 0, swLocked = null;
      document.addEventListener('touchstart', (e) => {
        if (!e.touches || e.touches.length !== 1) return;
        const row = e.target.closest('.expense-row[data-id]');
        if (!row) return;
        swRow = row;
        swStartX = e.touches[0].clientX;
        swStartY = e.touches[0].clientY;
        swDx = 0;
        swLocked = null;
      }, { passive: true });

      document.addEventListener('touchmove', (e) => {
        if (!swRow || !e.touches || e.touches.length !== 1) return;
        const dx = e.touches[0].clientX - swStartX;
        const dy = e.touches[0].clientY - swStartY;
        if (swLocked === null) {
          if (Math.abs(dy) > 10 && Math.abs(dy) >= Math.abs(dx)) {
            swLocked = 'v';
            swRow = null;
            return;
          }
          if (dx < -14 && Math.abs(dx) > Math.abs(dy) * 1.4) {
            swLocked = 'h';
            swRow.classList.remove('hc-swipe-snap');
            swRow.classList.add('hc-swiping');
          }
        }
        if (swLocked === 'h') {
          swDx = Math.min(0, Math.max(-110, dx));
          const tilt = (swDx / 110) * -1.4;
          swRow.style.transform = `translate3d(${swDx}px, 0, 0) rotate(${tilt.toFixed(2)}deg)`;
          const ratio = Math.min(1, Math.abs(swDx) / 80);
          swRow.style.backgroundColor = `rgba(239, 68, 68, ${(ratio * 0.22).toFixed(3)})`;
        }
      }, { passive: true });

      const endSwipe = () => {
        if (!swRow) return;
        const row = swRow;
        const finalDx = swDx;
        swRow = null;
        swDx = 0;
        if (swLocked === 'h') {
          row.classList.remove('hc-swiping');
          row.classList.add('hc-swipe-snap');
          row.style.transform = '';
          row.style.backgroundColor = '';
          setTimeout(() => row.classList.remove('hc-swipe-snap'), 300);
          if (finalDx <= -78) {
            const id = row.getAttribute('data-id');
            if (id && typeof window.deleteExpense === 'function') {
              window.deleteExpense(id);
            }
          }
        }
        swLocked = null;
      };
      document.addEventListener('touchend', endSwipe, { passive: true });
      document.addEventListener('touchcancel', endSwipe, { passive: true });
    }
    // Custom Sleek Hover Tooltip Controller (desktop/mouse only)
    (function initCustomTooltips() {
      if (window.matchMedia && !window.matchMedia('(hover: hover) and (pointer: fine)').matches) return;
      const tip = document.createElement('div');
      tip.id = 'jeycub-tooltip';
      tip.setAttribute('role', 'tooltip');
      document.body.appendChild(tip);

      let activeEl = null;
      let showTimer = null;

      const hideTip = () => {
        clearTimeout(showTimer);
        showTimer = null;
        tip.classList.remove('is-visible');
        activeEl = null;
      };

      const positionTip = (el) => {
        const rect = el.getBoundingClientRect();
        const tipW = tip.offsetWidth || 120;
        const tipH = tip.offsetHeight || 28;
        const pad = 8;
        let left = rect.left + (rect.width - tipW) / 2;
        left = Math.max(pad, Math.min(window.innerWidth - tipW - pad, left));
        let top = rect.top - tipH - 8;
        if (top < pad) top = rect.bottom + 8;
        tip.style.left = `${Math.round(left)}px`;
        tip.style.top = `${Math.round(top)}px`;
      };

      document.addEventListener('mouseover', (e) => {
        const target = e.target && e.target.closest ? e.target.closest('[title], [data-jeycub-tip]') : null;
        if (!target) {
          if (activeEl) hideTip();
          return;
        }
        const rawTitle = target.getAttribute('title');
        if (rawTitle !== null) {
          target.dataset.jeycubTip = rawTitle;
          target.removeAttribute('title');
        }
        const text = (target.dataset.jeycubTip || '').trim();
        if (!text) { hideTip(); return; }
        if (activeEl === target && tip.classList.contains('is-visible')) return;
        activeEl = target;
        clearTimeout(showTimer);
        showTimer = setTimeout(() => {
          if (activeEl !== target || !document.body.contains(target)) return;
          tip.textContent = text;
          positionTip(target);
          tip.classList.add('is-visible');
        }, 220);
      }, true);

      document.addEventListener('mouseout', (e) => {
        if (!activeEl) return;
        const rel = e.relatedTarget;
        if (!rel || !activeEl.contains(rel)) hideTip();
      }, true);

      document.addEventListener('pointerdown', hideTip, true);
      window.addEventListener('scroll', hideTip, true);
      window.addEventListener('blur', hideTip);
    })();
    // Calendar Mode Pinch-to-Zoom Font Scaling (with auto-hide wallets, auto-hide titles & auto-hiding Reset button)
    (function initCalendarPinchZoom() {
      const STORAGE_KEY = 'jeycub_cal_font_scale_v1';
      let calScale = 1;
      try {
        const saved = parseFloat(localStorage.getItem(STORAGE_KEY));
        if (!isNaN(saved) && saved >= 0.85 && saved <= 2.25) calScale = saved > 1.05 ? 2.25 : 1;
      } catch (_) {}

      const resetBtn = document.createElement('button');
      resetBtn.id = 'cal-zoom-reset-btn';
      resetBtn.type = 'button';
      resetBtn.innerHTML = '<i class="fa-solid fa-rotate-left"></i><span id="cal-zoom-reset-label">100% · Reset</span>';
      document.body.appendChild(resetBtn);

      let hideBtnTimer = null;
      const isFinanceCalendarActive = () =>
        document.body.classList.contains('is-wide-mode') &&
        !document.body.classList.contains('is-fuel-mode') &&
        !document.body.classList.contains('is-led-mode') &&
        !document.body.classList.contains('is-usage-mode') &&
        !document.querySelector('.modal-overlay.is-active');

      const checkCalendarFit = () => {
        const wasFullscreen = document.body.classList.contains('is-cal-zoom-fullscreen');
        if (!isFinanceCalendarActive() || calScale <= 1.02) {
          document.body.classList.remove('is-cal-zoom-hide-wallets', 'is-cal-zoom-hide-titles', 'is-cal-zoom-fullscreen');
          if (wasFullscreen) {
            requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
          }
          requestAnimationFrame(fitCalendarCellItems);
          return;
        }
        const isFullscreen = calScale > 1.05;
        document.body.classList.toggle('is-cal-zoom-fullscreen', isFullscreen);
        if (isFullscreen !== wasFullscreen) {
          requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
        }
        // Pure scale thresholds (no DOM overflow feedback loop / jitter around 100%)
        document.body.classList.toggle('is-cal-zoom-hide-wallets', isFullscreen);
        document.body.classList.toggle('is-cal-zoom-hide-titles', isFullscreen);
        requestAnimationFrame(fitCalendarCellItems);
      };

      const fitCalendarCellItems = () => {
        if (!isFinanceCalendarActive()) return;
        const cells = document.querySelectorAll('#expenses-timeline-container .calendar-day-cell');
        cells.forEach((cell) => {
          const wrap = cell.querySelector('.calendar-day-items');
          if (!wrap || !wrap.children.length) return;
          cell.style.removeProperty('--cell-font-scale');
          cell.classList.remove('is-cell-compact');
          if (wrap.clientHeight <= 0) return;
          if (wrap.scrollHeight > wrap.clientHeight + 1) {
            cell.classList.add('is-cell-compact');
            if (wrap.scrollHeight > wrap.clientHeight + 1) {
              const ratio = (wrap.clientHeight - 2) / wrap.scrollHeight;
              let fitted = Math.max(0.55, Math.floor(calScale * ratio * 100) / 100);
              cell.style.setProperty('--cell-font-scale', String(fitted));
              if (wrap.scrollHeight > wrap.clientHeight + 1) {
                fitted = Math.max(0.5, Math.floor(fitted * ((wrap.clientHeight - 2) / wrap.scrollHeight) * 100) / 100);
                cell.style.setProperty('--cell-font-scale', String(fitted));
              }
            }
          }
        });
      };
      window.fitCalendarCellItems = fitCalendarCellItems;

      const applyCalScale = (nextScale, showResetPill = true) => {
        calScale = Math.round(Math.max(0.85, Math.min(2.25, nextScale)) * 100) / 100;
        document.documentElement.style.setProperty('--cal-font-scale', String(calScale));
        try { localStorage.setItem(STORAGE_KEY, String(calScale)); } catch (_) {}
        requestAnimationFrame(checkCalendarFit);

        const lbl = document.getElementById('cal-zoom-reset-label');
        if (lbl) lbl.textContent = `${Math.round(calScale * 100)}% · Reset`;

        clearTimeout(hideBtnTimer);
        if (showResetPill && Math.abs(calScale - 1) >= 0.03 && isFinanceCalendarActive()) {
          resetBtn.classList.add('is-visible');
          hideBtnTimer = setTimeout(() => {
            resetBtn.classList.remove('is-visible');
          }, 3000);
        } else {
          resetBtn.classList.remove('is-visible');
        }
      };

      resetBtn.addEventListener('click', () => {
        applyCalScale(1, false);
        document.body.classList.remove('is-cal-zoom-hide-wallets', 'is-cal-zoom-hide-titles', 'is-cal-zoom-fullscreen');
      });

      // Apply saved scale on boot (without popping reset button)
      if (Math.abs(calScale - 1) >= 0.03) {
        applyCalScale(calScale, false);
      }

      // 2-finger pinch gesture on touchscreens (iPad / phone)
      let pinchStartDist = 0;
      let pinchStartScale = 1;
      let pinchAnchorWeekIdx = null;
      const getTouchDist = (t1, t2) => Math.hypot(t2.clientX - t1.clientX, t2.clientY - t1.clientY);
      const getCalVp = () => document.getElementById('calendar-weeks-viewport');
      const getCalRowH = (vp) => {
        if (!vp) return 120;
        return parseFloat(vp.style.getPropertyValue('--cal-row-h')) || (vp.clientHeight / 5) || 120;
      };
      const lockCalScrollForPinch = () => {
        const vp = getCalVp();
        if (!vp) return;
        const rowH = getCalRowH(vp);
        pinchAnchorWeekIdx = rowH > 0 ? (vp.scrollTop / rowH) : null;
        vp.style.overflowY = 'hidden';
        vp.style.scrollSnapType = 'none';
      };
      const restoreCalScrollAnchor = () => {
        const vp = getCalVp();
        if (!vp || pinchAnchorWeekIdx === null) return;
        const rowH = getCalRowH(vp);
        if (rowH > 0) vp.scrollTop = pinchAnchorWeekIdx * rowH;
      };
      const unlockCalScrollAfterPinch = () => {
        const vp = getCalVp();
        if (!vp) return;
        restoreCalScrollAnchor();
        vp.style.overflowY = '';
        vp.style.scrollSnapType = '';
        pinchAnchorWeekIdx = null;
      };

      document.addEventListener('touchstart', (e) => {
        if (!isFinanceCalendarActive()) return;
        if (e.touches && e.touches.length === 2) {
          e.preventDefault();
          pinchStartDist = getTouchDist(e.touches[0], e.touches[1]);
          pinchStartScale = calScale;
          lockCalScrollForPinch();
        }
      }, { passive: false });

      document.addEventListener('touchmove', (e) => {
        if (!pinchStartDist || !e.touches || e.touches.length !== 2) return;
        if (!isFinanceCalendarActive()) { pinchStartDist = 0; unlockCalScrollAfterPinch(); return; }
        e.preventDefault();
        const curDist = getTouchDist(e.touches[0], e.touches[1]);
        if (curDist > 0) {
          // Binary snap: pinch out -> 100% normal, pinch in -> 225% fullscreen (no in-between)
          if (curDist < pinchStartDist * 0.94 || (pinchStartDist - curDist) > 12) {
            pinchStartDist = 0;
            applyCalScale(1, false);
            requestAnimationFrame(() => {
              restoreCalScrollAnchor();
              unlockCalScrollAfterPinch();
            });
            return;
          }
          if (curDist > pinchStartDist * 1.06 || (curDist - pinchStartDist) > 12) {
            pinchStartDist = 0;
            applyCalScale(2.25, true);
            requestAnimationFrame(() => {
              restoreCalScrollAnchor();
              unlockCalScrollAfterPinch();
            });
            return;
          }
        }
      }, { passive: false });

      document.addEventListener('touchend', (e) => {
        if (!e.touches || e.touches.length < 2) {
          pinchStartDist = 0;
          if (pinchAnchorWeekIdx !== null) {
            requestAnimationFrame(unlockCalScrollAfterPinch);
          }
        }
      }, { passive: true });
      document.addEventListener('touchcancel', () => {
        pinchStartDist = 0;
        if (pinchAnchorWeekIdx !== null) unlockCalScrollAfterPinch();
      }, { passive: true });

      // Trackpad pinch / Ctrl + scroll wheel on PC & Mac (binary snap: 100% <-> 225%)
      window.addEventListener('wheel', (e) => {
        if (!e.ctrlKey || !isFinanceCalendarActive()) return;
        e.preventDefault();
        if (e.deltaY > 0) {
          applyCalScale(1, false);
        } else if (e.deltaY < 0) {
          applyCalScale(2.25, true);
        }
      }, { passive: false });
    })();

    // Keyboard-Aware Visual Viewport Controller (smoothly widens #modal-expense above keyboard)
    (function initKeyboardModalLayout() {
      const vv = window.visualViewport;
      if (!vv) return;
      const syncViewport = () => {
        const h = Math.round(vv.height);
        const top = Math.round(vv.offsetTop);
        document.documentElement.style.setProperty('--vv-height', `${h}px`);
        document.documentElement.style.setProperty('--vv-top', `${top}px`);
        const activeTag = document.activeElement ? document.activeElement.tagName : '';
        const isInputFocused = activeTag === 'INPUT' || activeTag === 'TEXTAREA' || activeTag === 'SELECT';
        const kbOpen = isInputFocused && (window.innerHeight - vv.height > 110);
        document.body.classList.toggle('is-kb-open', kbOpen);
        if (!kbOpen && (window.scrollY !== 0 || window.scrollX !== 0)) {
          window.scrollTo(0, 0);
        }
      };
      vv.addEventListener('resize', syncViewport);
      vv.addEventListener('scroll', syncViewport);
      document.addEventListener('focusin', () => setTimeout(syncViewport, 60));
      document.addEventListener('focusout', () => setTimeout(syncViewport, 80));
    })();

    // Click outside any modal overlay to cancel/close
    document.addEventListener('click', (e) => {
      const overlay = e.target;
      if (!overlay || !overlay.classList || !overlay.classList.contains('modal-overlay')) return;
      if (overlay.dataset && overlay.dataset.dismissNull === '1') return;
      const cancelBtn = overlay.querySelector('#btn-app-confirm-cancel, #btn-utang-paid-cancel, #btn-dt-cancel, #btn-cancel-expense, #btn-cancel-proj-target, #btn-cancel-wallet-modal, #btn-cancel-add-wallet, #btn-cancel-usage-custom, #btn-cancel-fuel, #btn-led-cp-cancel, .btn-icon[aria-label="Close"], .modal-close-btn');
      if (cancelBtn) {
        cancelBtn.click();
      } else {
        overlay.classList.remove('is-active');
      }
    });
