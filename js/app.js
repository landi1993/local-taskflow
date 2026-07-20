/* TaskFlow — 100% lokale Aufgabenverwaltung. Kein Build-Schritt, kein Server,
 * kein Tracking. Alle Daten leben in IndexedDB im Browser. */

(() => {
  "use strict";

  // ---------------------------------------------------------------------
  // State
  // ---------------------------------------------------------------------
  let boards = [];
  let activeBoardId = null;
  let tasks = []; // tasks of the active board only
  let columns = []; // == activeBoard().columns (same reference)
  let theme = null; // 'light' | 'dark' | null (system)
  let editingTaskId = null;
  let confirmCallback = null;
  let draggedTaskId = null;
  let draggedColIndex = null;
  let draggedBoardIndex = null;
  let passwordModalMode = null; // 'secure' | 'change'

  // Derived AES keys for unlocked secured boards, kept only in memory for
  // this session (never persisted) — reload or "Board sperren" clears them.
  const unlockedKeys = new Map();

  const filters = { search: "", priority: "", assignee: "" };

  const BOARD_PALETTE = ["#6366f1", "#22a75f", "#f59e0b", "#a855f7", "#e64c4c", "#0ea5e9", "#ec4899", "#14b8a6"];

  const DEFAULT_COLUMNS = () => [
    { id: uid(), name: "Backlog", color: "#94a3b8" },
    { id: uid(), name: "To Do", color: "#6366f1" },
    { id: uid(), name: "In Bearbeitung", color: "#f59e0b" },
    { id: uid(), name: "Review", color: "#a855f7" },
    { id: uid(), name: "Fertig", color: "#22a75f" },
  ];

  // ---------------------------------------------------------------------
  // Helpers
  // ---------------------------------------------------------------------
  function uid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return "id-" + Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 9);
  }

  function escapeHtml(str) {
    const div = document.createElement("div");
    div.textContent = str ?? "";
    return div.innerHTML;
  }

  function todayStr() {
    const d = new Date();
    return d.toISOString().slice(0, 10);
  }

  function formatDate(iso) {
    if (!iso) return "";
    const [y, m, d] = iso.split("-");
    return `${d}.${m}.${y}`;
  }

  function initials(name) {
    if (!name || !name.trim()) return "?";
    const parts = name.trim().split(/\s+/);
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }

  function parseLabels(str) {
    return (str || "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .slice(0, 8);
  }

  function showToast(msg) {
    const toast = document.getElementById("toast");
    toast.textContent = msg;
    toast.classList.remove("hidden");
    clearTimeout(showToast._t);
    showToast._t = setTimeout(() => toast.classList.add("hidden"), 2400);
  }

  function nextOrderInColumn(colId) {
    const inCol = tasks.filter((t) => t.status === colId);
    if (!inCol.length) return 0;
    return Math.max(...inCol.map((t) => t.order ?? 0)) + 1;
  }

  function activeBoard() {
    return boards.find((b) => b.id === activeBoardId);
  }

  function isActiveBoardLocked() {
    const board = activeBoard();
    return !!(board.secured && !unlockedKeys.has(board.id));
  }

  function nextBoardColor(index) {
    return BOARD_PALETTE[index % BOARD_PALETTE.length];
  }

  // ---------------------------------------------------------------------
  // Encryption — AES-256-GCM with a PBKDF2-derived key. The password is
  // never stored; a secured board's columns+tasks only exist as ciphertext
  // in IndexedDB, and the derived key lives only in memory for this tab.
  // ---------------------------------------------------------------------
  const PBKDF2_ITERATIONS = 250000;

  function randomBytes(len) {
    return crypto.getRandomValues(new Uint8Array(len));
  }

  function toB64(bytes) {
    let binary = "";
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  }

  function fromB64(b64) {
    return Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  }

  async function deriveKey(password, saltBytes) {
    const keyMaterial = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(password),
      "PBKDF2",
      false,
      ["deriveKey"]
    );
    return crypto.subtle.deriveKey(
      { name: "PBKDF2", salt: saltBytes, iterations: PBKDF2_ITERATIONS, hash: "SHA-256" },
      keyMaterial,
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"]
    );
  }

  async function encryptPayload(key, payloadObj) {
    const iv = randomBytes(12);
    const data = new TextEncoder().encode(JSON.stringify(payloadObj));
    const cipherBuf = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, data);
    return { iv: toB64(iv), cipher: toB64(new Uint8Array(cipherBuf)) };
  }

  async function decryptPayload(key, ivB64, cipherB64) {
    const plainBuf = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: fromB64(ivB64) },
      key,
      fromB64(cipherB64)
    );
    return JSON.parse(new TextDecoder().decode(plainBuf));
  }

  function cryptoAvailable() {
    return !!(window.crypto && window.crypto.subtle);
  }

  // Attempts to unlock `board` with `password`; returns the decrypted
  // {columns, tasks} payload on success, or null on a wrong password.
  async function tryUnlockBoard(board, password) {
    try {
      const key = await deriveKey(password, fromB64(board.salt));
      const payload = await decryptPayload(key, board.iv, board.cipher);
      unlockedKeys.set(board.id, key);
      return payload;
    } catch (err) {
      return null;
    }
  }

  // Re-encrypts the active board's current in-memory columns+tasks with its
  // cached key. Called after every mutation to a secured, unlocked board.
  async function persistSecuredBoard() {
    const board = activeBoard();
    const key = unlockedKeys.get(board.id);
    const { iv, cipher } = await encryptPayload(key, { columns, tasks });
    board.iv = iv;
    board.cipher = cipher;
    board.updatedAt = Date.now();
    await TaskDB.putBoard(board);
  }

  async function secureActiveBoardWithPassword(password) {
    const board = activeBoard();
    const salt = randomBytes(16);
    const key = await deriveKey(password, salt);
    const { iv, cipher } = await encryptPayload(key, { columns, tasks });

    delete board.columns;
    board.secured = true;
    board.salt = toB64(salt);
    board.iv = iv;
    board.cipher = cipher;
    board.updatedAt = Date.now();

    await TaskDB.deleteTasksByBoard(board.id);
    await TaskDB.putBoard(board);
    unlockedKeys.set(board.id, key);
  }

  async function changeActiveBoardPassword(password) {
    const board = activeBoard();
    const salt = randomBytes(16);
    const key = await deriveKey(password, salt);
    const { iv, cipher } = await encryptPayload(key, { columns, tasks });
    board.salt = toB64(salt);
    board.iv = iv;
    board.cipher = cipher;
    board.updatedAt = Date.now();
    unlockedKeys.set(board.id, key);
    await TaskDB.putBoard(board);
  }

  async function removePasswordFromActiveBoard() {
    const board = activeBoard();
    board.columns = columns;
    board.secured = false;
    delete board.salt;
    delete board.iv;
    delete board.cipher;
    board.updatedAt = Date.now();
    unlockedKeys.delete(board.id);

    await TaskDB.putTasks(tasks);
    await TaskDB.putBoard(board);
  }

  function lockActiveBoard() {
    const board = activeBoard();
    unlockedKeys.delete(board.id);
    loadActiveBoardData();
    showToast("Board gesperrt.");
  }

  // Task/column mutations route through these so secured boards persist as
  // a re-encrypted blob instead of writing plaintext rows to IndexedDB.
  async function persistNewOrUpdatedTask(task) {
    if (activeBoard().secured) return persistSecuredBoard();
    return TaskDB.putTask(task);
  }
  async function persistUpdatedTasks(list) {
    if (activeBoard().secured) return persistSecuredBoard();
    return TaskDB.putTasks(list);
  }
  async function persistDeletedTask(id) {
    if (activeBoard().secured) return persistSecuredBoard();
    return TaskDB.deleteTask(id);
  }

  // ---------------------------------------------------------------------
  // Persistence
  // ---------------------------------------------------------------------
  async function persistColumns() {
    const board = activeBoard();
    if (board.secured) {
      await persistSecuredBoard();
      return;
    }
    board.columns = columns;
    board.updatedAt = Date.now();
    await TaskDB.putBoard(board);
  }
  async function saveActiveBoard() {
    const board = activeBoard();
    board.updatedAt = Date.now();
    await TaskDB.putBoard(board);
  }
  async function persistActiveBoardId() {
    await TaskDB.setMeta("activeBoardId", activeBoardId);
  }
  async function persistTheme() {
    await TaskDB.setMeta("theme", theme);
  }

  async function init() {
    boards = await TaskDB.getAllBoards();

    if (boards.length === 0) {
      await migrateOrSeed();
      boards = await TaskDB.getAllBoards();
    }

    boards.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));

    activeBoardId = await TaskDB.getMeta("activeBoardId");
    if (!activeBoardId || !boards.some((b) => b.id === activeBoardId)) {
      activeBoardId = boards[0].id;
      await persistActiveBoardId();
    }

    theme = (await TaskDB.getMeta("theme")) ?? null;
    applyTheme();

    await loadActiveBoardData();
  }

  // Handles both a completely fresh install (seed demo content) and an
  // upgrade from the single-board schema (wrap existing data as board #1).
  async function migrateOrSeed() {
    const legacyColumns = await TaskDB.getMeta("columns");
    const legacyTitle = await TaskDB.getMeta("boardTitle");
    const legacySeeded = await TaskDB.getMeta("seeded");
    const legacyTasks = await TaskDB.getAllTasks();

    const board = {
      id: uid(),
      name: legacyTitle || "Mein Board",
      color: BOARD_PALETTE[0],
      secured: false,
      columns: legacyColumns || DEFAULT_COLUMNS(),
      order: 0,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    await TaskDB.putBoard(board);
    await TaskDB.setMeta("activeBoardId", board.id);

    if (legacyTasks.length) {
      const tagged = legacyTasks.map((t) => ({ ...t, boardId: board.id }));
      await TaskDB.putTasks(tagged);
    } else if (!legacySeeded) {
      await seedDemoData(board);
    }

    await TaskDB.deleteMeta("columns");
    await TaskDB.deleteMeta("boardTitle");
    await TaskDB.deleteMeta("seeded");
  }

  async function loadActiveBoardData() {
    const board = activeBoard();
    document.getElementById("boardTitle").value = board.name;
    document.getElementById("boardLockBadge").classList.toggle("hidden", !board.secured);

    if (board.secured && unlockedKeys.has(board.id)) {
      const payload = await decryptPayload(unlockedKeys.get(board.id), board.iv, board.cipher);
      columns = payload.columns || DEFAULT_COLUMNS();
      tasks = payload.tasks || [];
      renderBoard();
    } else if (board.secured) {
      columns = [];
      tasks = [];
      renderLockedBoard(board);
    } else {
      columns = board.columns;
      tasks = await TaskDB.getTasksByBoard(activeBoardId);
      renderBoard();
    }

    await renderBoardSwitcher();
    renderAssigneeFilter();
  }

  function renderLockedBoard(board) {
    const boardEl = document.getElementById("board");
    boardEl.innerHTML = "";
    document.getElementById("emptyState").classList.add("hidden");

    const wrap = document.createElement("div");
    wrap.className = "locked-board";
    wrap.innerHTML = `
      <div class="locked-icon">🔒</div>
      <h2>${escapeHtml(board.name)}</h2>
      <p>Dieses Board ist passwortgeschützt.</p>
      <form id="unlockForm" class="unlock-form" autocomplete="off">
        <input id="unlockPasswordInput" type="password" placeholder="Passwort" />
        <button id="unlockSubmitBtn" type="submit" class="btn btn-primary">Entsperren</button>
      </form>
      <p id="unlockError" class="field-error hidden">Falsches Passwort.</p>
    `;
    boardEl.appendChild(wrap);

    const form = document.getElementById("unlockForm");
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const pwInput = document.getElementById("unlockPasswordInput");
      const submitBtn = document.getElementById("unlockSubmitBtn");
      const errorEl = document.getElementById("unlockError");
      submitBtn.disabled = true;
      submitBtn.textContent = "Entsperre…";
      const payload = await tryUnlockBoard(board, pwInput.value);
      if (!payload) {
        errorEl.classList.remove("hidden");
        pwInput.value = "";
        pwInput.focus();
        submitBtn.disabled = false;
        submitBtn.textContent = "Entsperren";
        return;
      }
      columns = payload.columns || DEFAULT_COLUMNS();
      tasks = payload.tasks || [];
      renderBoard();
      renderAssigneeFilter();
      renderBoardSwitcher();
    });
    setTimeout(() => document.getElementById("unlockPasswordInput")?.focus(), 30);
  }

  async function seedDemoData(board) {
    const [backlog, todo, progress] = board.columns;
    const demo = [
      {
        id: uid(),
        boardId: board.id,
        title: "Willkommen bei TaskFlow 👋",
        description: "Das ist eine Beispielaufgabe. Klicke sie an, um sie zu bearbeiten, per Drag & Drop zwischen Spalten verschieben, oder lösche sie einfach.",
        status: backlog.id,
        priority: "low",
        assignee: "",
        labels: ["Willkommen"],
        dueDate: "",
        order: 0,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
      {
        id: uid(),
        boardId: board.id,
        title: "Workflow an dein Team anpassen",
        description: "Über das Menü oben rechts kannst du Spalten (Status) hinzufügen, umbenennen, umfärben oder löschen.",
        status: todo.id,
        priority: "medium",
        assignee: "",
        labels: ["Tipp"],
        dueDate: "",
        order: 0,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
      {
        id: uid(),
        boardId: board.id,
        title: "Daten sichern per JSON-Export",
        description: "Exportiere jederzeit alle deine Boards als JSON-Datei und importiere sie später wieder — auch auf einem anderen Gerät.",
        status: progress ? progress.id : todo.id,
        priority: "high",
        assignee: "",
        labels: ["Backup"],
        dueDate: "",
        order: 0,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      },
    ];
    await TaskDB.putTasks(demo);
  }

  // ---------------------------------------------------------------------
  // Theme
  // ---------------------------------------------------------------------
  function applyTheme() {
    if (theme === "dark" || theme === "light") {
      document.documentElement.setAttribute("data-theme", theme);
    } else {
      document.documentElement.removeAttribute("data-theme");
    }
  }

  function toggleTheme() {
    const prefersDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
    const current = theme || (prefersDark ? "dark" : "light");
    theme = current === "dark" ? "light" : "dark";
    applyTheme();
    persistTheme();
  }

  // ---------------------------------------------------------------------
  // Boards
  // ---------------------------------------------------------------------
  async function renderBoardSwitcher() {
    document.getElementById("boardTitle").value = activeBoard().name;
    document.getElementById("boardLockBadge").classList.toggle("hidden", !activeBoard().secured);
    const list = document.getElementById("boardSwitcherList");
    list.innerHTML = "";
    const counts = await Promise.all(
      boards.map((b) => (b.secured ? Promise.resolve(null) : TaskDB.countTasksByBoard(b.id)))
    );
    boards.forEach((b, idx) => {
      const btn = document.createElement("button");
      btn.className = "board-switcher-item" + (b.id === activeBoardId ? " active" : "");
      const countHtml = b.secured
        ? `<span class="board-switcher-count" title="Passwortgeschützt">🔒</span>`
        : `<span class="board-switcher-count">${counts[idx]}</span>`;
      btn.innerHTML = `
        <span class="board-switcher-dot" style="background:${escapeHtml(b.color || "#6366f1")}"></span>
        <span class="board-switcher-name" title="${escapeHtml(b.name)}">${escapeHtml(b.name)}</span>
        ${countHtml}
      `;
      btn.addEventListener("click", () => switchBoard(b.id));
      list.appendChild(btn);
    });
  }

  async function switchBoard(id) {
    document.getElementById("boardSwitcherDropdown").classList.add("hidden");
    if (id === activeBoardId) return;
    activeBoardId = id;
    await persistActiveBoardId();

    filters.search = "";
    filters.priority = "";
    filters.assignee = "";
    document.getElementById("searchInput").value = "";
    document.getElementById("priorityFilter").value = "";

    await loadActiveBoardData();
  }

  async function quickNewBoard() {
    const board = {
      id: uid(),
      name: "Neues Board",
      color: nextBoardColor(boards.length),
      secured: false,
      columns: DEFAULT_COLUMNS(),
      order: boards.length ? Math.max(...boards.map((b) => b.order ?? 0)) + 1 : 0,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    boards.push(board);
    await TaskDB.putBoard(board);
    await switchBoard(board.id);
    showToast("Neues Board erstellt.");
  }

  async function addBoardFromModal() {
    const board = {
      id: uid(),
      name: "Neues Board",
      color: nextBoardColor(boards.length),
      secured: false,
      columns: DEFAULT_COLUMNS(),
      order: boards.length ? Math.max(...boards.map((b) => b.order ?? 0)) + 1 : 0,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    boards.push(board);
    await TaskDB.putBoard(board);
    renderBoardList();
    renderBoardSwitcher();
  }

  function openBoardsModal() {
    renderBoardList();
    document.getElementById("boardsModal").classList.remove("hidden");
  }

  function renderBoardList() {
    const list = document.getElementById("boardList");
    list.innerHTML = "";
    boards.forEach((b, idx) => {
      const item = document.createElement("div");
      item.className = "column-list-item";
      item.draggable = true;
      item.dataset.index = idx;
      item.innerHTML = `
        <span class="col-drag-handle">⠿</span>
        <input type="color" class="col-color" value="${escapeHtml(b.color || "#6366f1")}" title="Farbe" />
        <input type="text" class="col-name-input" value="${escapeHtml(b.name)}" maxlength="60" />
        ${b.secured ? '<span title="Passwortgeschützt">🔒</span>' : ""}
        <button class="col-delete" title="Board löschen">🗑️</button>
      `;

      item.querySelector(".col-color").addEventListener("input", async (e) => {
        b.color = e.target.value;
        await TaskDB.putBoard(b);
        renderBoardSwitcher();
      });
      item.querySelector(".col-name-input").addEventListener("input", (e) => {
        b.name = e.target.value;
      });
      item.querySelector(".col-name-input").addEventListener("change", async () => {
        b.name = b.name.trim() || "Unbenanntes Board";
        await TaskDB.putBoard(b);
        renderBoardList();
        renderBoardSwitcher();
      });
      item.querySelector(".col-delete").addEventListener("click", () => requestDeleteBoard(b.id));

      item.addEventListener("dragstart", () => {
        draggedBoardIndex = idx;
        setTimeout(() => item.classList.add("dragging"), 0);
      });
      item.addEventListener("dragend", () => item.classList.remove("dragging"));
      item.addEventListener("dragover", (e) => e.preventDefault());
      item.addEventListener("drop", async (e) => {
        e.preventDefault();
        if (draggedBoardIndex === null || draggedBoardIndex === idx) return;
        const rect = item.getBoundingClientRect();
        const before = e.clientY - rect.top < rect.height / 2;
        const moved = boards.splice(draggedBoardIndex, 1)[0];
        let target = idx;
        if (draggedBoardIndex < idx && !before) target = idx;
        else if (draggedBoardIndex < idx && before) target = idx - 1;
        else if (draggedBoardIndex > idx && !before) target = idx + 1;
        boards.splice(target, 0, moved);
        draggedBoardIndex = null;
        boards.forEach((bd, i) => {
          bd.order = i;
        });
        await TaskDB.putBoards(boards);
        renderBoardList();
        renderBoardSwitcher();
      });

      list.appendChild(item);
    });
  }

  function requestDeleteBoard(boardId) {
    if (boards.length <= 1) {
      showToast("Es muss mindestens ein Board geben.");
      return;
    }
    const b = boards.find((bb) => bb.id === boardId);
    showConfirm(
      "Board löschen?",
      `"${b.name}" und alle enthaltenen Aufgaben werden unwiderruflich gelöscht.`,
      async () => {
        await TaskDB.deleteTasksByBoard(boardId);
        await TaskDB.deleteBoard(boardId);
        boards = boards.filter((bb) => bb.id !== boardId);
        unlockedKeys.delete(boardId);
        if (activeBoardId === boardId) {
          activeBoardId = boards[0].id;
          await persistActiveBoardId();
          await loadActiveBoardData();
        }
        renderBoardList();
        renderBoardSwitcher();
        showToast("Board gelöscht.");
      }
    );
  }

  // ---------------------------------------------------------------------
  // Filtering
  // ---------------------------------------------------------------------
  function matchesFilters(task) {
    if (filters.priority && task.priority !== filters.priority) return false;
    if (filters.assignee && (task.assignee || "") !== filters.assignee) return false;
    if (filters.search) {
      const q = filters.search.toLowerCase();
      const haystack = [
        task.title,
        task.description,
        task.assignee,
        ...(task.labels || []),
      ]
        .join(" ")
        .toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    return true;
  }

  function renderAssigneeFilter() {
    const select = document.getElementById("assigneeFilter");
    const current = select.value;
    const names = Array.from(
      new Set(tasks.map((t) => (t.assignee || "").trim()).filter(Boolean))
    ).sort((a, b) => a.localeCompare(b));
    select.innerHTML =
      '<option value="">Alle Personen</option>' +
      names.map((n) => `<option value="${escapeHtml(n)}">${escapeHtml(n)}</option>`).join("");
    select.value = names.includes(current) ? current : "";
    filters.assignee = select.value;
  }

  // ---------------------------------------------------------------------
  // Rendering: Board
  // ---------------------------------------------------------------------
  function renderBoard() {
    const board = document.getElementById("board");
    board.innerHTML = "";

    const visibleTasks = tasks.filter(matchesFilters);
    const anyFilterActive = filters.search || filters.priority || filters.assignee;
    document.getElementById("emptyState").classList.toggle(
      "hidden",
      !(anyFilterActive && visibleTasks.length === 0 && tasks.length > 0)
    );

    columns.forEach((col) => {
      board.appendChild(renderColumn(col, visibleTasks));
    });
  }

  function renderColumn(col, visibleTasks) {
    const colTasks = visibleTasks
      .filter((t) => t.status === col.id)
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0));

    const el = document.createElement("div");
    el.className = "column";
    el.dataset.colId = col.id;

    const header = document.createElement("div");
    header.className = "column-header";
    header.innerHTML = `
      <span class="column-dot" style="background:${escapeHtml(col.color)}"></span>
      <span class="column-name" title="${escapeHtml(col.name)}">${escapeHtml(col.name)}</span>
      <span class="column-count">${colTasks.length}</span>
      <button class="column-add" title="Aufgabe in ${escapeHtml(col.name)} hinzufügen">+</button>
    `;
    header.querySelector(".column-add").addEventListener("click", () => openTaskModal(null, col.id));
    el.appendChild(header);

    const cardsWrap = document.createElement("div");
    cardsWrap.className = "column-cards";
    cardsWrap.dataset.colId = col.id;

    if (colTasks.length === 0) {
      const hint = document.createElement("div");
      hint.className = "column-empty-hint";
      hint.textContent = "Keine Aufgaben — Karte hierher ziehen oder + klicken";
      cardsWrap.appendChild(hint);
    } else {
      colTasks.forEach((task) => cardsWrap.appendChild(renderCard(task)));
    }

    wireColumnDnD(cardsWrap);
    el.appendChild(cardsWrap);
    return el;
  }

  function renderCard(task) {
    const card = document.createElement("div");
    card.className = "card";
    card.draggable = true;
    card.dataset.taskId = task.id;

    const labelsHtml = (task.labels || [])
      .map((l) => `<span class="card-label">${escapeHtml(l)}</span>`)
      .join("");

    const priorityMeta = {
      urgent: { icon: "🔴", label: "Dringend" },
      high: { icon: "🟠", label: "Hoch" },
      medium: { icon: "🟡", label: "Mittel" },
      low: { icon: "🟢", label: "Niedrig" },
    }[task.priority] || { icon: "🟡", label: "Mittel" };

    const overdue = task.dueDate && task.dueDate < todayStr();

    card.innerHTML = `
      ${labelsHtml ? `<div class="card-labels">${labelsHtml}</div>` : ""}
      <div class="card-title">${escapeHtml(task.title)}</div>
      ${task.description ? `<div class="card-desc">${escapeHtml(task.description)}</div>` : ""}
      <div class="card-footer">
        <div class="card-footer-left">
          <span class="priority-badge priority-${task.priority}">${priorityMeta.icon}</span>
          ${task.dueDate ? `<span class="due-badge ${overdue ? "overdue" : ""}">📅 ${formatDate(task.dueDate)}</span>` : ""}
        </div>
        ${task.assignee ? `<span class="avatar" title="${escapeHtml(task.assignee)}">${escapeHtml(initials(task.assignee))}</span>` : ""}
      </div>
    `;

    card.addEventListener("click", () => openTaskModal(task.id));

    card.addEventListener("dragstart", (e) => {
      draggedTaskId = task.id;
      e.dataTransfer.effectAllowed = "move";
      e.dataTransfer.setData("text/plain", task.id);
      card.classList.add("dragging");
    });
    card.addEventListener("dragend", () => {
      card.classList.remove("dragging");
      document.querySelectorAll(".column").forEach((c) => c.classList.remove("drag-over"));
      draggedTaskId = null;
    });

    return card;
  }

  function wireColumnDnD(cardsWrap) {
    cardsWrap.addEventListener("dragover", (e) => {
      if (!draggedTaskId) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      cardsWrap.closest(".column").classList.add("drag-over");

      const dragging = cardsWrap.querySelector(".card.dragging");
      const afterEl = getDragAfterElement(cardsWrap, e.clientY);
      const emptyHint = cardsWrap.querySelector(".column-empty-hint");
      if (emptyHint) emptyHint.remove();
      if (!dragging) return;
      if (afterEl == null) {
        cardsWrap.appendChild(dragging);
      } else {
        cardsWrap.insertBefore(dragging, afterEl);
      }
    });

    cardsWrap.addEventListener("dragleave", (e) => {
      if (e.target === cardsWrap) cardsWrap.closest(".column").classList.remove("drag-over");
    });

    cardsWrap.addEventListener("drop", async (e) => {
      e.preventDefault();
      cardsWrap.closest(".column").classList.remove("drag-over");
      if (!draggedTaskId) return;
      const dragging = document.querySelector(".card.dragging");
      if (dragging && dragging.parentElement !== cardsWrap) {
        cardsWrap.querySelector(".column-empty-hint")?.remove();
        cardsWrap.appendChild(dragging);
      }
      const newColId = cardsWrap.dataset.colId;
      await finalizeDrop(newColId, cardsWrap);
    });
  }

  function getDragAfterElement(container, y) {
    const els = [...container.querySelectorAll(".card:not(.dragging)")];
    return els.reduce(
      (closest, child) => {
        const box = child.getBoundingClientRect();
        const offset = y - box.top - box.height / 2;
        if (offset < 0 && offset > closest.offset) {
          return { offset, element: child };
        }
        return closest;
      },
      { offset: Number.NEGATIVE_INFINITY, element: null }
    ).element;
  }

  async function finalizeDrop(newColId, cardsWrap) {
    const orderedIds = [...cardsWrap.querySelectorAll(".card")].map((c) => c.dataset.taskId);
    const changed = [];
    orderedIds.forEach((id, idx) => {
      const t = tasks.find((tt) => tt.id === id);
      if (!t) return;
      t.status = newColId;
      t.order = idx;
      t.updatedAt = Date.now();
      changed.push(t);
    });
    await persistUpdatedTasks(changed);
    renderBoard();
  }

  // ---------------------------------------------------------------------
  // Task Modal
  // ---------------------------------------------------------------------
  function populateStatusSelect() {
    const select = document.getElementById("taskFieldStatus");
    select.innerHTML = columns
      .map((c) => `<option value="${c.id}">${escapeHtml(c.name)}</option>`)
      .join("");
  }

  function openTaskModal(taskId, presetStatus) {
    if (isActiveBoardLocked()) {
      showToast("Bitte zuerst das Board entsperren.");
      return;
    }
    editingTaskId = taskId || null;
    populateStatusSelect();

    const titleEl = document.getElementById("taskModalTitle");
    const deleteBtn = document.getElementById("btnDeleteTask");
    const meta = document.getElementById("taskMeta");

    if (editingTaskId) {
      const task = tasks.find((t) => t.id === editingTaskId);
      titleEl.textContent = "Aufgabe bearbeiten";
      document.getElementById("taskFieldTitle").value = task.title || "";
      document.getElementById("taskFieldDesc").value = task.description || "";
      document.getElementById("taskFieldStatus").value = task.status;
      document.getElementById("taskFieldPriority").value = task.priority || "medium";
      document.getElementById("taskFieldAssignee").value = task.assignee || "";
      document.getElementById("taskFieldDue").value = task.dueDate || "";
      document.getElementById("taskFieldLabels").value = (task.labels || []).join(", ");
      deleteBtn.classList.remove("hidden");
      meta.textContent = `Erstellt: ${new Date(task.createdAt).toLocaleString("de-DE")} · Zuletzt geändert: ${new Date(task.updatedAt).toLocaleString("de-DE")}`;
    } else {
      titleEl.textContent = "Neue Aufgabe";
      document.getElementById("taskFieldTitle").value = "";
      document.getElementById("taskFieldDesc").value = "";
      document.getElementById("taskFieldStatus").value = presetStatus || (columns[0] && columns[0].id) || "";
      document.getElementById("taskFieldPriority").value = "medium";
      document.getElementById("taskFieldAssignee").value = "";
      document.getElementById("taskFieldDue").value = "";
      document.getElementById("taskFieldLabels").value = "";
      deleteBtn.classList.add("hidden");
      meta.textContent = "";
    }

    document.getElementById("taskModal").classList.remove("hidden");
    setTimeout(() => document.getElementById("taskFieldTitle").focus(), 30);
  }

  function closeTaskModal() {
    document.getElementById("taskModal").classList.add("hidden");
    editingTaskId = null;
  }

  async function saveTaskFromModal() {
    const title = document.getElementById("taskFieldTitle").value.trim();
    if (!title) {
      showToast("Bitte einen Titel eingeben.");
      document.getElementById("taskFieldTitle").focus();
      return;
    }
    const status = document.getElementById("taskFieldStatus").value;
    const priority = document.getElementById("taskFieldPriority").value;
    const assignee = document.getElementById("taskFieldAssignee").value.trim();
    const dueDate = document.getElementById("taskFieldDue").value;
    const description = document.getElementById("taskFieldDesc").value.trim();
    const labels = parseLabels(document.getElementById("taskFieldLabels").value);

    if (editingTaskId) {
      const task = tasks.find((t) => t.id === editingTaskId);
      const statusChanged = task.status !== status;
      Object.assign(task, { title, description, status, priority, assignee, dueDate, labels });
      if (statusChanged) task.order = nextOrderInColumn(status);
      task.updatedAt = Date.now();
      await persistNewOrUpdatedTask(task);
    } else {
      const task = {
        id: uid(),
        boardId: activeBoardId,
        title,
        description,
        status,
        priority,
        assignee,
        dueDate,
        labels,
        order: nextOrderInColumn(status),
        createdAt: Date.now(),
        updatedAt: Date.now(),
      };
      tasks.push(task);
      await persistNewOrUpdatedTask(task);
    }

    closeTaskModal();
    renderAssigneeFilter();
    renderBoard();
    renderBoardSwitcher();
    showToast("Aufgabe gespeichert.");
  }

  async function deleteCurrentTask() {
    if (!editingTaskId) return;
    const id = editingTaskId;
    showConfirm("Aufgabe löschen?", "Diese Aktion kann nicht rückgängig gemacht werden.", async () => {
      tasks = tasks.filter((t) => t.id !== id);
      await persistDeletedTask(id);
      closeTaskModal();
      renderAssigneeFilter();
      renderBoard();
      renderBoardSwitcher();
      showToast("Aufgabe gelöscht.");
    });
  }

  // ---------------------------------------------------------------------
  // Workflow (columns) modal — edits the active board's columns
  // ---------------------------------------------------------------------
  function openWorkflowModal() {
    if (isActiveBoardLocked()) {
      showToast("Bitte zuerst das Board entsperren.");
      return;
    }
    renderColumnList();
    document.getElementById("workflowModal").classList.remove("hidden");
  }

  function renderColumnList() {
    const list = document.getElementById("columnList");
    list.innerHTML = "";
    columns.forEach((col, idx) => {
      const item = document.createElement("div");
      item.className = "column-list-item";
      item.draggable = true;
      item.dataset.index = idx;
      item.innerHTML = `
        <span class="col-drag-handle">⠿</span>
        <input type="color" class="col-color" value="${escapeHtml(col.color)}" title="Farbe" />
        <input type="text" class="col-name-input" value="${escapeHtml(col.name)}" maxlength="40" />
        <button class="col-delete" title="Spalte löschen">🗑️</button>
      `;

      item.querySelector(".col-color").addEventListener("input", (e) => {
        col.color = e.target.value;
        persistColumns();
        renderBoard();
      });
      item.querySelector(".col-name-input").addEventListener("input", (e) => {
        col.name = e.target.value;
      });
      item.querySelector(".col-name-input").addEventListener("change", () => {
        persistColumns();
        renderBoard();
      });
      item.querySelector(".col-delete").addEventListener("click", () => requestDeleteColumn(col.id));

      item.addEventListener("dragstart", () => {
        draggedColIndex = idx;
        setTimeout(() => item.classList.add("dragging"), 0);
      });
      item.addEventListener("dragend", () => item.classList.remove("dragging"));
      item.addEventListener("dragover", (e) => e.preventDefault());
      item.addEventListener("drop", (e) => {
        e.preventDefault();
        if (draggedColIndex === null || draggedColIndex === idx) return;
        const rect = item.getBoundingClientRect();
        const before = e.clientY - rect.top < rect.height / 2;
        const moved = columns.splice(draggedColIndex, 1)[0];
        let target = idx;
        if (draggedColIndex < idx && !before) target = idx;
        else if (draggedColIndex < idx && before) target = idx - 1;
        else if (draggedColIndex > idx && !before) target = idx + 1;
        columns.splice(target, 0, moved);
        draggedColIndex = null;
        persistColumns();
        renderColumnList();
        renderBoard();
      });

      list.appendChild(item);
    });
  }

  function requestDeleteColumn(colId) {
    if (columns.length <= 1) {
      showToast("Es muss mindestens eine Spalte geben.");
      return;
    }
    const count = tasks.filter((t) => t.status === colId).length;
    const col = columns.find((c) => c.id === colId);
    const message =
      count > 0
        ? `"${col.name}" enthält ${count} Aufgabe(n). Diese werden in die erste verbleibende Spalte verschoben.`
        : `Spalte "${col.name}" wirklich löschen?`;
    showConfirm("Spalte löschen?", message, async () => {
      const remaining = columns.filter((c) => c.id !== colId);
      const fallback = remaining[0];
      const affected = [];
      tasks.forEach((t) => {
        if (t.status === colId) {
          t.status = fallback.id;
          t.order = nextOrderInColumn(fallback.id);
          t.updatedAt = Date.now();
          affected.push(t);
        }
      });
      if (affected.length) await persistUpdatedTasks(affected);
      columns = remaining;
      await persistColumns();
      renderColumnList();
      renderBoard();
      showToast("Spalte gelöscht.");
    });
  }

  function addColumn() {
    const color = nextBoardColor(columns.length);
    columns.push({ id: uid(), name: "Neue Spalte", color });
    persistColumns();
    renderColumnList();
    renderBoard();
  }

  // ---------------------------------------------------------------------
  // Confirm modal (generic)
  // ---------------------------------------------------------------------
  function showConfirm(title, message, onConfirm) {
    document.getElementById("confirmTitle").textContent = title;
    document.getElementById("confirmMessage").textContent = message;
    confirmCallback = onConfirm;
    document.getElementById("confirmModal").classList.remove("hidden");
  }

  // ---------------------------------------------------------------------
  // Export / Import — operates on ALL boards (full backup)
  // ---------------------------------------------------------------------
  async function exportData() {
    const allTasks = await TaskDB.getAllTasks();
    const payload = {
      app: "TaskFlow",
      version: 2,
      exportedAt: new Date().toISOString(),
      activeBoardId,
      boards,
      tasks: allTasks,
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const stamp = new Date().toISOString().slice(0, 10);
    a.href = url;
    a.download = `taskflow-export-${stamp}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast("Export heruntergeladen.");
  }

  function triggerImport() {
    document.getElementById("importFile").click();
  }

  async function handleImportFile(e) {
    const file = e.target.files[0];
    e.target.value = "";
    if (!file) return;

    let data;
    try {
      const text = await file.text();
      data = JSON.parse(text);
    } catch (err) {
      showToast("Ungültige JSON-Datei.");
      return;
    }

    // Support both the current multi-board export format and the older
    // single-board format, normalized into a list of {board, tasks} pairs.
    let importList = [];
    if (Array.isArray(data?.boards)) {
      importList = data.boards.map((b) => ({
        board: b,
        tasks: b.secured ? [] : (data.tasks || []).filter((t) => t.boardId === b.id),
      }));
    } else if (Array.isArray(data?.columns) && Array.isArray(data?.tasks)) {
      importList = [
        {
          board: { name: data.boardTitle || "Importiertes Board", columns: data.columns },
          tasks: data.tasks,
        },
      ];
    } else {
      showToast("Diese Datei enthält kein gültiges TaskFlow-Board.");
      return;
    }

    const totalTasks = importList.reduce((sum, ib) => sum + ib.tasks.length, 0);
    showConfirm(
      "Boards importieren?",
      `${importList.length} Board(s) mit insgesamt ${totalTasks} Aufgabe(n) werden als neue Board(s) hinzugefügt. Bestehende Boards bleiben erhalten.`,
      async () => {
        const newBoards = [];
        const newTasks = [];

        importList.forEach(({ board, tasks: srcTasks }, i) => {
          const newBoardId = uid();

          if (board.secured) {
            // Secured boards stay ciphertext end-to-end — no password needed
            // to import, and none of the internal column ids need remapping
            // since they're only ever referenced from inside the cipher.
            newBoards.push({
              id: newBoardId,
              name: board.name || "Importiertes Board",
              color: board.color || nextBoardColor(boards.length + i),
              secured: true,
              salt: board.salt,
              iv: board.iv,
              cipher: board.cipher,
              order: boards.length + i,
              createdAt: Date.now(),
              updatedAt: Date.now(),
            });
            return;
          }

          const colIdMap = new Map();
          const newColumns = (Array.isArray(board.columns) && board.columns.length ? board.columns : DEFAULT_COLUMNS()).map((c) => {
            const newColId = uid();
            if (c.id) colIdMap.set(c.id, newColId);
            return { id: newColId, name: c.name || "Spalte", color: c.color || "#6366f1" };
          });
          const newBoard = {
            id: newBoardId,
            name: board.name || "Importiertes Board",
            color: board.color || nextBoardColor(boards.length + i),
            secured: false,
            columns: newColumns,
            order: boards.length + i,
            createdAt: Date.now(),
            updatedAt: Date.now(),
          };
          newBoards.push(newBoard);

          srcTasks.forEach((t) => {
            newTasks.push({
              id: uid(),
              boardId: newBoardId,
              title: t.title || "Unbenannt",
              description: t.description || "",
              status: colIdMap.get(t.status) || newColumns[0].id,
              priority: ["urgent", "high", "medium", "low"].includes(t.priority) ? t.priority : "medium",
              assignee: t.assignee || "",
              dueDate: t.dueDate || "",
              labels: Array.isArray(t.labels) ? t.labels : [],
              order: typeof t.order === "number" ? t.order : 0,
              createdAt: t.createdAt || Date.now(),
              updatedAt: Date.now(),
            });
          });
        });

        boards.push(...newBoards);
        await TaskDB.putBoards(newBoards);
        await TaskDB.putTasks(newTasks);

        activeBoardId = newBoards[0].id;
        await persistActiveBoardId();
        await loadActiveBoardData();
        showToast(`${newBoards.length} Board(s) importiert.`);
      }
    );
  }

  async function clearAllData() {
    showConfirm(
      "Alle Daten löschen?",
      "Alle Boards, Aufgaben und Einstellungen werden unwiderruflich gelöscht.",
      async () => {
        await TaskDB.clearTasks();
        await TaskDB.clearBoards();
        await TaskDB.clearMeta();
        unlockedKeys.clear();

        const board = {
          id: uid(),
          name: "Mein Board",
          color: BOARD_PALETTE[0],
          secured: false,
          columns: DEFAULT_COLUMNS(),
          order: 0,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        };
        await TaskDB.putBoard(board);
        await seedDemoData(board);

        boards = [board];
        activeBoardId = board.id;
        await persistActiveBoardId();
        await loadActiveBoardData();
        showToast("Alle Daten gelöscht.");
      }
    );
  }

  // ---------------------------------------------------------------------
  // Security menu (rebuilt each time the ⋮ menu opens, since it depends on
  // whether the active board is secured / currently unlocked)
  // ---------------------------------------------------------------------
  function renderSecurityMenuItems() {
    const container = document.getElementById("securityMenuItems");
    const board = activeBoard();
    const unlocked = !board.secured || unlockedKeys.has(board.id);

    let html = "";
    if (!board.secured) {
      html += `<button id="btnSecureBoard" class="menu-item">🔒 Board mit Passwort sichern</button>`;
    } else if (unlocked) {
      html += `<button id="btnChangePassword" class="menu-item">🔑 Passwort ändern</button>`;
      html += `<button id="btnRemovePassword" class="menu-item">🔓 Passwort entfernen</button>`;
      html += `<button id="btnLockBoard" class="menu-item">🔒 Board sperren</button>`;
    }
    container.innerHTML = html;

    document.getElementById("btnSecureBoard")?.addEventListener("click", () => {
      document.getElementById("menuDropdown").classList.add("hidden");
      if (!cryptoAvailable()) {
        showToast("Verschlüsselung wird in diesem Browser-Kontext nicht unterstützt.");
        return;
      }
      openPasswordModal("secure");
    });
    document.getElementById("btnChangePassword")?.addEventListener("click", () => {
      document.getElementById("menuDropdown").classList.add("hidden");
      openPasswordModal("change");
    });
    document.getElementById("btnRemovePassword")?.addEventListener("click", () => {
      document.getElementById("menuDropdown").classList.add("hidden");
      showConfirm("Passwort entfernen?", "Das Board wird wieder unverschlüsselt gespeichert.", async () => {
        await removePasswordFromActiveBoard();
        renderBoardSwitcher();
        showToast("Passwort entfernt.");
      });
    });
    document.getElementById("btnLockBoard")?.addEventListener("click", () => {
      document.getElementById("menuDropdown").classList.add("hidden");
      lockActiveBoard();
    });
  }

  function openPasswordModal(mode) {
    passwordModalMode = mode;
    document.getElementById("passwordModalTitle").textContent = mode === "secure" ? "Board sichern" : "Passwort ändern";
    document.getElementById("passwordModalHint").textContent =
      mode === "secure"
        ? "Lege ein Passwort fest, um dieses Board zu verschlüsseln. Ohne dieses Passwort sind die Daten nicht wiederherstellbar."
        : "Lege ein neues Passwort für dieses Board fest.";
    document.getElementById("pwField1").value = "";
    document.getElementById("pwField2").value = "";
    document.getElementById("passwordModalError").classList.add("hidden");
    document.getElementById("passwordModal").classList.remove("hidden");
    setTimeout(() => document.getElementById("pwField1").focus(), 30);
  }

  async function savePasswordModal() {
    const pw1 = document.getElementById("pwField1").value;
    const pw2 = document.getElementById("pwField2").value;
    const errorEl = document.getElementById("passwordModalError");

    if (!pw1 || pw1.length < 4) {
      errorEl.textContent = "Bitte ein Passwort mit mindestens 4 Zeichen eingeben.";
      errorEl.classList.remove("hidden");
      return;
    }
    if (pw1 !== pw2) {
      errorEl.textContent = "Die Passwörter stimmen nicht überein.";
      errorEl.classList.remove("hidden");
      return;
    }

    if (passwordModalMode === "secure") {
      await secureActiveBoardWithPassword(pw1);
      showToast("Board gesichert.");
    } else {
      await changeActiveBoardPassword(pw1);
      showToast("Passwort geändert.");
    }
    document.getElementById("passwordModal").classList.add("hidden");
    renderBoardSwitcher();
  }

  // ---------------------------------------------------------------------
  // Event wiring
  // ---------------------------------------------------------------------
  function wireEvents() {
    document.getElementById("btnNewTask").addEventListener("click", () => openTaskModal(null, columns[0]?.id));
    document.getElementById("btnSaveTask").addEventListener("click", saveTaskFromModal);
    document.getElementById("btnDeleteTask").addEventListener("click", deleteCurrentTask);

    document.getElementById("btnMenu").addEventListener("click", (e) => {
      e.stopPropagation();
      document.getElementById("boardSwitcherDropdown").classList.add("hidden");
      renderSecurityMenuItems();
      document.getElementById("menuDropdown").classList.toggle("hidden");
    });
    document.getElementById("btnBoardSwitcher").addEventListener("click", (e) => {
      e.stopPropagation();
      document.getElementById("menuDropdown").classList.add("hidden");
      document.getElementById("boardSwitcherDropdown").classList.toggle("hidden");
    });
    document.addEventListener("click", () => {
      document.getElementById("menuDropdown").classList.add("hidden");
      document.getElementById("boardSwitcherDropdown").classList.add("hidden");
    });

    document.getElementById("btnQuickNewBoard").addEventListener("click", () => quickNewBoard());
    document.getElementById("btnManageBoards").addEventListener("click", () => {
      document.getElementById("boardSwitcherDropdown").classList.add("hidden");
      openBoardsModal();
    });
    document.getElementById("btnAddBoard").addEventListener("click", addBoardFromModal);

    document.getElementById("btnWorkflow").addEventListener("click", () => {
      document.getElementById("menuDropdown").classList.add("hidden");
      openWorkflowModal();
    });
    document.getElementById("btnExport").addEventListener("click", () => {
      document.getElementById("menuDropdown").classList.add("hidden");
      exportData();
    });
    document.getElementById("btnImport").addEventListener("click", () => {
      document.getElementById("menuDropdown").classList.add("hidden");
      triggerImport();
    });
    document.getElementById("btnTheme").addEventListener("click", () => {
      document.getElementById("menuDropdown").classList.add("hidden");
      toggleTheme();
    });
    document.getElementById("btnClearAll").addEventListener("click", () => {
      document.getElementById("menuDropdown").classList.add("hidden");
      clearAllData();
    });
    document.getElementById("importFile").addEventListener("change", handleImportFile);
    document.getElementById("btnAddColumn").addEventListener("click", addColumn);

    document.getElementById("btnPasswordModalSave").addEventListener("click", savePasswordModal);
    document.getElementById("pwField2").addEventListener("keydown", (e) => {
      if (e.key === "Enter") savePasswordModal();
    });

    document.getElementById("boardTitle").addEventListener("change", async (e) => {
      const board = activeBoard();
      board.name = e.target.value.trim() || "Mein Board";
      e.target.value = board.name;
      await saveActiveBoard();
      renderBoardSwitcher();
    });

    document.getElementById("searchInput").addEventListener("input", (e) => {
      filters.search = e.target.value.trim();
      renderBoard();
    });
    document.getElementById("priorityFilter").addEventListener("change", (e) => {
      filters.priority = e.target.value;
      renderBoard();
    });
    document.getElementById("assigneeFilter").addEventListener("change", (e) => {
      filters.assignee = e.target.value;
      renderBoard();
    });

    document.getElementById("confirmOk").addEventListener("click", () => {
      const cb = confirmCallback;
      confirmCallback = null;
      document.getElementById("confirmModal").classList.add("hidden");
      if (cb) cb();
    });

    document.querySelectorAll("[data-close]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.target.closest(".modal-overlay").classList.add("hidden");
      });
    });
    document.querySelectorAll(".modal-overlay").forEach((overlay) => {
      overlay.addEventListener("click", (e) => {
        if (e.target === overlay) overlay.classList.add("hidden");
      });
    });

    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        document.querySelectorAll(".modal-overlay:not(.hidden)").forEach((m) => m.classList.add("hidden"));
      }
      if ((e.key === "Enter") && e.ctrlKey && !document.getElementById("taskModal").classList.contains("hidden")) {
        saveTaskFromModal();
      }
    });
  }

  // ---------------------------------------------------------------------
  // Boot
  // ---------------------------------------------------------------------
  document.addEventListener("DOMContentLoaded", () => {
    wireEvents();
    init().catch((err) => {
      console.error(err);
      showToast("Fehler beim Laden der Datenbank.");
    });
  });
})();
