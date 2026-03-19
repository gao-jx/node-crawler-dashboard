import {
  createApp,
  onMounted,
  onBeforeUnmount,
  ref
} from "https://unpkg.com/vue@3/dist/vue.esm-browser.prod.js";

createApp({
  setup() {
    const items = ref([]);
    const total = ref(0);
    const revision = ref(0);
    const lastLoadedAt = ref("");
    const loading = ref(false);
    const error = ref("");
    const channelStatus = ref("connecting");
    let eventSource = null;

    async function loadAllPages() {
      loading.value = true;
      error.value = "";
      try {
        const response = await fetch("/api/pages", {
          headers: { accept: "application/json" }
        });
        if (!response.ok) {
          throw new Error(`HTTP ${response.status}`);
        }
        const data = await response.json();
        items.value = Array.isArray(data.items) ? data.items : [];
        total.value = Number(data.total || 0);
        revision.value = Number(data.revision || 0);
        lastLoadedAt.value = data.lastLoadedAt || "";
      } catch (err) {
        error.value = `加载数据失败: ${err?.message || String(err)}`;
      } finally {
        loading.value = false;
      }
    }

    function resultClass(result) {
      if (String(result).startsWith("success")) {
        return "status-success";
      }
      if (String(result).startsWith("failed")) {
        return "status-fail";
      }
      if (String(result).startsWith("skipped") || result === "blocked_by_robots") {
        return "status-skip";
      }
      return "";
    }

    function connectStream() {
      eventSource = new EventSource("/api/stream");

      eventSource.addEventListener("connected", () => {
        channelStatus.value = "connected";
      });

      eventSource.addEventListener("pages_updated", async () => {
        channelStatus.value = "connected";
        await loadAllPages();
      });

      eventSource.onerror = () => {
        channelStatus.value = "reconnecting";
      };
    }

    async function refreshNow() {
      await loadAllPages();
    }

    onMounted(async () => {
      await loadAllPages();
      connectStream();
    });

    onBeforeUnmount(() => {
      if (eventSource) {
        eventSource.close();
      }
    });

    return {
      items,
      total,
      revision,
      lastLoadedAt,
      loading,
      error,
      channelStatus,
      refreshNow,
      resultClass
    };
  }
}).mount("#app");
