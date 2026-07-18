/* Minimal IndexedDB wrapper for TaskFlow. Plain script (no modules) so the
 * app also works when opened directly from disk via file://. */

const DB_NAME = "taskflow-db";
const DB_VERSION = 1;
const STORE_TASKS = "tasks";
const STORE_META = "meta";

const TaskDB = (() => {
  let dbPromise = null;

  function open() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains(STORE_TASKS)) {
          const store = db.createObjectStore(STORE_TASKS, { keyPath: "id" });
          store.createIndex("status", "status", { unique: false });
        }
        if (!db.objectStoreNames.contains(STORE_META)) {
          db.createObjectStore(STORE_META, { keyPath: "key" });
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
    async clearTasks() {
      const store = await tx(STORE_TASKS, "readwrite");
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
    async clearMeta() {
      const store = await tx(STORE_META, "readwrite");
      return reqToPromise(store.clear());
    },
  };
})();
