/* TaskFlow — 100% lokale Aufgabenverwaltung. Kein Build-Schritt, kein Server,
 * kein Tracking. Alle Daten leben in IndexedDB im Browser. */

(() => {
  "use strict";

  // ---------------------------------------------------------------------
  // State
  // ---------------------------------------------------------------------
  let tasks = [];
  let columns = [];
  let boardTitle = "Mein Board";
  let theme = null; // 'light' | 'dark' | null (system)
  let editingTaskId = null;
  let defaultNewStatus = null;
  let confirmCallback = null;
  let draggedTaskId = null;
  let draggedColIndex = null;

  const filters = { search: "", priority: "", assignee: "" };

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

  // ---------------------------------------------------------------------
  // Persistence
  // ---------------------------------------------------------------------
  async function persistColumns() {
    await TaskDB.setMeta("columns", columns);
  }
  async function persistBoardTitle() {
    await TaskDB.setMeta("boardTitle", boardTitle);
  }
  async function persistTheme() {
    await TaskDB.setMeta("theme", theme);
  }

  async function init() {
    columns = (await TaskDB.getMeta("columns")) || DEFAULT_COLUMNS();
    if (!(await TaskDB.getMeta("columns"))) await persistColumns();

    boardTitle = (await TaskDB.getMeta("boardTitle")) ?? "Mein Board";
    theme = (await TaskDB.getMeta("theme")) ?? null;
    applyTheme();

    tasks = await TaskDB.getAllTasks();

    const seeded = await TaskDB.getMeta("seeded");
    if (!seeded && tasks.length === 0) {
      await seedDemoData();
      tasks = await TaskDB.getAllTasks();
      await TaskDB.setMeta("seeded", true);
    }

    document.getElementById("boardTitle").value = boardTitle;
    renderAssigneeFilter();
    renderBoard();
  }

  async function seedDemoData() {
    const [backlog, todo, progress] = columns;
    const demo = [
      {
        id: uid(),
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
        title: "Daten sichern per JSON-Export",
        description: "Exportiere jederzeit dein komplettes Board als JSON-Datei und importiere es später wieder — auch auf einem anderen Gerät.",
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
    if (names.includes(current)) select.value = current;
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
      const wasStatus = t.status;
      t.status = newColId;
      t.order = idx;
      if (wasStatus !== newColId || true) t.updatedAt = Date.now();
      changed.push(t);
    });
    await TaskDB.putTasks(changed);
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
      await TaskDB.putTask(task);
    } else {
      const task = {
        id: uid(),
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
      await TaskDB.putTask(task);
    }

    closeTaskModal();
    renderAssigneeFilter();
    renderBoard();
    showToast("Aufgabe gespeichert.");
  }

  async function deleteCurrentTask() {
    if (!editingTaskId) return;
    const id = editingTaskId;
    showConfirm("Aufgabe löschen?", "Diese Aktion kann nicht rückgängig gemacht werden.", async () => {
      tasks = tasks.filter((t) => t.id !== id);
      await TaskDB.deleteTask(id);
      closeTaskModal();
      renderAssigneeFilter();
      renderBoard();
      showToast("Aufgabe gelöscht.");
    });
  }

  // ---------------------------------------------------------------------
  // Workflow (columns) modal
  // ---------------------------------------------------------------------
  function openWorkflowModal() {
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
      if (affected.length) await TaskDB.putTasks(affected);
      columns = remaining;
      await persistColumns();
      renderColumnList();
      renderBoard();
      showToast("Spalte gelöscht.");
    });
  }

  function addColumn() {
    const palette = ["#6366f1", "#22a75f", "#f59e0b", "#a855f7", "#e64c4c", "#0ea5e9", "#94a3b8"];
    const color = palette[columns.length % palette.length];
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
  // Export / Import
  // ---------------------------------------------------------------------
  function exportData() {
    const payload = {
      app: "TaskFlow",
      version: 1,
      exportedAt: new Date().toISOString(),
      boardTitle,
      columns,
      tasks,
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

    if (!data || !Array.isArray(data.tasks) || !Array.isArray(data.columns)) {
      showToast("Diese Datei enthält kein gültiges TaskFlow-Board.");
      return;
    }

    showConfirm(
      "Board importieren?",
      `Das aktuelle Board wird durch die Datei ersetzt (${data.tasks.length} Aufgabe(n), ${data.columns.length} Spalte(n)). Fortfahren?`,
      async () => {
        await TaskDB.clearTasks();
        await TaskDB.clearMeta();

        columns = data.columns.map((c) => ({
          id: c.id || uid(),
          name: c.name || "Spalte",
          color: c.color || "#6366f1",
        }));
        tasks = data.tasks.map((t) => ({
          id: t.id || uid(),
          title: t.title || "Unbenannt",
          description: t.description || "",
          status: t.status || columns[0].id,
          priority: ["urgent", "high", "medium", "low"].includes(t.priority) ? t.priority : "medium",
          assignee: t.assignee || "",
          dueDate: t.dueDate || "",
          labels: Array.isArray(t.labels) ? t.labels : [],
          order: typeof t.order === "number" ? t.order : 0,
          createdAt: t.createdAt || Date.now(),
          updatedAt: t.updatedAt || Date.now(),
        }));
        boardTitle = data.boardTitle || "Mein Board";

        await persistColumns();
        await persistBoardTitle();
        await TaskDB.setMeta("seeded", true);
        await TaskDB.setMeta("theme", theme);
        await TaskDB.putTasks(tasks);

        document.getElementById("boardTitle").value = boardTitle;
        renderAssigneeFilter();
        renderBoard();
        showToast("Board importiert.");
      }
    );
  }

  async function clearAllData() {
    showConfirm(
      "Alle Daten löschen?",
      "Alle Aufgaben und Einstellungen werden unwiderruflich gelöscht.",
      async () => {
        await TaskDB.clearTasks();
        await TaskDB.clearMeta();
        tasks = [];
        columns = DEFAULT_COLUMNS();
        boardTitle = "Mein Board";
        await persistColumns();
        await persistBoardTitle();
        await TaskDB.setMeta("seeded", true);
        document.getElementById("boardTitle").value = boardTitle;
        renderAssigneeFilter();
        renderBoard();
        showToast("Alle Daten gelöscht.");
      }
    );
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
      document.getElementById("menuDropdown").classList.toggle("hidden");
    });
    document.addEventListener("click", () => document.getElementById("menuDropdown").classList.add("hidden"));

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

    document.getElementById("boardTitle").addEventListener("change", (e) => {
      boardTitle = e.target.value.trim() || "Mein Board";
      e.target.value = boardTitle;
      persistBoardTitle();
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
