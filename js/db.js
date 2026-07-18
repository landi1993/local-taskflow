/* Minimal IndexedDB wrapper for TaskFlow. Plain script (no modules) so the
 * app also works when opened directly from disk via file://. */

const DB_NAME = "taskflow-db";
const DB_VERSION = 2;
const STORE_TASKS = "tasks";
const STORE_META = "meta";
const STORE_BOARDS = "boards";

const TaskDB = (() => {
  let dbPromise = null;

  function open() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        let taskStore;
        if (!db.objectStoreNames.contains(STORE_TASKS)) {
          taskStore = db.createObjectStore(STORE_TASKS, { keyPath: "id" });
          taskStore.createIndex("status", "status", { unique: false });
        } else {
          taskStore = e.target.transaction.objectStore(STORE_TASKS);
        }
        if (!taskStore.indexNames.contains("boardId")) {
          taskStore.createIndex("boardId", "boardId", { unique: false });
        }
        if (!db.objectStoreNames.contains(STORE_META)) {
          db.createObjectStore(STORE_META, { keyPath: "key" });
        }
        if (!db.objectStoreNames.contains(STORE_BOARDS)) {
          db.createObjectStore(STORE_BOARDS, { keyPath: "id" });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return dbPromise;
  }

  function tx(storeName, mode) {
    return open().then((db) => db.transaction(storeName, mode).objectStore(storeName));
  }

  function reqToPromise(req) {
    return new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  return {
    async getAllTasks() {
      const store = await tx(STORE_TASKS, "readonly");
      return reqToPromise(store.getAll());
    },
    async getTasksByBoard(boardId) {
      const store = await tx(STORE_TASKS, "readonly");
      return reqToPromise(store.index("boardId").getAll(boardId));
    },
    async countTasksByBoard(boardId) {
      const store = await tx(STORE_TASKS, "readonly");
      return reqToPromise(store.index("boardId").count(boardId));
    },
    async putTask(task) {
      const store = await tx(STORE_TASKS, "readwrite");
      return reqToPromise(store.put(task));
    },
    async putTasks(tasks) {
      const store = await tx(STORE_TASKS, "readwrite");
      for (const t of tasks) store.put(t);
      return new Promise((resolve, reject) => {
        store.transaction.oncomplete = () => resolve();
        store.transaction.onerror = () => reject(store.transaction.error);
      });
    },
    async deleteTask(id) {
      const store = await tx(STORE_TASKS, "readwrite");
      return reqToPromise(store.delete(id));
    },
    async deleteTasksByBoard(boardId) {
      const store = await tx(STORE_TASKS, "readwrite");
      const ids = await reqToPromise(store.index("boardId").getAllKeys(boardId));
      ids.forEach((id) => store.delete(id));
      return new Promise((resolve, reject) => {
        store.transaction.oncomplete = () => resolve();
        store.transaction.onerror = () => reject(store.transaction.error);
      });
    },
    async clearTasks() {
      const store = await tx(STORE_TASKS, "readwrite");
      return reqToPromise(store.clear());
    },
    async getAllBoards() {
      const store = await tx(STORE_BOARDS, "readonly");
      return reqToPromise(store.getAll());
    },
    async putBoard(board) {
      const store = await tx(STORE_BOARDS, "readwrite");
      return reqToPromise(store.put(board));
    },
    async putBoards(boards) {
      const store = await tx(STORE_BOARDS, "readwrite");
      for (const b of boards) store.put(b);
      return new Promise((resolve, reject) => {
        store.transaction.oncomplete = () => resolve();
        store.transaction.onerror = () => reject(store.transaction.error);
      });
    },
    async deleteBoard(id) {
      const store = await tx(STORE_BOARDS, "readwrite");
      return reqToPromise(store.delete(id));
    },
    async clearBoards() {
      const store = await tx(STORE_BOARDS, "readwrite");
      return reqToPromise(store.clear());
    },
    async getMeta(key) {
      const store = await tx(STORE_META, "readonly");
      const result = await reqToPromise(store.get(key));
      return result ? result.value : undefined;
    },
    async setMeta(key, value) {
      const store = await tx(STORE_META, "readwrite");
      return reqToPromise(store.put({ key, value }));
    },
    async deleteMeta(key) {
      const store = await tx(STORE_META, "readwrite");
      return reqToPromise(store.delete(key));
    },
    async clearMeta() {
      const store = await tx(STORE_META, "readwrite");
      return reqToPromise(store.clear());
    },
  };
})();
